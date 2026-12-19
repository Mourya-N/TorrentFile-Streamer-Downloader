import type { ITorrentEngine } from '../types/torrent.js';
import type { AppConfig } from '../config.js';
import { MetricsCollector } from '../metrics/collector.js';
import { WsHub } from '../ws/hub.js';
import { logger } from '../logger.js';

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
    // Suffix range: bytes=-500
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

  constructor(
    private engine: ITorrentEngine,
    private config: AppConfig,
    private metrics: MetricsCollector,
    private wsHub: WsHub
  ) {}

  prepareRange(torrentId: string, fileIndex: number, startByte: number, endByte: number): void {
    const file = this.engine.getFileHandle(torrentId, fileIndex);
    if (!file) return;

    // Ensure file is selected
    file.select();

    const criticalWindow = Math.min(this.config.startupBufferBytes, 16 * 1024 * 1024);
    const criticalEnd = Math.min(file.length - 1, startByte + criticalWindow);
    this.engine.prioritizeRange(torrentId, fileIndex, startByte, criticalEnd, true);

    // Look-ahead window beyond critical range
    const lookAheadEnd = Math.min(file.length - 1, startByte + this.config.lookAheadBytes);
    if (lookAheadEnd > criticalEnd) {
      this.engine.prioritizeRange(torrentId, fileIndex, criticalEnd + 1, lookAheadEnd, false);
    }

    // For initial playback (start === 0), also prioritize the trailing 2MB for MP4 moov atom / MKV Cues
    if (startByte === 0 && file.length > 4 * 1024 * 1024) {
      const tailStart = Math.max(0, file.length - 2 * 1024 * 1024);
      this.engine.prioritizeRange(torrentId, fileIndex, tailStart, file.length - 1, false);
    }

    this.wsHub.broadcast('stream:buffer', {
      torrentId,
      fileIndex,
      startByte,
      endByte,
      fileProgress: file.progress,
    });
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
    this.activeStreamStarts.set(key, start);

    this.prepareRange(torrentId, fileIndex, start, end);

    const stream = file.createReadStream({ start, end });
    let firstByteRecorded = false;
    let bytesRead = 0;
    let lastWindowUpdateByte = start;
    const slideStepBytes = 2 * 1024 * 1024; // Slide look-ahead window every 2 MB read

    stream.on('data', (chunk: Buffer) => {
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
      logger.warn({ err, torrentId, fileIndex, start, end }, 'Stream read error');
      this.wsHub.broadcast('stream:error', {
        torrentId,
        fileIndex,
        message: err.message,
      });
    });

    const cleanup = () => {
      const destroyable = stream as unknown as { destroy?: () => void };
      if (typeof destroyable.destroy === 'function') {
        destroyable.destroy();
      }
    };

    return { stream, cleanup };
  }
}
