export type TorrentStatus =
  | 'fetching_metadata'
  | 'downloading'
  | 'seeding'
  | 'paused'
  | 'completed'
  | 'error';

export type MediaType = 'video' | 'audio' | 'subtitle' | 'document' | 'other';

export interface TorrentFileInfo {
  index: number;
  name: string;
  path: string;
  length: number;
  offset: number;
  mimeType: string;
  mediaType: MediaType;
  downloaded: number;
  progress: number;
  isSelected: boolean;
}

export interface TorrentSessionInfo {
  id: string;
  name: string;
  magnetURI: string;
  status: TorrentStatus;
  totalSize: number;
  downloaded: number;
  uploaded: number;
  progress: number;
  downloadSpeed: number;
  uploadSpeed: number;
  numPeers: number;
  pieceLength: number;
  numPieces: number;
  trackers: string[];
  files: TorrentFileInfo[];
  savePath: string;
  addedAt: number;
  lastError?: string;
  timeToMetadataMs?: number;
}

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

export interface WatchHistoryItem {
  id: number;
  torrent_id: string;
  file_index: number;
  file_name: string;
  torrent_name: string;
  position_seconds: number;
  duration_seconds: number;
  completed: number;
  last_watched_at: number;
}

export interface LibraryItem {
  id: number;
  torrent_id: string;
  file_index: number;
  title: string;
  media_type: string;
  is_favorite: number;
  added_at: number;
}

export interface PeerInfo {
  id: string;
  address: string;
  port: number;
  client?: string;
  downloadSpeed: number;
  uploadSpeed: number;
  downloaded: number;
  uploaded: number;
}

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

export interface DownloadJob {
  id: string;
  torrent_id: string;
  file_index: number | null;
  file_name: string;
  destination_path: string;
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'error' | 'cancelled';
  bytes_transferred: number;
  total_bytes: number;
  created_at: number;
  completed_at: number | null;
  speedBps?: number;
  etaSeconds?: number | null;
}

export interface CacheUsageSnapshot {
  cacheDir: string;
  usedBytes: number;
  maxBytes: number;
  utilizationPct: number;
  protectedCount: number;
  evictableCount: number;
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

export interface TorrentStatsResponse {
  torrent: TorrentSessionInfo;
  peers: PeerInfo[];
  bitfield: {
    totalPieces: number;
    pieceLength: number;
    completedPieces: number[];
  } | null;
  bufferStates?: BufferSnapshot[];
  ffmpegJobs?: ActiveFfmpegJob[];
}

export interface PerformanceSnapshot {
  uptimeSeconds: number;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  cpuLoadAvg1m: number;
  eventLoopDelayMs?: {
    p50: number;
    p95: number;
    max: number;
  };
  avgTimeToMetadataMs: number | null;
  avgTimeToFirstByteMs: number | null;
  avgSeekLatencyMs: number | null;
  cacheUsage?: CacheUsageSnapshot;
  ffmpegJobs?: ActiveFfmpegJob[];
}
