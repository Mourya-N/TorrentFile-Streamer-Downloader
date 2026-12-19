export type BufferHealthState =
  | 'INITIALIZING'
  | 'BUFFERING'
  | 'READY'
  | 'HEALTHY'
  | 'DEGRADED'
  | 'STARVING'
  | 'RECOVERING'
  | 'COMPLETED';

export interface BufferSnapshot {
  torrentId: string;
  fileIndex: number;
  state: BufferHealthState;
  bufferSeconds: number;
  availableAheadBytes: number;
  consumptionBps: number;
  downloadRateEmaBps: number;
  criticalWindowBytes: number;
  lookAheadWindowBytes: number;
  shouldThrottleBackground: boolean;
  underrunCount: number;
  isPaused: boolean;
  currentByte: number;
  updatedAt: number;
}

interface StreamBufferTracker {
  torrentId: string;
  fileIndex: number;
  state: BufferHealthState;
  consumptionBps: number;
  downloadRateEmaBps: number;
  underrunCount: number;
  isPaused: boolean;
  currentByte: number;
  availableAheadBytes: number;
  fileLength: number;
  updatedAt: number;
}

const DEFAULT_CONSUMPTION_BPS = 1_500_000; // 1.5 MB/s (~12 Mbps) fallback before probe
const EMA_ALPHA = 0.3;

export class AdaptiveBufferEngine {
  private trackers = new Map<string, StreamBufferTracker>();

  private key(torrentId: string, fileIndex: number): string {
    return `${torrentId}:${fileIndex}`;
  }

  setMediaBitrate(torrentId: string, fileIndex: number, fileLength: number, durationSeconds: number): void {
    const k = this.key(torrentId, fileIndex);
    const existing = this.trackers.get(k);
    const bps =
      durationSeconds > 1 && fileLength > 0
        ? Math.max(128_000, Math.round(fileLength / durationSeconds))
        : DEFAULT_CONSUMPTION_BPS;
    if (existing) {
      existing.consumptionBps = bps;
      existing.fileLength = fileLength;
    } else {
      this.trackers.set(k, {
        torrentId,
        fileIndex,
        state: 'INITIALIZING',
        consumptionBps: bps,
        downloadRateEmaBps: 0,
        underrunCount: 0,
        isPaused: false,
        currentByte: 0,
        availableAheadBytes: 0,
        fileLength,
        updatedAt: Date.now(),
      });
    }
  }

  setPaused(torrentId: string, fileIndex: number, paused: boolean): void {
    const t = this.trackers.get(this.key(torrentId, fileIndex));
    if (t) {
      t.isPaused = paused;
      t.updatedAt = Date.now();
    }
  }

  update(params: {
    torrentId: string;
    fileIndex: number;
    fileLength: number;
    currentByte: number;
    availableAheadBytes: number;
    instantDownloadSpeedBps: number;
    fileCompleted: boolean;
  }): BufferSnapshot {
    const k = this.key(params.torrentId, params.fileIndex);
    let tracker = this.trackers.get(k);
    if (!tracker) {
      tracker = {
        torrentId: params.torrentId,
        fileIndex: params.fileIndex,
        state: 'INITIALIZING',
        consumptionBps: DEFAULT_CONSUMPTION_BPS,
        downloadRateEmaBps: params.instantDownloadSpeedBps,
        underrunCount: 0,
        isPaused: false,
        currentByte: params.currentByte,
        availableAheadBytes: params.availableAheadBytes,
        fileLength: params.fileLength,
        updatedAt: Date.now(),
      };
      this.trackers.set(k, tracker);
    }

    tracker.currentByte = params.currentByte;
    tracker.availableAheadBytes = params.availableAheadBytes;
    tracker.fileLength = params.fileLength;
    tracker.downloadRateEmaBps =
      tracker.downloadRateEmaBps === 0
        ? params.instantDownloadSpeedBps
        : EMA_ALPHA * params.instantDownloadSpeedBps + (1 - EMA_ALPHA) * tracker.downloadRateEmaBps;

    const bufferSeconds = tracker.availableAheadBytes / Math.max(65_536, tracker.consumptionBps);
    const prevState = tracker.state;

    if (params.fileCompleted) {
      tracker.state = 'COMPLETED';
    } else if (tracker.availableAheadBytes === 0 && params.instantDownloadSpeedBps === 0 && prevState === 'INITIALIZING') {
      tracker.state = 'INITIALIZING';
    } else if (bufferSeconds < 1.5) {
      if (prevState === 'HEALTHY' || prevState === 'READY' || prevState === 'DEGRADED') {
        tracker.underrunCount += 1;
      }
      tracker.state = tracker.downloadRateEmaBps > 0 && prevState === 'STARVING' ? 'RECOVERING' : 'STARVING';
    } else if (bufferSeconds < 4) {
      tracker.state = prevState === 'INITIALIZING' ? 'BUFFERING' : 'DEGRADED';
    } else if (bufferSeconds < 10) {
      tracker.state = tracker.downloadRateEmaBps < tracker.consumptionBps * 0.85 ? 'DEGRADED' : 'READY';
    } else {
      tracker.state = 'HEALTHY';
    }

    tracker.updatedAt = Date.now();
    return this.toSnapshot(tracker);
  }

