import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import type { SessionManager } from '../torrent/SessionManager.js';
import type { ITorrentEngine } from '../types/torrent.js';
import type { StreamingEngine } from '../streaming/StreamingEngine.js';
import type { MediaPipeline } from '../media/MediaPipeline.js';
import type { AppConfig } from '../config.js';
import { parseRangeHeader } from '../streaming/StreamingEngine.js';
import { validateMagnetOrHash, sanitizeFilename, safeResolveWithin } from '../utils/security.js';
import { classifyFile } from '../utils/mediaClassifier.js';

const AddMagnetSchema = z.object({
  magnet: z.string().min(1).max(4096),
});

const SelectFilesSchema = z.object({
  fileIndices: z.array(z.number().int().min(0)),
  selected: z.boolean().default(true),
});

export async function registerTorrentRoutes(
  app: FastifyInstance,
  deps: {
    sessionManager: SessionManager;
    engine: ITorrentEngine;
    streaming: StreamingEngine;
    media: MediaPipeline;
    config: AppConfig;
  }
): Promise<void> {
  const { sessionManager, engine, streaming, media, config } = deps;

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

  app.post<{ Params: { id: string } }>('/api/v1/torrents/:id/pause', async (req, reply) => {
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
      await media.stopSession(req.params.id);
      await sessionManager.remove(req.params.id, deleteData);
      return { ok: true, id: req.params.id };
    }
  );

  app.get<{ Params: { id: string } }>('/api/v1/torrents/:id/stats', async (req, reply) => {
    const t = engine.getTorrent(req.params.id);
    if (!t) return reply.code(404).send({ error: 'Active torrent not found' });
    return {
      torrent: t,
      peers: engine.getPeers(req.params.id),
      bitfield: engine.getPieceBitfield(req.params.id),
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

  // Media Probing
  app.get<{ Params: { id: string; fileId: string } }>('/api/v1/torrents/:id/probe/:fileId', async (req, reply) => {
    const fileIndex = Number(req.params.fileId);
    const file = await ensureFileHandle(req.params.id, fileIndex);
    if (!file) return reply.code(404).send({ error: 'File not found' });

    const localStreamUrl = `http://${config.host}:${config.port}/api/v1/torrents/${req.params.id}/stream/${fileIndex}`;
    const probe = await media.probeStream(localStreamUrl, file.name);
    return probe;
  });

  // Lossless video-copy audio-track remux (fragmented MP4, no HLS, no video re-encoding)
  app.get<{ Params: { id: string; fileId: string }; Querystring: { audio?: string; start?: string; videoCodec?: string } }>(
    '/api/v1/torrents/:id/remux/:fileId',
    async (req, reply) => {
      const fileIndex = Number(req.params.fileId);
      const file = await ensureFileHandle(req.params.id, fileIndex);
      if (!file) return reply.code(404).send({ error: 'File not found' });

      const audioIdx = req.query.audio ? Math.max(0, Number(req.query.audio)) : 0;
      const startSec = req.query.start ? Math.max(0, Number(req.query.start)) : 0;
      const isHevc = req.query.videoCodec === 'hevc' || /hevc|x265|h\.?265/i.test(file.name);
      const localStreamUrl = `http://${config.host}:${config.port}/api/v1/torrents/${req.params.id}/stream/${fileIndex}`;

      const args: string[] = [
        '-v',
        'error',
        '-analyzeduration',
        '1500000',
        '-probesize',
        '1500000',
        '-fflags',
        '+genpts+discardcorrupt',
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '2',
      ];
      if (startSec > 0) {
        args.push('-ss', String(startSec));
      }
      args.push(
        '-i',
        localStreamUrl,
        '-map',
        '0:v:0',
        '-map',
        `0:a:${audioIdx}?`,
        '-c:v',
        'copy',
        ...(isHevc ? ['-tag:v', 'hvc1'] : []),
        '-c:a',
        'aac',
        '-ac',
        '2',
        '-b:a',
        '192k',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1'
      );

      const proc = spawn(config.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      req.raw.on('close', () => {
        proc.kill('SIGTERM');
      });

      reply.header('Content-Type', 'video/mp4');
      reply.header('Cache-Control', 'no-store');
      return reply.send(proc.stdout);
    }
  );

  // Embedded or sidecar subtitle extraction as WebVTT
  app.get<{ Params: { id: string; fileId: string }; Querystring: { streamIndex?: string } }>(
    '/api/v1/torrents/:id/subtitles/:fileId',
    async (req, reply) => {
      const fileIndex = Number(req.params.fileId);
      const file = await ensureFileHandle(req.params.id, fileIndex);
      if (!file) return reply.code(404).send({ error: 'File not found' });

      reply.header('Content-Type', 'text/vtt; charset=utf-8');

      // If it's a sidecar subtitle file (.vtt, .srt, .ass)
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

  // Save file to local downloads directory (managed background download)
  app.post<{ Params: { id: string; fileId: string } }>('/api/v1/torrents/:id/save/:fileId', async (req, reply) => {
    const fileIndex = Number(req.params.fileId);
    const file = engine.getFileHandle(req.params.id, fileIndex);
    if (!file) return reply.code(404).send({ error: 'File not found' });

    file.select();
    await fs.mkdir(config.downloadsDir, { recursive: true });
    const safeName = sanitizeFilename(file.name);
    const destPath = safeResolveWithin(config.downloadsDir, safeName);

    const downloadId = `${req.params.id}:${fileIndex}:${Date.now()}`;
    const nodeStream = file.createReadStream();
    const writeHandle = await fs.open(destPath, 'w');
    const writeStream = writeHandle.createWriteStream();

    void pipeline(nodeStream, writeStream)
      .then(() => {
        // completed
      })
      .catch(() => {
        // handled
      });

    return reply.code(202).send({ downloadId, destinationPath: destPath, fileName: safeName, size: file.length });
  });
}
