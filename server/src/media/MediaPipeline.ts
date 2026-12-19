import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { logger } from '../logger.js';
import { isDirectlyPlayableExtension } from '../utils/mediaClassifier.js';

const execFileAsync = promisify(execFile);

export interface MediaTrackInfo {
  index: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  language?: string;
  title?: string;
  channels?: number;
}

export interface MediaProbeResult {
  durationSeconds: number;
  container: string;
  videoCodec?: string;
  width?: number;
  height?: number;
  audioTracks: MediaTrackInfo[];
  subtitleTracks: MediaTrackInfo[];
  directPlaySupported: boolean;
  canRemuxCopyVideo: boolean;
}

export interface ActiveFfmpegJob {
  id: string;
  torrentId: string;
  fileIndex: number;
  mode: 'remux' | 'transcode';
  pid?: number;
  startedAt: number;
  lastStderr: string[];
}

const BROWSER_VIDEO_CODECS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);

export class MediaPipeline {
  private activeJobs = new Map<string, { proc: ChildProcess; meta: ActiveFfmpegJob }>();
  private readonly maxConcurrentJobs = 2;

  constructor(private config: AppConfig) {}

  async probeStream(streamUrl: string, fileName: string): Promise<MediaProbeResult> {
    try {
      const { stdout } = await execFileAsync(
        this.config.ffprobePath,
        [
          '-v',
          'quiet',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          '-analyzeduration',
          '5000000',
          '-probesize',
          '5000000',
          streamUrl,
        ],
        { timeout: 45_000 }
      );

      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; format_name?: string };
        streams?: Array<{
          index: number;
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
          channels?: number;
          tags?: { language?: string; title?: string };
        }>;
      };

      const streams = parsed.streams || [];
      const videoStream = streams.find((s) => s.codec_type === 'video');
      const audioTracks: MediaTrackInfo[] = streams
        .filter((s) => s.codec_type === 'audio')
        .map((s) => ({
          index: s.index,
          type: 'audio',
          codec: s.codec_name || 'unknown',
          language: s.tags?.language,
          title: s.tags?.title,
          channels: s.channels,
        }));

      const subtitleTracks: MediaTrackInfo[] = streams
        .filter((s) => s.codec_type === 'subtitle')
        .map((s) => ({
          index: s.index,
          type: 'subtitle',
          codec: s.codec_name || 'unknown',
          language: s.tags?.language,
          title: s.tags?.title,
        }));

      const videoCodec = videoStream?.codec_name?.toLowerCase();
      const audioCodec = audioTracks[0]?.codec.toLowerCase();
      const directExt = isDirectlyPlayableExtension(fileName);
      const browserVideoOk = !videoCodec || ['h264', 'vp8', 'vp9', 'av1'].includes(videoCodec);
      const browserAudioOk = !audioCodec || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(audioCodec);

