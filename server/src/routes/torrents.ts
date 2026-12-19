import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SessionManager } from '../torrent/SessionManager.js';
import type { ITorrentEngine } from '../types/torrent.js';
import type { StreamingEngine } from '../streaming/StreamingEngine.js';
import type { MediaPipeline } from '../media/MediaPipeline.js';
import type { DownloadManager } from '../downloads/DownloadManager.js';
import type { AppConfig } from '../config.js';
import { parseRangeHeader } from '../streaming/StreamingEngine.js';
import { validateMagnetOrHash, sanitizeFilename } from '../utils/security.js';
import { classifyFile } from '../utils/mediaClassifier.js';

const AddMagnetSchema = z.object({
  magnet: z.string().min(1).max(4096),
});

const SelectFilesSchema = z.object({
  fileIndices: z.array(z.number().int().min(0)),
  selected: z.boolean().default(true),
});

const PlaybackStateSchema = z.object({
  fileIndex: z.number().int().min(0),
  paused: z.boolean(),
});

export async function registerTorrentRoutes(
  app: FastifyInstance,
  deps: {
    sessionManager: SessionManager;
    engine: ITorrentEngine;
    streaming: StreamingEngine;
    media: MediaPipeline;
    downloadManager: DownloadManager;
    config: AppConfig;
  }
): Promise<void> {
  const { sessionManager, engine, streaming, media, downloadManager, config } = deps;

  app.post('/api/v1/torrents', async (req, reply) => {
    const parsed = AddMagnetSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid request body', details: parsed.error.flatten() });
    }

    const check = validateMagnetOrHash(parsed.data.magnet);
    if (!check.valid || !check.normalizedMagnet) {
      return reply.code(400).send({ error: check.error || 'Invalid magnet URI' });
    }

    try {
      const info = await sessionManager.addMagnet(check.normalizedMagnet);
      return reply.code(201).send(info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add magnet';
      const status = msg.includes('timed out') ? 504 : 500;
      return reply.code(status).send({ error: msg });
    }
  });

  app.post('/api/v1/torrents/upload', async (req, reply) => {
    const file = await req.file({ limits: { fileSize: 10 * 1024 * 1024 } });
    if (!file) {
      return reply.code(400).send({ error: 'No .torrent file uploaded.' });
    }
    if (!file.filename.toLowerCase().endsWith('.torrent')) {
      return reply.code(400).send({ error: 'Uploaded file must have a .torrent extension.' });
    }

    try {
      const buffer = await file.toBuffer();
      const info = await sessionManager.addTorrentFile(buffer, sanitizeFilename(file.filename));
      return reply.code(201).send(info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid .torrent file';
      return reply.code(400).send({ error: msg });
    }
  });

  app.get('/api/v1/torrents', async () => {
    return { torrents: sessionManager.listAll() };
  });

  app.get<{ Params: { id: string } }>('/api/v1/torrents/:id', async (req, reply) => {
    const live = engine.getTorrent(req.params.id);
    if (live) return live;
    const all = sessionManager.listAll();
    const found = all.find((t) => t.id === req.params.id);
    if (!found) return reply.code(404).send({ error: 'Torrent not found' });
    return found;
  });

  app.get<{ Params: { id: string } }>('/api/v1/torrents/:id/files', async (req, reply) => {
    const t = engine.getTorrent(req.params.id) || sessionManager.listAll().find((x) => x.id === req.params.id);
    if (!t) return reply.code(404).send({ error: 'Torrent not found' });
    return { id: t.id, name: t.name, files: t.files };
  });

  app.post<{ Params: { id: string } }>('/api/v1/torrents/:id/select', async (req, reply) => {
    const parsed = SelectFilesSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid selection payload' });
    }
    for (const idx of parsed.data.fileIndices) {
      engine.selectFile(req.params.id, idx, parsed.data.selected);
    }
    const updated = engine.getTorrent(req.params.id);
    if (!updated) return reply.code(404).send({ error: 'Torrent not found or not active' });
    sessionManager.persistSession(updated);
    return updated;
  });

  app.post<{ Params: { id: string } }>('/api/v1/torrents/:id/playback-state', async (req, reply) => {
    const parsed = PlaybackStateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid playback state payload' });
    streaming.bufferEngine.setPaused(req.params.id, parsed.data.fileIndex, parsed.data.paused);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/v1/torrents/:id/pause', async (req) => {
    await sessionManager.pause(req.params.id);
    return { ok: true, id: req.params.id, status: 'paused' };
  });

  app.post<{ Params: { id: string } }>('/api/v1/torrents/:id/resume', async (req, reply) => {
    const info = await sessionManager.resume(req.params.id);
    if (!info) return reply.code(404).send({ error: 'Torrent not found' });
    return info;
  });

  app.delete<{ Params: { id: string }; Querystring: { deleteData?: string } }>(
    '/api/v1/torrents/:id',
    async (req) => {
      const deleteData = req.query.deleteData === 'true';
      streaming.bufferEngine.removeTorrent(req.params.id);
      await media.stopSession(req.params.id);
      await sessionManager.remove(req.params.id, deleteData);
      return { ok: true, id: req.params.id };
    }
  );

  app.get<{ Params: { id: string } }>('/api/v1/torrents/:id/stats', async (req, reply) => {
    const t = engine.getTorrent(req.params.id);
    if (!t) return reply.code(404).send({ error: 'Active torrent not found' });
    const bufferStates = streaming.bufferEngine.getAllSnapshots().filter((b) => b.torrentId === req.params.id);
    return {
      torrent: t,
      peers: engine.getPeers(req.params.id),
      bitfield: engine.getPieceBitfield(req.params.id),
      bufferStates,
      ffmpegJobs: media.getActiveJobs().filter((j) => j.torrentId === req.params.id),
    };
  });

  const ensureFileHandle = async (torrentId: string, fileIndex: number) => {
    let file = engine.getFileHandle(torrentId, fileIndex);
    if (!file) {
      await sessionManager.resume(torrentId).catch(() => null);
      file = engine.getFileHandle(torrentId, fileIndex);
    }
    return file;
  };

  // HTTP Range Streaming (GET + HEAD)
  app.route<{ Params: { id: string; fileId: string } }>({
    method: ['GET', 'HEAD'],
    url: '/api/v1/torrents/:id/stream/:fileId',
    handler: async (req, reply) => {
      const fileIndex = Number(req.params.fileId);
      if (!Number.isInteger(fileIndex) || fileIndex < 0) {
        return reply.code(400).send({ error: 'Invalid fileId' });
      }

      const file = await ensureFileHandle(req.params.id, fileIndex);
      if (!file) {
        return reply.code(404).send({ error: 'Torrent or file not found in active engine' });
      }

      const { mimeType } = classifyFile(file.name);
      const fileSize = file.length;
      const rangeHeader = req.headers.range;

      reply.header('Accept-Ranges', 'bytes');
      reply.header('Cache-Control', 'no-store');

      if (!rangeHeader) {
        reply.header('Content-Type', mimeType);
        reply.header('Content-Length', String(fileSize));
        if (req.method === 'HEAD') {
          return reply.code(200).send();
        }
        const opened = streaming.openRangeStream(req.params.id, fileIndex, 0, Math.max(0, fileSize - 1));
        if (!opened) return reply.code(404).send({ error: 'Stream unavailable' });
        req.raw.on('close', opened.cleanup);
        return reply.code(200).send(opened.stream);
      }

      const parsed = parseRangeHeader(rangeHeader, fileSize);
      if (!parsed.valid) {
        reply.header('Content-Range', `bytes */${fileSize}`);
        return reply.code(416).send({ error: 'Range Not Satisfiable' });
      }

      reply.header('Content-Type', mimeType);
      reply.header('Content-Range', `bytes ${parsed.start}-${parsed.end}/${fileSize}`);
      reply.header('Content-Length', String(parsed.chunkSize));

      if (req.method === 'HEAD') {
        return reply.code(206).send();
      }

      const opened = streaming.openRangeStream(req.params.id, fileIndex, parsed.start, parsed.end);
      if (!opened) return reply.code(404).send({ error: 'Stream unavailable' });
      req.raw.on('close', opened.cleanup);
      return reply.code(206).send(opened.stream);
    },
  });

  // Media Probing + bitrate registration for AdaptiveBufferEngine
  app.get<{ Params: { id: string; fileId: string } }>('/api/v1/torrents/:id/probe/:fileId', async (req, reply) => {
    const fileIndex = Number(req.params.fileId);
    const file = await ensureFileHandle(req.params.id, fileIndex);
    if (!file) return reply.code(404).send({ error: 'File not found' });

    const localStreamUrl = `http://${config.host}:${config.port}/api/v1/torrents/${req.params.id}/stream/${fileIndex}`;
    const probe = await media.probeStream(localStreamUrl, file.name);
    if (probe.durationSeconds > 0) {
      streaming.bufferEngine.setMediaBitrate(req.params.id, fileIndex, file.length, probe.durationSeconds);
    }
    return probe;
  });

  // Lossless video-copy remux OR hardware-accelerated H.264 transcode fallback
  app.get<{
    Params: { id: string; fileId: string };
    Querystring: { audio?: string; start?: string; videoCodec?: string; transcode?: string };
  }>('/api/v1/torrents/:id/remux/:fileId', async (req, reply) => {
    const fileIndex = Number(req.params.fileId);
    const file = await ensureFileHandle(req.params.id, fileIndex);
    if (!file) return reply.code(404).send({ error: 'File not found' });

    const audioIdx = req.query.audio ? Math.max(0, Number(req.query.audio)) : 0;
    const startSec = req.query.start ? Math.max(0, Number(req.query.start)) : 0;
    const localStreamUrl = `http://${config.host}:${config.port}/api/v1/torrents/${req.params.id}/stream/${fileIndex}`;

    const { proc, cleanup } = media.spawnRemuxStream({
      torrentId: req.params.id,
      fileIndex,
      fileName: file.name,
      localStreamUrl,
      audioIdx,
      startSec,
      videoCodec: req.query.videoCodec,
      transcodeVideo: req.query.transcode === 'true',
    });

    req.raw.on('close', cleanup);
    reply.header('Content-Type', 'video/mp4');
    reply.header('Cache-Control', 'no-store');
    return reply.send(proc.stdout);
  });

  // Embedded or sidecar subtitle extraction as WebVTT
  app.get<{ Params: { id: string; fileId: string }; Querystring: { streamIndex?: string } }>(
    '/api/v1/torrents/:id/subtitles/:fileId',
    async (req, reply) => {
      const fileIndex = Number(req.params.fileId);
      const file = await ensureFileHandle(req.params.id, fileIndex);
      if (!file) return reply.code(404).send({ error: 'File not found' });

      reply.header('Content-Type', 'text/vtt; charset=utf-8');

      if (file.name.toLowerCase().endsWith('.vtt')) {
        const stream = file.createReadStream();
        return reply.send(stream);
      }

      const localStreamUrl = `http://${config.host}:${config.port}/api/v1/torrents/${req.params.id}/stream/${fileIndex}`;
      if (file.name.toLowerCase().endsWith('.srt') || file.name.toLowerCase().endsWith('.ass')) {
        const vtt = await media.convertSubtitleTextToVtt(localStreamUrl);
        return reply.send(vtt);
      }

      const streamIndex = req.query.streamIndex ? Number(req.query.streamIndex) : 0;
      const vtt = await media.extractSubtitleAsVtt(localStreamUrl, streamIndex);
      return reply.send(vtt);
    }
  );

  // Direct file download
  app.get<{ Params: { id: string; fileId: string } }>('/api/v1/torrents/:id/download/:fileId', async (req, reply) => {
    const fileIndex = Number(req.params.fileId);
    const file = engine.getFileHandle(req.params.id, fileIndex);
    if (!file) return reply.code(404).send({ error: 'File not found' });

    file.select();
    const { mimeType } = classifyFile(file.name);
    const safeName = sanitizeFilename(file.name);
    reply.header('Content-Type', mimeType);
    reply.header('Content-Length', String(file.length));
    reply.header('Content-Disposition', `attachment; filename="${safeName}"`);

    const stream = file.createReadStream();
    req.raw.on('close', () => {
      const destroyable = stream as unknown as { destroy?: () => void };
      destroyable.destroy?.();
    });
    return reply.send(stream);
  });

  // Managed persistent download to local downloads directory
  app.post<{ Params: { id: string; fileId: string }; Body: { destinationDir?: string } }>(
    '/api/v1/torrents/:id/save/:fileId',
    async (req, reply) => {
      const fileIndex = Number(req.params.fileId);
      try {
        const job = await downloadManager.startFileSave(req.params.id, fileIndex, req.body?.destinationDir);
        return reply.code(202).send({
          downloadId: job.id,
          destinationPath: job.destination_path,
          fileName: job.file_name,
          size: job.total_bytes,
          job,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        const status = msg.includes('Insufficient disk space') ? 507 : msg.includes('not found') ? 404 : 400;
        return reply.code(status).send({ error: msg });
      }
    }
  );
}
