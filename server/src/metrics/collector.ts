import os from 'node:os';

export interface PerformanceSnapshot {
  uptimeSeconds: number;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  cpuLoadAvg1m: number;
  avgTimeToMetadataMs: number | null;
  avgTimeToFirstByteMs: number | null;
  avgSeekLatencyMs: number | null;
  samples: {
    metadataMs: number[];
    ttfbMs: number[];
    seekMs: number[];
  };
}

export class MetricsCollector {
  private metadataSamples: number[] = [];
  private ttfbSamples: number[] = [];
  private seekSamples: number[] = [];
  private readonly maxSamples = 50;

  recordMetadataTime(ms: number): void {
    this.pushSample(this.metadataSamples, ms);
  }

  recordTimeToFirstByte(ms: number): void {
    this.pushSample(this.ttfbSamples, ms);
  }

  recordSeekLatency(ms: number): void {
    this.pushSample(this.seekSamples, ms);
  }

  private pushSample(arr: number[], val: number): void {
    if (!Number.isFinite(val) || val < 0) return;
    arr.push(Math.round(val));
    if (arr.length > this.maxSamples) arr.shift();
  }

  private avg(arr: number[]): number | null {
    if (arr.length === 0) return null;
    return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  }

  getSnapshot(): PerformanceSnapshot {
    const mem = process.memoryUsage();
    return {
      uptimeSeconds: Math.round(process.uptime()),
      memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      memoryHeapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      cpuLoadAvg1m: Math.round(os.loadavg()[0] * 100) / 100,
      avgTimeToMetadataMs: this.avg(this.metadataSamples),
      avgTimeToFirstByteMs: this.avg(this.ttfbSamples),
      avgSeekLatencyMs: this.avg(this.seekSamples),
      samples: {
        metadataMs: [...this.metadataSamples],
        ttfbMs: [...this.ttfbSamples],
        seekMs: [...this.seekSamples],
      },
    };
  }
}
