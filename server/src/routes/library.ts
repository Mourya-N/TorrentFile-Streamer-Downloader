import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import fs from 'node:fs/promises';
import type { AppConfig } from '../config.js';
import type { MetricsCollector } from '../metrics/collector.js';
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

export async function registerLibraryRoutes(
  app: FastifyInstance,
  deps: { db: Database.Database; config: AppConfig; metrics: MetricsCollector }
): Promise<void> {
  const { db, config, metrics } = deps;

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
    const downloads = db.prepare('SELECT * FROM downloads ORDER BY created_at DESC').all();
    const availableDiskBytes = await getAvailableDiskBytes(config.downloadsDir);
    return { downloads, downloadsDir: config.downloadsDir, availableDiskBytes };
  });

  app.get('/api/v1/settings', async () => {
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const custom: Record<string, unknown> = {};
    for (const r of rows) {
      try {
        custom[r.key] = JSON.parse(r.value);
      } catch {
        custom[r.key] = r.value;
      }
    }
    const availableCacheDiskBytes = await getAvailableDiskBytes(config.cacheDir);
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
        ...custom,
      },
      availableCacheDiskBytes,
    };
  });

  app.patch('/api/v1/settings', async (req) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const tx = db.transaction(() => {
      for (const [k, v] of Object.entries(body)) {
        upsert.run(k, JSON.stringify(v));
      }
    });
    tx();
    return { ok: true };
  });

  app.post('/api/v1/settings/cleanup-cache', async () => {
    try {
      await fs.rm(config.cacheDir, { recursive: true, force: true });
      await fs.mkdir(config.cacheDir, { recursive: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Cleanup failed' };
    }
  });

  app.get('/api/v1/metrics', async () => {
    return metrics.getSnapshot();
  });
}