  getSnapshot(torrentId: string, fileIndex: number): BufferSnapshot | null {
    const t = this.trackers.get(this.key(torrentId, fileIndex));
    return t ? this.toSnapshot(t) : null;
  }

  getAllSnapshots(): BufferSnapshot[] {
    return Array.from(this.trackers.values()).map((t) => this.toSnapshot(t));
  }

  removeTorrent(torrentId: string): void {
    for (const k of this.trackers.keys()) {
      if (k.startsWith(`${torrentId}:`)) {
        this.trackers.delete(k);
      }
    }
  }

  private toSnapshot(t: StreamBufferTracker): BufferSnapshot {
    const bufferSeconds = Number((t.availableAheadBytes / Math.max(65_536, t.consumptionBps)).toFixed(2));
    const surplusRatio = t.downloadRateEmaBps / Math.max(65_536, t.consumptionBps);

    let criticalWindowBytes = 4 * 1024 * 1024;
    let lookAheadWindowBytes = 24 * 1024 * 1024;

    if (t.isPaused) {
      criticalWindowBytes = 2 * 1024 * 1024;
      lookAheadWindowBytes = 12 * 1024 * 1024;
    } else if (t.state === 'STARVING' || t.state === 'DEGRADED' || t.state === 'RECOVERING') {
      // Focus peer requests on immediate playable pieces
      criticalWindowBytes = Math.min(8 * 1024 * 1024, Math.max(2 * 1024 * 1024, Math.round(t.consumptionBps * 4)));
      lookAheadWindowBytes = Math.min(24 * 1024 * 1024, Math.max(8 * 1024 * 1024, Math.round(t.consumptionBps * 12)));
    } else if (surplusRatio >= 1.5) {
      // High throughput: expand look-ahead window
      criticalWindowBytes = Math.min(16 * 1024 * 1024, Math.max(4 * 1024 * 1024, Math.round(t.consumptionBps * 6)));
      lookAheadWindowBytes = Math.min(96 * 1024 * 1024, Math.max(32 * 1024 * 1024, Math.round(t.consumptionBps * 30)));
    }

    const shouldThrottleBackground =
      !t.isPaused && (t.state === 'STARVING' || t.state === 'DEGRADED' || t.state === 'RECOVERING');

    return {
      torrentId: t.torrentId,
      fileIndex: t.fileIndex,
      state: t.state,
      bufferSeconds,
      availableAheadBytes: t.availableAheadBytes,
      consumptionBps: t.consumptionBps,
      downloadRateEmaBps: Math.round(t.downloadRateEmaBps),
      criticalWindowBytes,
      lookAheadWindowBytes,
      shouldThrottleBackground,
      underrunCount: t.underrunCount,
      isPaused: t.isPaused,
      currentByte: t.currentByte,
      updatedAt: t.updatedAt,
    };
  }
}
