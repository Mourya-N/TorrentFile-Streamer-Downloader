import WebTorrent, { type Instance as WebTorrentInstance, type Torrent as WebTorrentTorrent, type TorrentFile as WebTorrentFile } from 'webtorrent';
import parseTorrent from 'parse-torrent';
import fs from 'node:fs/promises';
import { logger } from '../logger.js';
import { classifyFile } from '../utils/mediaClassifier.js';
import type {
  ITorrentEngine,
  ITorrentFileHandle,
  PeerInfo,
  StreamReadOptions,
  TorrentFileInfo,
  TorrentSessionInfo,
  TorrentStatus,
} from '../types/torrent.js';

interface TrackedMeta {
  addedAt: number;
  timeToMetadataMs?: number;
  statusOverride?: TorrentStatus;
  lastError?: string;
  selectedFiles: Set<number>;
}

export class WebTorrentAdapter implements ITorrentEngine {
  private client: WebTorrentInstance;
  private metaMap = new Map<string, TrackedMeta>();
  private onMetadataCallback?: (info: TorrentSessionInfo) => void;
  private onProgressCallback?: (info: TorrentSessionInfo) => void;
  private onDoneCallback?: (info: TorrentSessionInfo) => void;
  private onErrorCallback?: (torrentId: string, err: Error) => void;

  constructor(options?: {
    maxConns?: number;
    onMetadata?: (info: TorrentSessionInfo) => void;
    onProgress?: (info: TorrentSessionInfo) => void;
    onDone?: (info: TorrentSessionInfo) => void;
    onError?: (torrentId: string, err: Error) => void;
  }) {
    this.client = new WebTorrent({
      maxConns: options?.maxConns ?? 55,
      dht: true,
      lsd: true,
      tracker: true,
      webSeeds: true,
    });
    this.onMetadataCallback = options?.onMetadata;
    this.onProgressCallback = options?.onProgress;
    this.onDoneCallback = options?.onDone;
    this.onErrorCallback = options?.onError;

    this.client.on('error', (err) => {
      logger.error({ err }, 'WebTorrent client-level error');
    });
  }

  async addMagnet(magnetOrHash: string, savePath: string, timeoutMs = 45_000): Promise<TorrentSessionInfo> {
    const parsed = await parseTorrent(magnetOrHash);
    const infoHash = parsed.infoHash?.toLowerCase();
    if (!infoHash) {
      throw new Error('Could not parse infoHash from magnet URI.');
    }

    const existing = await this.client.get(infoHash);
    if (existing) {
      return this.toSessionInfo(existing);
    }

    return this.addInternal(magnetOrHash, infoHash, savePath, timeoutMs);
  }

  async addTorrentFile(buffer: Buffer, savePath: string, timeoutMs = 45_000): Promise<TorrentSessionInfo> {
    const parsed = await parseTorrent(buffer);
    const infoHash = parsed.infoHash?.toLowerCase();
    if (!infoHash) {
      throw new Error('Invalid .torrent file: missing infoHash.');
    }

    const existing = await this.client.get(infoHash);
    if (existing) {
      return this.toSessionInfo(existing);
    }

    return this.addInternal(buffer, infoHash, savePath, timeoutMs);
  }

