import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import fs from 'node:fs';
import path from 'node:path';
import { defaultConfig, type AppConfig } from './config.js';
import { initDatabase } from './db/database.js';
import { WsHub } from './ws/hub.js';
import { MetricsCollector } from './metrics/collector.js';
import { WebTorrentAdapter } from './torrent/WebTorrentAdapter.js';
import { SessionManager } from './torrent/SessionManager.js';
import { StreamingEngine } from './streaming/StreamingEngine.js';
import { MediaPipeline } from './media/MediaPipeline.js';
import { DownloadManager } from './downloads/DownloadManager.js';
import { CacheManager } from './cache/CacheManager.js';
import { registerTorrentRoutes } from './routes/torrents.js';
import { registerLibraryRoutes } from './routes/library.js';
import type { ITorrentEngine } from './types/torrent.js';

export interface AppContext {
  app: FastifyInstance;
  engine: ITorrentEngine;
  sessionManager: SessionManager;
  streaming: StreamingEngine;
  media: MediaPipeline;
  downloadManager: DownloadManager;
  cacheManager: CacheManager;
  close: () => Promise<void>;
}

const TRUSTED_LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export async function buildApp(overrides?: Partial<AppConfig> & { engine?: ITorrentEngine }): Promise<AppContext> {
  const config: AppConfig = { ...defaultConfig, ...overrides };
  const app = Fastify({ logger: false });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin || TRUSTED_LOCAL_ORIGIN.test(origin)) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
  });

  // Host-header (DNS rebinding) & CSRF/Origin protection
  app.addHook('onRequest', async (req, reply) => {
    const hostHeader = req.headers.host;
    if (hostHeader && !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader)) {
      return reply.code(403).send({ error: 'Untrusted Host header' });
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && !TRUSTED_LOCAL_ORIGIN.test(origin)) {
        return reply.code(403).send({ error: 'Cross-origin mutating request rejected' });
      }
    }
  });

  await app.register(multipart);
  await app.register(websocket);
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Veloce Local Torrent Streaming API',
        version: '1.1.0',
        description: 'Local-first BitTorrent streaming, lossless remux/transcode, download manager, and media library API.',
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  const db = initDatabase(config.dbPath);

  // Hydrate runtime config from persisted SQLite settings
  const savedSettings = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  for (const row of savedSettings) {
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (row.key === 'maxCacheSizeBytes' && typeof parsed === 'number' && parsed > 0) config.maxCacheSizeBytes = parsed;
      if (row.key === 'maxActiveTorrents' && typeof parsed === 'number' && parsed > 0) config.maxActiveTorrents = parsed;
      if (row.key === 'maxConnectionsPerTorrent' && typeof parsed === 'number' && parsed > 0) config.maxConnectionsPerTorrent = parsed;
      if (row.key === 'startupBufferBytes' && typeof parsed === 'number' && parsed > 0) config.startupBufferBytes = parsed;
      if (row.key === 'lookAheadBytes' && typeof parsed === 'number' && parsed > 0) config.lookAheadBytes = parsed;
      if (row.key === 'preferHardwareAccel' && typeof parsed === 'boolean') config.preferHardwareAccel = parsed;
      if (row.key === 'downloadsDir' && typeof parsed === 'string' && parsed.length > 0) config.downloadsDir = parsed;
    } catch {
      // ignore invalid JSON setting
    }
  }

  const wsHub = new WsHub();
  const metrics = new MetricsCollector();

  let sessionManager!: SessionManager;
  const engine: ITorrentEngine =
    overrides?.engine ??
    new WebTorrentAdapter({
      maxConns: config.maxConnectionsPerTorrent,
      onMetadata: (info) => {
        sessionManager?.persistSession(info);
        wsHub.broadcast('torrent:metadata', info);
      },
      onProgress: (info) => {
        sessionManager?.handleProgressUpdate(info);
      },
      onDone: (info) => {
        sessionManager?.persistSession(info);
        wsHub.broadcast('torrent:done', info);
      },
      onError: (id, err) => {
        wsHub.broadcast('torrent:error', { id, message: err.message });
      },
    });

  sessionManager = new SessionManager(db, engine, config, wsHub, metrics);
  const streaming = new StreamingEngine(engine, config, metrics, wsHub);
  const media = new MediaPipeline(config);
  const downloadManager = new DownloadManager(db, engine, config, wsHub);
  const cacheManager = new CacheManager(config, engine, db);
  cacheManager.start();

  app.get('/api/v1/health', async () => ({
    status: 'ok',
    uptime: process.uptime(),
    wsClients: wsHub.clientCount,
  }));

  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, (socket) => {
      wsHub.addClient(socket);
    });
  });

  await registerTorrentRoutes(app, { sessionManager, engine, streaming, media, downloadManager, config });
  await registerLibraryRoutes(app, { db, config, metrics, downloadManager, cacheManager, streaming, media });

  const webDistDir = path.resolve(process.cwd(), '../web/dist');
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, { root: webDistDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/docs')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  const close = async () => {
    cacheManager.stop();
    downloadManager.destroy();
    metrics.destroy();
    await media.destroy();
    await engine.destroy();
    db.close();
    await app.close();
  };

  return { app, engine, sessionManager, streaming, media, downloadManager, cacheManager, close };
}
