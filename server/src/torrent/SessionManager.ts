import type Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs/promises';
import { logger } from '../logger.js';
import type { AppConfig } from '../config.js';
import type { ITorrentEngine, TorrentSessionInfo } from '../types/torrent.js';
import { WsHub } from '../ws/hub.js';
import { MetricsCollector } from '../metrics/collector.js';
import { safeResolveWithin } from '../utils/security.js';

export class SessionManager {
  private lastBroadcastMap = new Map<string, number>();

  constructor(
    private db: Database.Database,
    private engine: ITorrentEngine,
    private config: AppConfig,
    private wsHub: WsHub,
    private metrics: MetricsCollector
  ) {}

  async addMagnet(magnetURI: string): Promise<TorrentSessionInfo> {
    const activeCount = this.engine.listTorrents().filter((t) => t.status === 'downloading' || t.status === 'fetching_metadata').length;
    if (activeCount >= this.config.maxActiveTorrents) {
      throw new Error(`Maximum active torrent limit (${this.config.maxActiveTorrents}) reached. Pause or remove a torrent first.`);
    }

    const tempDir = path.join(this.config.cacheDir, 'torrents');
    await fs.mkdir(tempDir, { recursive: true });

    const info = await this.engine.addMagnet(magnetURI, tempDir, this.config.metadataTimeoutMs);
    if (info.timeToMetadataMs !== undefined) {
      this.metrics.recordMetadataTime(info.timeToMetadataMs);
    }
    this.persistSession(info);
    this.wsHub.broadcast('torrent:metadata', info);
    return info;
  }

  async addTorrentFile(buffer: Buffer, originalName: string): Promise<TorrentSessionInfo> {
    const activeCount = this.engine.listTorrents().filter((t) => t.status === 'downloading' || t.status === 'fetching_metadata').length;
    if (activeCount >= this.config.maxActiveTorrents) {
      throw new Error(`Maximum active torrent limit (${this.config.maxActiveTorrents}) reached.`);
    }

    const tempDir = path.join(this.config.cacheDir, 'torrents');
    await fs.mkdir(tempDir, { recursive: true });

    const info = await this.engine.addTorrentFile(buffer, tempDir, this.config.metadataTimeoutMs);
    if (info.timeToMetadataMs !== undefined) {
      this.metrics.recordMetadataTime(info.timeToMetadataMs);
    }

    // Save .torrent file for session recovery
    const torrentMetaDir = path.join(this.config.dataDir, 'torrents');
    await fs.mkdir(torrentMetaDir, { recursive: true });
    const safeFile = safeResolveWithin(torrentMetaDir, `${info.id}.torrent`);
    await fs.writeFile(safeFile, buffer);

    this.persistSession(info, safeFile);
    logger.info({ id: info.id, originalName }, 'Torrent file ingested');
    this.wsHub.broadcast('torrent:metadata', info);
    return info;
  }

  persistSession(info: TorrentSessionInfo, torrentFilePath?: string): void {
    const now = Date.now();
    const upsertTorrent = this.db.prepare(`
      INSERT INTO torrents (id, name, magnet_uri, torrent_file_path, total_size, file_count, status, progress, save_path, added_at, updated_at, last_error)
      VALUES (@id, @name, @magnet_uri, @torrent_file_path, @total_size, @file_count, @status, @progress, @save_path, @added_at, @updated_at, @last_error)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        total_size = excluded.total_size,
        file_count = excluded.file_count,
        status = excluded.status,
        progress = excluded.progress,
        updated_at = excluded.updated_at,
        last_error = excluded.last_error
    `);

    upsertTorrent.run({
      id: info.id,
      name: info.name,
      magnet_uri: info.magnetURI,
      torrent_file_path: torrentFilePath ?? null,
      total_size: info.totalSize,
      file_count: info.files.length,
      status: info.status,
      progress: info.progress,
      save_path: info.savePath,
      added_at: info.addedAt,
      updated_at: now,
      last_error: info.lastError ?? null,
    });

    const upsertFile = this.db.prepare(`
      INSERT INTO torrent_files (id, torrent_id, file_index, name, path, size, mime_type, media_type, is_selected, downloaded_bytes)
      VALUES (@id, @torrent_id, @file_index, @name, @path, @size, @mime_type, @media_type, @is_selected, @downloaded_bytes)
      ON CONFLICT(torrent_id, file_index) DO UPDATE SET
        downloaded_bytes = excluded.downloaded_bytes,
        is_selected = excluded.is_selected
    `);

    const tx = this.db.transaction(() => {
      for (const f of info.files) {
        upsertFile.run({
          id: `${info.id}:${f.index}`,
          torrent_id: info.id,
          file_index: f.index,
          name: f.name,
          path: f.path,
          size: f.length,
          mime_type: f.mimeType,
          media_type: f.mediaType,
          is_selected: f.isSelected ? 1 : 0,
          downloaded_bytes: f.downloaded,
        });
      }
    });
    tx();
  }