  private addInternal(
    torrentId: string | Buffer,
    infoHash: string,
    savePath: string,
    timeoutMs: number
  ): Promise<TorrentSessionInfo> {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const tracked: TrackedMeta = {
        addedAt: startedAt,
        selectedFiles: new Set<number>(),
      };
      this.metaMap.set(infoHash, tracked);

      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(`Metadata retrieval timed out after ${Math.round(timeoutMs / 1000)}s (no reachable peers or slow swarm).`);
        tracked.statusOverride = 'error';
        tracked.lastError = err.message;
        try {
          this.client.remove(infoHash, { destroyStore: false });
        } catch {
          // ignore
        }
        reject(err);
      }, timeoutMs);

      const torrent = this.client.add(torrentId, {
        path: savePath,
        destroyStoreOnDestroy: false,
      });

      const handleMetadata = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        tracked.timeToMetadataMs = Date.now() - startedAt;

        // Deselect all files initially so we only download what the user streams or selects
        for (const f of torrent.files) {
          f.deselect();
        }
        if (torrent.pieces.length > 0) {
          torrent.deselect(0, torrent.pieces.length - 1, 0);
        }

        const info = this.toSessionInfo(torrent);
        this.onMetadataCallback?.(info);
        resolve(info);
      };

      if (torrent.ready) {
        handleMetadata();
      } else {
        torrent.once('metadata', handleMetadata);
      }

      torrent.on('download', () => {
        const info = this.toSessionInfo(torrent);
        this.onProgressCallback?.(info);
      });

      torrent.on('done', () => {
        const meta = this.metaMap.get(infoHash);
        if (meta) meta.statusOverride = 'completed';
        const info = this.toSessionInfo(torrent);
        this.onDoneCallback?.(info);
      });

      torrent.on('error', (err) => {
        const errorObj = typeof err === 'string' ? new Error(err) : err;
        const meta = this.metaMap.get(infoHash);
        if (meta) {
          meta.statusOverride = 'error';
          meta.lastError = errorObj.message;
        }
        logger.error({ err: errorObj, infoHash }, 'Torrent error');
        this.onErrorCallback?.(infoHash, errorObj);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(errorObj);
        }
      });
    });
  }

  getTorrent(id: string): TorrentSessionInfo | null {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === id.toLowerCase());
    if (!t) return null;
    return this.toSessionInfo(t);
  }

  listTorrents(): TorrentSessionInfo[] {
    return this.client.torrents.map((t) => this.toSessionInfo(t));
  }

  getFileHandle(torrentId: string, fileIndex: number): ITorrentFileHandle | null {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t || !t.files[fileIndex]) return null;
    const f = t.files[fileIndex];
    return {
      index: fileIndex,
      name: f.name,
      path: f.path,
      length: f.length,
      offset: f.offset,
      downloaded: f.downloaded,
      progress: f.progress,
      select: () => f.select(),
      deselect: () => f.deselect(),
      createReadStream: (opts?: StreamReadOptions) => f.createReadStream(opts),
    };
  }

  selectFile(torrentId: string, fileIndex: number, selected: boolean): void {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t || !t.files[fileIndex]) return;
    const meta = this.metaMap.get(t.infoHash.toLowerCase());
    if (selected) {
      t.files[fileIndex].select();
      meta?.selectedFiles.add(fileIndex);
    } else {
      t.files[fileIndex].deselect();
      meta?.selectedFiles.delete(fileIndex);
    }
  }

  prioritizeRange(
    torrentId: string,
    fileIndex: number,
    startByte: number,
    endByte: number,
    critical = false
  ): void {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t || !t.files[fileIndex] || !t.pieceLength) return;

    const file = t.files[fileIndex];
    const clampedStart = Math.max(0, Math.min(startByte, file.length - 1));
    const clampedEnd = Math.max(clampedStart, Math.min(endByte, file.length - 1));

    const absStart = file.offset + clampedStart;
    const absEnd = file.offset + clampedEnd;

    const startPiece = Math.floor(absStart / t.pieceLength);
    const endPiece = Math.min(t.pieces.length - 1, Math.floor(absEnd / t.pieceLength));

    if (startPiece <= endPiece && startPiece >= 0) {
      if (critical) {
        t.critical(startPiece, endPiece);
      } else {
        t.select(startPiece, endPiece, 10);
      }
    }
  }

  deselectRange(torrentId: string, fileIndex: number, startByte: number, endByte: number): void {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t || !t.files[fileIndex] || !t.pieceLength) return;

    const file = t.files[fileIndex];
    const clampedStart = Math.max(0, Math.min(startByte, file.length - 1));
    const clampedEnd = Math.max(clampedStart, Math.min(endByte, file.length - 1));

    const absStart = file.offset + clampedStart;
    const absEnd = file.offset + clampedEnd;

    let startPiece = Math.floor(absStart / t.pieceLength);
    let endPiece = Math.min(t.pieces.length - 1, Math.floor(absEnd / t.pieceLength));

    // Preserve boundary pieces if adjacent files are selected
    const meta = this.metaMap.get(t.infoHash.toLowerCase());
    if (meta) {
      for (const otherIdx of meta.selectedFiles) {
        if (otherIdx === fileIndex) continue;
        const other = t.files[otherIdx];
        if (!other || other.length === 0) continue;
        const oStart = Math.floor(other.offset / t.pieceLength);
        const oEnd = Math.floor((other.offset + other.length - 1) / t.pieceLength);
        if (startPiece >= oStart && startPiece <= oEnd) startPiece = oEnd + 1;
        if (endPiece >= oStart && endPiece <= oEnd) endPiece = oStart - 1;
      }
    }

    if (startPiece <= endPiece && startPiece >= 0) {
      t.deselect(startPiece, endPiece, 0);
    }
  }

  getContiguousAvailableBytes(torrentId: string, fileIndex: number, fromByte: number): number {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t || !t.files[fileIndex] || !t.pieceLength || !t.bitfield) return 0;

    const file = t.files[fileIndex];
    if (fromByte >= file.length) return 0;
    const clampedFrom = Math.max(0, fromByte);
    const absFrom = file.offset + clampedFrom;
    const absFileEnd = file.offset + file.length - 1;
    const startPiece = Math.floor(absFrom / t.pieceLength);
    const lastFilePiece = Math.min(t.pieces.length - 1, Math.floor(absFileEnd / t.pieceLength));

    let contiguousBytes = 0;
    for (let p = startPiece; p <= lastFilePiece; p++) {
      if (!t.bitfield.get(p)) break;
      const pieceStartAbs = p * t.pieceLength;
      const pieceEndAbs = Math.min(absFileEnd, (p + 1) * t.pieceLength - 1);
      const effectiveStart = Math.max(absFrom, pieceStartAbs);
      if (pieceEndAbs >= effectiveStart) {
        contiguousBytes += pieceEndAbs - effectiveStart + 1;
      }
    }
    return contiguousBytes;
  }

  setStreamPriority(activeTorrentId: string | null, throttleBackground: boolean): void {
    for (const t of this.client.torrents) {
      const id = t.infoHash.toLowerCase();
      if (activeTorrentId && id === activeTorrentId.toLowerCase()) continue;
      if (throttleBackground) {
        if (!t.paused) t.pause();
      } else {
        const meta = this.metaMap.get(id);
        if (meta?.statusOverride !== 'paused' && t.paused) {
          t.resume();
        }
      }
    }
  }

  getPeers(torrentId: string): PeerInfo[] {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wires = (t as any).wires as Array<any> | undefined;
    if (!Array.isArray(wires)) return [];
    return wires.map((w, idx) => ({
      id: w.peerId ? String(w.peerId) : `peer-${idx}`,
      address: w.remoteAddress || 'unknown',
      port: w.remotePort || 0,
      client: w.peerExtendedHandshake?.v ? String(w.peerExtendedHandshake.v) : undefined,
      downloadSpeed: typeof w.downloadSpeed === 'function' ? w.downloadSpeed() : 0,
      uploadSpeed: typeof w.uploadSpeed === 'function' ? w.uploadSpeed() : 0,
      downloaded: w.downloaded || 0,
      uploaded: w.uploaded || 0,
    }));
  }

  getPieceBitfield(torrentId: string): { totalPieces: number; pieceLength: number; completedPieces: number[] } | null {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t) return null;
    const completedPieces: number[] = [];
    for (let i = 0; i < t.pieces.length; i++) {
      if (t.bitfield?.get(i)) {
        completedPieces.push(i);
      }
    }
    return {
      totalPieces: t.pieces.length,
      pieceLength: t.pieceLength,
      completedPieces,
    };
  }

  async pauseTorrent(torrentId: string): Promise<void> {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t) return;
    t.pause();
    if (t.pieces.length > 0) {
      t.deselect(0, t.pieces.length - 1, 0);
    }
    const meta = this.metaMap.get(t.infoHash.toLowerCase());
    if (meta) meta.statusOverride = 'paused';
  }

  async resumeTorrent(torrentId: string): Promise<void> {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    if (!t) return;
    t.resume();
    const meta = this.metaMap.get(t.infoHash.toLowerCase());
    if (meta) {
      meta.statusOverride = undefined;
      for (const idx of meta.selectedFiles) {
        t.files[idx]?.select();
      }
    }
  }

  async removeTorrent(torrentId: string, deleteFiles: boolean): Promise<void> {
    const t = this.client.torrents.find((item) => item.infoHash.toLowerCase() === torrentId.toLowerCase());
    const savePath = t?.path;
    if (t) {
      await new Promise<void>((resolve) => {
        t.destroy({ destroyStore: deleteFiles }, () => resolve());
      });
    }
    this.metaMap.delete(torrentId.toLowerCase());
    if (deleteFiles && savePath) {
      try {
        await fs.rm(savePath, { recursive: true, force: true });
      } catch (err) {
        logger.warn({ err, savePath }, 'Failed to clean up torrent directory');
      }
    }
  }

  async destroy(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.client.destroy(() => resolve());
    });
  }

  private toSessionInfo(t: WebTorrentTorrent): TorrentSessionInfo {
    const id = t.infoHash.toLowerCase();
    const meta = this.metaMap.get(id);

    let status: TorrentStatus = 'downloading';
    if (meta?.statusOverride) {
      status = meta.statusOverride;
    } else if (!t.ready) {
      status = 'fetching_metadata';
    } else if (t.done) {
      status = 'completed';
    } else if (t.paused) {
      status = 'paused';
    }

    const files: TorrentFileInfo[] = (t.files || []).map((f: WebTorrentFile, index: number) => {
      const { mimeType, mediaType } = classifyFile(f.name);
      return {
        index,
        name: f.name,
        path: f.path,
        length: f.length,
        offset: f.offset,
        mimeType,
        mediaType,
        downloaded: f.downloaded,
        progress: f.length > 0 ? Math.min(1, f.downloaded / f.length) : 0,
        isSelected: meta?.selectedFiles.has(index) ?? false,
      };
    });

    return {
      id,
      name: t.name || `Torrent ${id.slice(0, 8)}`,
      magnetURI: t.magnetURI,
      status,
      totalSize: t.length || 0,
      downloaded: t.downloaded || 0,
      uploaded: t.uploaded || 0,
      progress: Number.isFinite(t.progress) ? t.progress : 0,
      downloadSpeed: t.downloadSpeed || 0,
      uploadSpeed: t.uploadSpeed || 0,
      numPeers: t.numPeers || 0,
      pieceLength: t.pieceLength || 0,
      numPieces: t.pieces?.length || 0,
      trackers: t.announce || [],
      files,
      savePath: t.path,
      addedAt: meta?.addedAt ?? Date.now(),
      lastError: meta?.lastError,
      timeToMetadataMs: meta?.timeToMetadataMs,
    };
  }
}