      return {
        durationSeconds: Number(parsed.format?.duration) || 0,
        container: parsed.format?.format_name || 'unknown',
        videoCodec,
        width: videoStream?.width,
        height: videoStream?.height,
        audioTracks,
        subtitleTracks,
        directPlaySupported: directExt && browserVideoOk && browserAudioOk,
        canRemuxCopyVideo: !videoCodec || BROWSER_VIDEO_CODECS.has(videoCodec),
      };
    } catch (err) {
      logger.warn({ err, fileName }, 'ffprobe failed; falling back to extension heuristic');
      return {
        durationSeconds: 0,
        container: path.extname(fileName).slice(1) || 'unknown',
        audioTracks: [],
        subtitleTracks: [],
        directPlaySupported: isDirectlyPlayableExtension(fileName),
        canRemuxCopyVideo: !['.avi', '.wmv', '.flv'].includes(path.extname(fileName).toLowerCase()),
      };
    }
  }

  async extractSubtitleAsVtt(streamUrl: string, streamIndex: number): Promise<string> {
    const { stdout } = await execFileAsync(
      this.config.ffmpegPath,
      ['-v', 'error', '-i', streamUrl, '-map', `0:${streamIndex}`, '-f', 'webvtt', 'pipe:1'],
      { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }
    );
    return stdout;
  }

  async convertSubtitleTextToVtt(inputPath: string): Promise<string> {
    const { stdout } = await execFileAsync(
      this.config.ffmpegPath,
      ['-v', 'error', '-i', inputPath, '-f', 'webvtt', 'pipe:1'],
      { timeout: 15_000, maxBuffer: 10 * 1024 * 1024 }
    );
    return stdout;
  }

  spawnRemuxStream(params: {
    torrentId: string;
    fileIndex: number;
    fileName: string;
    localStreamUrl: string;
    audioIdx: number;
    startSec: number;
    videoCodec?: string;
    transcodeVideo?: boolean;
  }): { proc: ChildProcess; cleanup: () => void } {
    if (this.activeJobs.size >= this.maxConcurrentJobs) {
      const oldestKey = this.activeJobs.keys().next().value;
      if (oldestKey) {
        this.killJob(oldestKey);
      }
    }

    const codec = params.videoCodec?.toLowerCase();
    const isHevc = codec === 'hevc' || /hevc|x265|h\.?265/i.test(params.fileName);
    const shouldTranscode =
      Boolean(params.transcodeVideo) ||
      (codec !== undefined && codec !== '' && !BROWSER_VIDEO_CODECS.has(codec));

    const args: string[] = [
      '-v',
      'error',
      '-analyzeduration',
      '1500000',
      '-probesize',
      '1500000',
      '-fflags',
      '+genpts+discardcorrupt',
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '2',
    ];
    if (params.startSec > 0) {
      args.push('-ss', String(params.startSec));
    }
    args.push('-i', params.localStreamUrl, '-map', '0:v:0', '-map', `0:a:${params.audioIdx}?`);

    if (shouldTranscode) {
      if (this.config.preferHardwareAccel) {
        args.push('-c:v', 'h264_videotoolbox', '-b:v', '6000k', '-maxrate', '8000k', '-pix_fmt', 'yuv420p');
      } else {
        args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
      }
    } else {
      args.push('-c:v', 'copy');
      if (isHevc) {
        args.push('-tag:v', 'hvc1');
      }
    }

    args.push(
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-f',
      'mp4',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      'pipe:1'
    );

    const jobId = `${params.torrentId}:${params.fileIndex}:${Date.now()}`;
    const proc = spawn(this.config.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const meta: ActiveFfmpegJob = {
      id: jobId,
      torrentId: params.torrentId,
      fileIndex: params.fileIndex,
      mode: shouldTranscode ? 'transcode' : 'remux',
      pid: proc.pid,
      startedAt: Date.now(),
      lastStderr: [],
    };
    this.activeJobs.set(jobId, { proc, meta });

    proc.on('error', (err) => {
      logger.error({ jobId, err }, 'Failed to spawn FFmpeg process');
      meta.lastStderr.push(err.message);
      this.activeJobs.delete(jobId);
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (!line) return;
      meta.lastStderr.push(line);
      if (meta.lastStderr.length > 10) meta.lastStderr.shift();
      logger.warn({ jobId, mode: meta.mode, ffmpeg: line }, 'FFmpeg stream stderr');
    });

    proc.once('exit', (code) => {
      if (code && code !== 0 && code !== 255) {
        logger.error({ jobId, code, stderr: meta.lastStderr }, 'FFmpeg stream exited with error');
      }
      this.activeJobs.delete(jobId);
    });

    const cleanup = () => {
      this.killJob(jobId);
    };

    return { proc, cleanup };
  }

  getActiveJobs(): ActiveFfmpegJob[] {
    return Array.from(this.activeJobs.values()).map((j) => j.meta);
  }

  private killJob(jobId: string): void {
    const entry = this.activeJobs.get(jobId);
    if (!entry) return;
    this.activeJobs.delete(jobId);
    try {
      entry.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }

  async stopSession(torrentId: string): Promise<void> {
    for (const [jobId, entry] of this.activeJobs.entries()) {
      if (entry.meta.torrentId === torrentId) {
        this.killJob(jobId);
      }
    }
  }

  async destroy(): Promise<void> {
    for (const jobId of Array.from(this.activeJobs.keys())) {
      this.killJob(jobId);
    }
  }
}
