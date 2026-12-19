import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import fs from 'node:fs/promises';
import type { AppConfig } from '../config.js';
import type { MetricsCollector } from '../metrics/collector.js';
import type { DownloadManager } from '../downloads/DownloadManager.js';
import type { CacheManager } from '../cache/CacheManager.js';
import type { StreamingEngine } from '../streaming/StreamingEngine.js';
import type { MediaPipeline } from '../media/MediaPipeline.js';
import { getAvailableDiskBytes } from '../utils/security.js';

const FavoriteSchema = z.object({
  torrentId: z.string().min(1),
  fileIndex: z.number().int().min(0),
  title: z.string().min(1),
  mediaType: z.string().default('video'),
  isFavorite: z.boolean().default(true),
});

const ProgressSchema = z.object({
  torrentId: z.string().min(1),
  fileIndex: z.number().int().min(0),
  fileName: z.string().min(1),
  torrentName: z.string().min(1),
  positionSeconds: z.number().min(0),
  durationSeconds: z.number().min(0),
});

const SettingsPatchSchema = z.object({
  downloadsDir: z.string().min(1).optional(),
  maxCacheSizeBytes: z.number().int().min(256 * 1024 * 1024).optional(),
  maxActiveTorrents: z.number().int().min(1).max(25).optional(),
  maxConnectionsPerTorrent: z.number().int().min(10).max(300).optional(),
  startupBufferBytes: z.number().int().min(512 * 1024).max(64 * 1024 * 1024).optional(),
  lookAheadBytes: z.number().int().min(4 * 1024 * 1024).max(256 * 1024 * 1024).optional(),
  preferHardwareAccel: z.boolean().optional(),
});

