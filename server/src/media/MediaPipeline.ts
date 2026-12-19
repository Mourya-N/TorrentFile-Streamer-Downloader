import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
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

interface HlsSession {
  key: string;
  dir: string;
  process: ChildProcess;
  lastAccessAt: number;
}

export class MediaPipeline {
  private hlsSessions = new Map<string, HlsSession>();
  private cleanupInterval: NodeJS.Timeout;

  constructor(private config: AppConfig) {
    this.cleanupInterval = setInterval(() => {
      void this.reapIdleSessions();
    }, 30_000);
  }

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
        canRemuxCopyVideo: videoCodec === 'h264',
      };
    } catch (err) {
      logger.warn({ err, fileName }, 'ffprobe failed; falling back to extension heuristic');
      return {
        durationSeconds: 0,
        container: path.extname(fileName).slice(1) || 'unknown',
        audioTracks: [],
        subtitleTracks: [],
        directPlaySupported: isDirectlyPlayableExtension(fileName),
        canRemuxCopyVideo: false,
      };
    }
  }

  async extractSubtitleAsVtt(streamUrl: string, streamIndex: number): Promise<string> {
    const { stdout } = await execFileAsync(
      this.config.ffmpegPath,
      [
        '-v',
        'error',
        '-i',
        streamUrl,
        '-map',
        `0:${streamIndex}`,
        '-f',
        'webvtt',
        'pipe:1',
      ],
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

  async ensureHlsSession(
    torrentId: string,
    fileIndex: number,
    streamUrl: string,
    options?: { audioStreamIndex?: number; copyVideo?: boolean; startSeconds?: number; quality?: '480p' | '720p' | '1080p' | 'source' }
  ): Promise<string> {
    const audioIdx = options?.audioStreamIndex ?? 0;
    const quality = options?.quality ?? 'source';
    const key = `${torrentId}:${fileIndex}:a${audioIdx}:q${quality}`;
    const existing = this.hlsSessions.get(key);
    const playlistPath = path.join(this.config.cacheDir, 'hls', key.replace(/:/g, '_'), 'master.m3u8');

    if (existing) {
      existing.lastAccessAt = Date.now();
      return existing.dir;
    }

    // Stop any previous HLS session for this same (torrentId, fileIndex) with a different audio/quality
    const filePrefix = `${torrentId}:${fileIndex}:`;
    for (const [oldKey, oldSession] of this.hlsSessions.entries()) {
      if (oldKey.startsWith(filePrefix) && oldKey !== key) {
        logger.info({ oldKey, newKey: key }, 'Replacing previous HLS session for track/quality switch');
        oldSession.process.kill('SIGTERM');
        this.hlsSessions.delete(oldKey);
        await fs.rm(oldSession.dir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const sessionDir = path.dirname(playlistPath);
    await fs.rm(sessionDir, { recursive: true, force: true });
    await fs.mkdir(sessionDir, { recursive: true });

    const bitrateMap = {
      '480p': { scale: 'scale=-2:480', bv: '1200k', maxrate: '1800k' },
      '720p': { scale: 'scale=-2:720', bv: '2400k', maxrate: '3500k' },
      '1080p': { scale: 'scale=-2:1080', bv: '4500k', maxrate: '6500k' },
      source: { scale: '', bv: '6000k', maxrate: '8000k' },
    }[quality];

    const scaleArgs = bitrateMap.scale ? ['-vf', bitrateMap.scale] : [];
    const videoArgs = options?.copyVideo
      ? ['-c:v', 'copy']
      : this.config.preferHardwareAccel
        ? [...scaleArgs, '-c:v', 'h264_videotoolbox', '-b:v', bitrateMap.bv, '-maxrate', bitrateMap.maxrate, '-pix_fmt', 'yuv420p']
        : [...scaleArgs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];

    const args: string[] = ['-v', 'warning'];
    if (options?.startSeconds && options.startSeconds > 0) {
      args.push('-ss', String(options.startSeconds));
    }
    args.push(
      '-i',
      streamUrl,
      '-map',
      '0:v:0',
      '-map',
      `0:a:${audioIdx}?`,
      ...videoArgs,
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_list_size',
      '0',
      '-hls_flags',
      'independent_segments',
      '-hls_segment_filename',
      path.join(sessionDir, `seg_a${audioIdx}_${quality}_%05d.ts`),
      playlistPath
    );

    logger.info({ key, copyVideo: Boolean(options?.copyVideo) }, 'Starting FFmpeg HLS session');
    const proc = spawn(this.config.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

    proc.stderr?.on('data', (chunk: Buffer) => {
      logger.debug({ key, ffmpeg: chunk.toString().trim() }, 'FFmpeg HLS');
    });

    proc.on('exit', (code) => {
      logger.info({ key, code }, 'FFmpeg HLS process exited');
    });

    this.hlsSessions.set(key, {
      key,
      dir: sessionDir,
      process: proc,
      lastAccessAt: Date.now(),
    });

    // Wait up to 15s for master.m3u8 to appear
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        await fs.access(playlistPath);
        return sessionDir;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    throw new Error('HLS transcoding startup timed out waiting for playlist.');
  }

  getHlsDir(torrentId: string, fileIndex: number, audioIdx = 0, quality = 'source'): string | null {
    const key = `${torrentId}:${fileIndex}:a${audioIdx}:q${quality}`;
    const s = this.hlsSessions.get(key);
    if (s) {
      s.lastAccessAt = Date.now();
      return s.dir;
    }
    const prefix = `${torrentId}:${fileIndex}:`;
    for (const [k, session] of this.hlsSessions.entries()) {
      if (k.startsWith(prefix)) {
        session.lastAccessAt = Date.now();
        return session.dir;
      }
    }
    return null;
  }

  async stopSession(torrentId: string): Promise<void> {
    for (const [key, session] of this.hlsSessions.entries()) {
      if (key.startsWith(`${torrentId}:`)) {
        session.process.kill('SIGTERM');
        this.hlsSessions.delete(key);
        await fs.rm(session.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  private async reapIdleSessions(): Promise<void> {
    const cutoff = Date.now() - 5 * 60_000; // 5 min inactivity
    for (const [key, session] of this.hlsSessions.entries()) {
      if (session.lastAccessAt < cutoff) {
        logger.info({ key }, 'Reaping idle HLS session');
        session.process.kill('SIGTERM');
        this.hlsSessions.delete(key);
        await fs.rm(session.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async destroy(): Promise<void> {
    clearInterval(this.cleanupInterval);
    for (const session of this.hlsSessions.values()) {
      session.process.kill('SIGTERM');
    }
    this.hlsSessions.clear();
  }
}
