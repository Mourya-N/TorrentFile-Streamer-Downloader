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

export interface TorrentSessionInfo {
  id: string; // infoHash (40-char hex)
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

export interface PieceRange {
  startPiece: number;
  endPiece: number;
}

export interface StreamReadOptions {
  start: number;
  end: number;
}

export interface ITorrentFileHandle {
  index: number;
  name: string;
  path: string;
  length: number;
  offset: number;
  downloaded: number;
  progress: number;
  select(): void;
  deselect(): void;
  createReadStream(opts?: StreamReadOptions): NodeJS.ReadableStream;
}

export interface ITorrentEngine {
  addMagnet(magnetOrHash: string, savePath: string, timeoutMs?: number): Promise<TorrentSessionInfo>;
  addTorrentFile(buffer: Buffer, savePath: string, timeoutMs?: number): Promise<TorrentSessionInfo>;
  getTorrent(id: string): TorrentSessionInfo | null;
  listTorrents(): TorrentSessionInfo[];
  getFileHandle(torrentId: string, fileIndex: number): ITorrentFileHandle | null;
  selectFile(torrentId: string, fileIndex: number, selected: boolean): void;
  prioritizeRange(torrentId: string, fileIndex: number, startByte: number, endByte: number, critical?: boolean): void;
  deselectRange(torrentId: string, fileIndex: number, startByte: number, endByte: number): void;
  getContiguousAvailableBytes(torrentId: string, fileIndex: number, fromByte: number): number;
  setStreamPriority(activeTorrentId: string | null, throttleBackground: boolean): void;
  getPeers(torrentId: string): PeerInfo[];
  getPieceBitfield(torrentId: string): { totalPieces: number; pieceLength: number; completedPieces: number[] } | null;
  pauseTorrent(torrentId: string): Promise<void>;
  resumeTorrent(torrentId: string): Promise<void>;
  removeTorrent(torrentId: string, deleteFiles: boolean): Promise<void>;
  destroy(): Promise<void>;
}