export async function registerLibraryRoutes(
  app: FastifyInstance,
  deps: {
    db: Database.Database;
    config: AppConfig;
    metrics: MetricsCollector;
    downloadManager: DownloadManager;
    cacheManager: CacheManager;
    streaming: StreamingEngine;
    media: MediaPipeline;
  }
): Promise<void> {
  const { db, config, metrics, downloadManager, cacheManager, streaming, media } = deps;

  app.get('/api/v1/library', async () => {
    const items = db.prepare('SELECT * FROM library_items ORDER BY added_at DESC').all();
    const torrents = db.prepare('SELECT * FROM torrents ORDER BY added_at DESC').all();
    return { items, torrents };
  });

  app.post('/api/v1/library/favorite', async (req, reply) => {
    const parsed = FavoriteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid payload' });
    const d = parsed.data;
    db.prepare(`
      INSERT INTO library_items (torrent_id, file_index, title, media_type, is_favorite, added_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(torrent_id, file_index) DO UPDATE SET
        is_favorite = excluded.is_favorite,
        title = excluded.title
    `).run(d.torrentId, d.fileIndex, d.title, d.mediaType, d.isFavorite ? 1 : 0, Date.now());
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/library/:id', async (req) => {
    db.prepare('DELETE FROM library_items WHERE id = ?').run(Number(req.params.id));
    return { ok: true };
  });

  app.get('/api/v1/history', async () => {
    const items = db.prepare('SELECT * FROM watch_history ORDER BY last_watched_at DESC LIMIT 100').all();
    return { history: items };
  });

  app.post('/api/v1/history/progress', async (req, reply) => {
    const parsed = ProgressSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid progress payload' });
    const d = parsed.data;
    const completed = d.durationSeconds > 0 && d.positionSeconds / d.durationSeconds > 0.92 ? 1 : 0;

    db.prepare(`
      INSERT INTO watch_history (torrent_id, file_index, file_name, torrent_name, position_seconds, duration_seconds, completed, last_watched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(torrent_id, file_index) DO UPDATE SET
        position_seconds = excluded.position_seconds,
        duration_seconds = excluded.duration_seconds,
        completed = excluded.completed,
        last_watched_at = excluded.last_watched_at
    `).run(d.torrentId, d.fileIndex, d.fileName, d.torrentName, d.positionSeconds, d.durationSeconds, completed, Date.now());

    return { ok: true };
  });

  app.delete('/api/v1/history', async () => {
    db.prepare('DELETE FROM watch_history').run();
    return { ok: true };
  });

  app.get('/api/v1/downloads', async () => {
    const downloads = downloadManager.listJobs();
    const availableDiskBytes = await getAvailableDiskBytes(config.downloadsDir);
    return { downloads, downloadsDir: config.downloadsDir, availableDiskBytes };
  });

  app.post<{ Params: { id: string } }>('/api/v1/downloads/:id/pause', async (req) => {
    downloadManager.pauseJob(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/v1/downloads/:id/resume', async (req, reply) => {
    const job = await downloadManager.resumeJob(req.params.id);
    if (!job) return reply.code(404).send({ error: 'Download job not found' });
    return job;
  });

  app.post<{ Params: { id: string } }>('/api/v1/downloads/:id/cancel', async (req) => {
    await downloadManager.cancelJob(req.params.id, true);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/downloads/:id', async (req) => {
    downloadManager.removeJob(req.params.id);
    return { ok: true };
  });

  app.get('/api/v1/settings', async () => {
    const availableCacheDiskBytes = await getAvailableDiskBytes(config.cacheDir);
    const cacheUsage = await cacheManager.getUsage();
    return {
      settings: {
        downloadsDir: config.downloadsDir,
        cacheDir: config.cacheDir,
        maxCacheSizeBytes: config.maxCacheSizeBytes,
        maxActiveTorrents: config.maxActiveTorrents,
        maxConnectionsPerTorrent: config.maxConnectionsPerTorrent,
        startupBufferBytes: config.startupBufferBytes,
        lookAheadBytes: config.lookAheadBytes,
        preferHardwareAccel: config.preferHardwareAccel,
      },
      cacheUsage,
      availableCacheDiskBytes,
    };
  });

  app.patch('/api/v1/settings', async (req, reply) => {
    const parsed = SettingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid settings payload', details: parsed.error.flatten() });
    }
    const patch = parsed.data;
    const upsert = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const tx = db.transaction(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined) {
          upsert.run(k, JSON.stringify(v));
        }
      }
    });
    tx();

    // Apply live to runtime config
    if (patch.downloadsDir !== undefined) config.downloadsDir = patch.downloadsDir;
    if (patch.maxCacheSizeBytes !== undefined) config.maxCacheSizeBytes = patch.maxCacheSizeBytes;
    if (patch.maxActiveTorrents !== undefined) config.maxActiveTorrents = patch.maxActiveTorrents;
    if (patch.maxConnectionsPerTorrent !== undefined) config.maxConnectionsPerTorrent = patch.maxConnectionsPerTorrent;
    if (patch.startupBufferBytes !== undefined) config.startupBufferBytes = patch.startupBufferBytes;
    if (patch.lookAheadBytes !== undefined) config.lookAheadBytes = patch.lookAheadBytes;
    if (patch.preferHardwareAccel !== undefined) config.preferHardwareAccel = patch.preferHardwareAccel;

    return { ok: true, settings: config };
  });

  app.post('/api/v1/settings/cleanup-cache', async () => {
    try {
      const evicted = await cacheManager.enforceLimit();
      if (evicted.evictedCount === 0) {
        await fs.rm(config.cacheDir, { recursive: true, force: true });
        await fs.mkdir(config.cacheDir, { recursive: true });
      }
      return { ok: true, evicted };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Cleanup failed' };
    }
  });

  app.get('/api/v1/metrics', async () => {
    return {
      ...metrics.getSnapshot(),
      cacheUsage: await cacheManager.getUsage(),
      bufferStates: streaming.bufferEngine.getAllSnapshots(),
      ffmpegJobs: media.getActiveJobs(),
    };
  });
}