  handleProgressUpdate(info: TorrentSessionInfo): void {
    const now = Date.now();
    const last = this.lastBroadcastMap.get(info.id) ?? 0;
    if (now - last < 500) return; // throttle WS progress to 2Hz per torrent
    this.lastBroadcastMap.set(info.id, now);
    this.wsHub.broadcast('torrent:progress', {
      id: info.id,
      status: info.status,
      progress: info.progress,
      downloaded: info.downloaded,
      downloadSpeed: info.downloadSpeed,
      uploadSpeed: info.uploadSpeed,
      numPeers: info.numPeers,
      files: info.files.map((f) => ({
        index: f.index,
        downloaded: f.downloaded,
        progress: f.progress,
      })),
    });
  }

  listAll(): TorrentSessionInfo[] {
    const active = this.engine.listTorrents();
    const activeMap = new Map(active.map((t) => [t.id, t]));

    const rows = this.db.prepare('SELECT * FROM torrents ORDER BY added_at DESC').all() as Array<{
      id: string;
      name: string;
      magnet_uri: string;
      total_size: number;
      status: string;
      progress: number;
      save_path: string;
      added_at: number;
      last_error: string | null;
    }>;

    return rows.map((r) => {
      const live = activeMap.get(r.id);
      if (live) return live;
      const files = this.db
        .prepare('SELECT * FROM torrent_files WHERE torrent_id = ? ORDER BY file_index ASC')
        .all(r.id) as Array<{
        file_index: number;
        name: string;
        path: string;
        size: number;
        mime_type: string;
        media_type: 'video' | 'audio' | 'subtitle' | 'document' | 'other';
        is_selected: number;
        downloaded_bytes: number;
      }>;

      return {
        id: r.id,
        name: r.name,
        magnetURI: r.magnet_uri || '',
        status: (r.status as TorrentSessionInfo['status']) || 'paused',
        totalSize: r.total_size,
        downloaded: Math.round(r.total_size * r.progress),
        uploaded: 0,
        progress: r.progress,
        downloadSpeed: 0,
        uploadSpeed: 0,
        numPeers: 0,
        pieceLength: 0,
        numPieces: 0,
        trackers: [],
        files: files.map((f) => ({
          index: f.file_index,
          name: f.name,
          path: f.path,
          length: f.size,
          offset: 0,
          mimeType: f.mime_type,
          mediaType: f.media_type,
          downloaded: f.downloaded_bytes,
          progress: f.size > 0 ? f.downloaded_bytes / f.size : 0,
          isSelected: f.is_selected === 1,
        })),
        savePath: r.save_path,
        addedAt: r.added_at,
        lastError: r.last_error ?? undefined,
      };
    });
  }

  async pause(id: string): Promise<void> {
    await this.engine.pauseTorrent(id);
    this.db.prepare('UPDATE torrents SET status = ?, updated_at = ? WHERE id = ?').run('paused', Date.now(), id);
  }

  async resume(id: string): Promise<TorrentSessionInfo | null> {
    const live = this.engine.getTorrent(id);
    if (live) {
      await this.engine.resumeTorrent(id);
      this.db.prepare('UPDATE torrents SET status = ?, updated_at = ? WHERE id = ?').run('downloading', Date.now(), id);
      return this.engine.getTorrent(id);
    }

    const row = this.db.prepare('SELECT magnet_uri, torrent_file_path FROM torrents WHERE id = ?').get(id) as
      | { magnet_uri: string | null; torrent_file_path: string | null }
      | undefined;

    if (!row) return null;
    if (row.torrent_file_path) {
      try {
        const buf = await fs.readFile(row.torrent_file_path);
        return await this.addTorrentFile(buf, `${id}.torrent`);
      } catch {
        // fallback to magnet
      }
    }
    if (row.magnet_uri) {
      return await this.addMagnet(row.magnet_uri);
    }
    return null;
  }

  async remove(id: string, deleteData: boolean): Promise<void> {
    await this.engine.removeTorrent(id, deleteData);
    this.db.prepare('DELETE FROM torrents WHERE id = ?').run(id);
    this.wsHub.broadcast('torrent:removed', { id });
  }
}
