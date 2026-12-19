import type { ITorrentEngine } from '../types/torrent.js';
import type { AppConfig } from '../config.js';
import { MetricsCollector } from '../metrics/collector.js';
import { WsHub } from '../ws/hub.js';
import { logger } from '../logger.js';
import { AdaptiveBufferEngine, type BufferSnapshot } from './AdaptiveBufferEngine.js';

export interface ParsedRange {
  valid: boolean;
  start: number;
  end: number;
  chunkSize: number;
}

export function parseRangeHeader(rangeHeader: string, fileSize: number): ParsedRange {
  if (fileSize <= 0) {
    return { valid: false, start: 0, end: 0, chunkSize: 0 };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return { valid: false, start: 0, end: 0, chunkSize: 0 };
  }

  const [, startStr, endStr] = match;
  let start: number;
  let end: number;

  if (startStr === '' && endStr !== '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      return { valid: false, start: 0, end: 0, chunkSize: 0 };
    }
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else if (startStr !== '') {
    start = Number(startStr);
    end = endStr !== '' ? Number(endStr) : fileSize - 1;
  } else {
    return { valid: false, start: 0, end: 0, chunkSize: 0 };
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return { valid: false, start: 0, end: 0, chunkSize: 0 };
  }

  end = Math.min(end, fileSize - 1);
  return {
    valid: true,
    start,
    end,
    chunkSize: end - start + 1,
  };
}

export class StreamingEngine {
  private activeStreamStarts = new Map<string, number>();
  private lastDeselectPos = new Map<string, number>();
  private activeReaders = new Map<string, Set<number>>();
  private readonly rewindWindowBytes = 8 * 1024 * 1024; // 8 MB safe rewind window
  private readonly deselectThresholdBytes = 4 * 1024 * 1024; // Deselect every 4 MB advance
  public readonly bufferEngine = new AdaptiveBufferEngine();

  constructor(
    private engine: ITorrentEngine,
    private config: AppConfig,
    private metrics: MetricsCollector,
    private wsHub: WsHub
  ) {}

  prepareRange(torrentId: string, fileIndex: number, startByte: number, _endByte: number): BufferSnapshot | null {
    const file = this.engine.getFileHandle(torrentId, fileIndex);
    if (!file) return null;

    file.select();

    const torrent = this.engine.getTorrent(torrentId);
    const availableAheadBytes = this.engine.getContiguousAvailableBytes(torrentId, fileIndex, startByte);
    const snapshot = this.bufferEngine.update({
      torrentId,
      fileIndex,
      fileLength: file.length,
      currentByte: startByte,
      availableAheadBytes,
      instantDownloadSpeedBps: torrent?.downloadSpeed ?? 0,
      fileCompleted: file.progress >= 0.9999,
    });

    const criticalWindow = Math.min(this.config.startupBufferBytes, snapshot.criticalWindowBytes);
    const lookAheadWindow = Math.min(this.config.lookAheadBytes, snapshot.lookAheadWindowBytes);

    const criticalEnd = Math.min(file.length - 1, startByte + criticalWindow);
    this.engine.prioritizeRange(torrentId, fileIndex, startByte, criticalEnd, true);

    const lookAheadEnd = Math.min(file.length - 1, startByte + lookAheadWindow);
    if (lookAheadEnd > criticalEnd) {
      this.engine.prioritizeRange(torrentId, fileIndex, criticalEnd + 1, lookAheadEnd, false);
    }

    // For initial playback (start === 0), also prioritize trailing 2MB for MP4 moov atom / MKV Cues
    if (startByte === 0 && file.length > 4 * 1024 * 1024) {
      const tailStart = Math.max(0, file.length - 2 * 1024 * 1024);
      this.engine.prioritizeRange(torrentId, fileIndex, tailStart, file.length - 1, false);
    }

    // Safe behind-the-playhead deselection (only if no other concurrent reader is behind this point)
    const key = `${torrentId}:${fileIndex}`;
    const lastDeselect = this.lastDeselectPos.get(key) ?? 0;
    const safeCutoff = startByte - this.rewindWindowBytes;
    if (safeCutoff - lastDeselect >= this.deselectThresholdBytes) {
      const readers = this.activeReaders.get(key);
      const minReaderPos = readers && readers.size > 0 ? Math.min(...readers) : startByte;
      const actualCutoff = Math.min(safeCutoff, minReaderPos - this.rewindWindowBytes);
      if (actualCutoff > lastDeselect) {
        this.engine.deselectRange(torrentId, fileIndex, lastDeselect, actualCutoff - 1);
        this.lastDeselectPos.set(key, actualCutoff);
      }
    }

    // Coordinate background downloads when active stream is starving/degraded
    this.engine.setStreamPriority(torrentId, snapshot.shouldThrottleBackground);

    this.wsHub.broadcast('stream:buffer', {
      ...snapshot,
      fileProgress: file.progress,
    });

    return snapshot;
  }

  openRangeStream(
    torrentId: string,
    fileIndex: number,
    start: number,
    end: number
  ): { stream: NodeJS.ReadableStream; cleanup: () => void } | null {
    const file = this.engine.getFileHandle(torrentId, fileIndex);
    if (!file) return null;

    const requestStartedAt = performance.now();
    const key = `${torrentId}:${fileIndex}`;
    const isSeek = this.activeStreamStarts.has(key) && start > 0;
    const prevStart = this.activeStreamStarts.get(key) ?? 0;
    this.activeStreamStarts.set(key, start);

    // If backward seek, reset deselect cursor so rewind pieces aren't skipped
    if (start < prevStart) {
      this.lastDeselectPos.set(key, Math.max(0, start - this.rewindWindowBytes));
    }

    let readerSet = this.activeReaders.get(key);
    if (!readerSet) {
      readerSet = new Set<number>();
      this.activeReaders.set(key, readerSet);
    }
    const readerId = start;
    readerSet.add(readerId);

    this.prepareRange(torrentId, fileIndex, start, end);

    const stream = file.createReadStream({ start, end });
    let firstByteRecorded = false;
    let bytesRead = 0;
    let lastWindowUpdateByte = start;
    const slideStepBytes = 2 * 1024 * 1024;
    let cleaned = false;

    stream.on('data', (chunk: Buffer) => {
      if (cleaned) return;
      bytesRead += chunk.length;
      const currentPos = start + bytesRead;

      if (!firstByteRecorded) {
        firstByteRecorded = true;
        const elapsed = performance.now() - requestStartedAt;
        if (isSeek) {
          this.metrics.recordSeekLatency(elapsed);
        } else if (start === 0) {
          this.metrics.recordTimeToFirstByte(elapsed);
        }
        this.wsHub.broadcast('stream:ready', {
          torrentId,
          fileIndex,
          startByte: start,
          latencyMs: Math.round(elapsed),
        });
      } else if (currentPos - lastWindowUpdateByte >= slideStepBytes) {
        lastWindowUpdateByte = currentPos;
        this.prepareRange(torrentId, fileIndex, currentPos, end);
      }
    });

    stream.on('error', (err) => {
      if (cleaned) return;
      logger.warn({ err, torrentId, fileIndex, start, end }, 'Stream read error');
      this.wsHub.broadcast('stream:error', {
        torrentId,
        fileIndex,
        message: err.message,
      });
    });

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      readerSet?.delete(readerId);
      const destroyable = stream as unknown as { destroy?: () => void };
      if (typeof destroyable.destroy === 'function') {
        destroyable.destroy();
      }
    };

    stream.once('end', cleanup);
    stream.once('close', cleanup);

    return { stream, cleanup };
  }
}
