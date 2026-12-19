import path from 'node:path';
import os from 'node:os';

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  downloadsDir: string;
  cacheDir: string;
  dbPath: string;
  maxCacheSizeBytes: number;
  maxActiveTorrents: number;
  maxConnectionsPerTorrent: number;
  metadataTimeoutMs: number;
  startupBufferBytes: number;
  lookAheadBytes: number;
  ffmpegPath: string;
  ffprobePath: string;
  preferHardwareAccel: boolean;
}

const rootDir = path.resolve(process.cwd(), '..');
const defaultDataDir = process.env.DATA_DIR || path.join(rootDir, 'data');

export const defaultConfig: AppConfig = {
  host: '127.0.0.1',
  port: Number(process.env.PORT) || 4000,
  dataDir: defaultDataDir,
  downloadsDir: process.env.DOWNLOADS_DIR || path.join(os.homedir(), 'Downloads', 'Veloce'),
  cacheDir: process.env.CACHE_DIR || path.join(defaultDataDir, 'cache'),
  dbPath: process.env.DB_PATH || path.join(defaultDataDir, 'veloce.db'),
  maxCacheSizeBytes: 20 * 1024 * 1024 * 1024, // 20 GB default
  maxActiveTorrents: 5,
  maxConnectionsPerTorrent: 120,
  metadataTimeoutMs: 45_000,
  startupBufferBytes: 16 * 1024 * 1024, // 16 MB critical startup window
  lookAheadBytes: 96 * 1024 * 1024, // 96 MB sliding look-ahead window
  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',
  preferHardwareAccel: process.platform === 'darwin' && process.arch === 'arm64',
};
