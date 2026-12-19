import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { validateMagnetOrHash, safeResolveWithin } from '../utils/security.js';
import { parseRangeHeader } from '../streaming/StreamingEngine.js';
import { buildApp, type AppContext } from '../app.js';
import type { ITorrentEngine, ITorrentFileHandle, TorrentSessionInfo } from '../types/torrent.js';

describe('Security & Validation', () => {
  it('validates valid hex and base32 magnet URIs and infohashes', () => {
    const hex = 'a'.repeat(40);
    assert.equal(validateMagnetOrHash(hex).valid, true);
    assert.equal(validateMagnetOrHash(`magnet:?xt=urn:btih:${hex}&dn=Test`).valid, true);
    assert.equal(validateMagnetOrHash('A'.repeat(32)).valid, true);
  });

  it('rejects malformed or empty magnet inputs', () => {
    assert.equal(validateMagnetOrHash('').valid, false);
    assert.equal(validateMagnetOrHash('http://example.com/file.mp4').valid, false);
    assert.equal(validateMagnetOrHash('magnet:?xt=urn:btih:short').valid, false);
  });

  it('blocks path traversal attempts', () => {
    const base = '/tmp/veloce-base';
    assert.equal(safeResolveWithin(base, 'movie.mp4'), path.resolve(base, 'movie.mp4'));
    assert.throws(() => safeResolveWithin(base, '../../etc/passwd'), /Path traversal/);
  });
});

describe('HTTP Range Parser', () => {
  it('parses standard byte ranges', () => {
    assert.deepEqual(parseRangeHeader('bytes=0-99', 1000), { valid: true, start: 0, end: 99, chunkSize: 100 });
    assert.deepEqual(parseRangeHeader('bytes=500-', 1000), { valid: true, start: 500, end: 999, chunkSize: 500 });
    assert.deepEqual(parseRangeHeader('bytes=-200', 1000), { valid: true, start: 800, end: 999, chunkSize: 200 });
  });

  it('rejects out-of-bounds or malformed ranges', () => {
    assert.equal(parseRangeHeader('bytes=1000-1200', 1000).valid, false);
    assert.equal(parseRangeHeader('bytes=500-100', 1000).valid, false);
    assert.equal(parseRangeHeader('items=0-10', 1000).valid, false);
  });
});

describe('Fastify API & Streaming Integration', () => {
  let ctx: AppContext;
  let tmpDir: string;
  const prioritizedCalls: Array<{ startByte: number; endByte: number; critical: boolean }> = [];
  const samplePayload = Buffer.alloc(65536, 0x41);
  samplePayload.write('SEEK_MARKER_OK', 10240, 'utf8');

  const fakeHash = '0123456789abcdef0123456789abcdef01234567';
  const fakeSession: TorrentSessionInfo = {
    id: fakeHash,
    name: 'Test Open Movie',
    magnetURI: `magnet:?xt=urn:btih:${fakeHash}`,
    status: 'downloading',
    totalSize: samplePayload.length,
    downloaded: 16384,
    uploaded: 0,
    progress: 0.25,
    downloadSpeed: 102400,
    uploadSpeed: 0,
    numPeers: 4,
    pieceLength: 4096,
    numPieces: 16,
    trackers: ['udp://tracker.example.org:6969'],
    files: [
      {
        index: 0,
        name: 'movie.mp4',
        path: 'movie.mp4',
        length: samplePayload.length,
        offset: 0,
        mimeType: 'video/mp4',
        mediaType: 'video',
        downloaded: 16384,
        progress: 0.25,
        isSelected: true,
      },
    ],
    savePath: '/tmp',
    addedAt: Date.now(),
  };

  const mockEngine: ITorrentEngine = {
    async addMagnet() {
      return fakeSession;
    },
    async addTorrentFile() {
      return fakeSession;
    },
    getTorrent(id) {
      return id === fakeHash ? fakeSession : null;
    },
    listTorrents() {
      return [fakeSession];
    },
    getFileHandle(id, fileIndex): ITorrentFileHandle | null {
      if (id !== fakeHash || fileIndex !== 0) return null;
      return {
        index: 0,
        name: 'movie.mp4',
        path: 'movie.mp4',
        length: samplePayload.length,
        offset: 0,
        downloaded: 16384,
        progress: 0.25,
        select() {},
        deselect() {},
        createReadStream(opts) {
          const start = opts?.start ?? 0;
          const end = opts?.end ?? samplePayload.length - 1;
          return Readable.from(samplePayload.subarray(start, end + 1));
        },
      };
    },
    selectFile() {},
    prioritizeRange(_id, _idx, startByte, endByte, critical = false) {
      prioritizedCalls.push({ startByte, endByte, critical });
    },
    deselectRange() {},
    getContiguousAvailableBytes() {
      return 16384;
    },
    setStreamPriority() {},
    getPeers() {
      return [];
    },
    getPieceBitfield() {
      return { totalPieces: 16, pieceLength: 4096, completedPieces: [0, 1, 2, 3] };
    },
    async pauseTorrent() {},
    async resumeTorrent() {},
    async removeTorrent() {},
    async destroy() {},
  };

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veloce-test-'));
    ctx = await buildApp({
      dataDir: tmpDir,
      cacheDir: path.join(tmpDir, 'cache'),
      downloadsDir: path.join(tmpDir, 'downloads'),
      dbPath: path.join(tmpDir, 'test.db'),
      engine: mockEngine,
    });
  });

  after(async () => {
    await ctx.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('responds to HEAD and partial Range GET requests before full completion', async () => {
    const headRes = await ctx.app.inject({
      method: 'HEAD',
      url: `/api/v1/torrents/${fakeHash}/stream/0`,
    });
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers['accept-ranges'], 'bytes');
    assert.equal(headRes.headers['content-length'], String(samplePayload.length));
    assert.equal(headRes.headers['content-type'], 'video/mp4');

    const rangeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/torrents/${fakeHash}/stream/0`,
      headers: { range: 'bytes=0-1023' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-1023/${samplePayload.length}`);
    expectLen(rangeRes.rawPayload.length, 1024);
  });

  it('triggers critical piece prioritization on mid-stream seek', async () => {
    prioritizedCalls.length = 0;
    const seekRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/torrents/${fakeHash}/stream/0`,
      headers: { range: 'bytes=10240-10253' },
    });
    assert.equal(seekRes.statusCode, 206);
    assert.equal(seekRes.rawPayload.toString('utf8'), 'SEEK_MARKER_OK');
    assert.equal(
      prioritizedCalls.some((c) => c.critical && c.startByte === 10240),
      true
    );
  });

  it('returns 416 for out-of-bounds range requests', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/torrents/${fakeHash}/stream/0`,
      headers: { range: 'bytes=999999-1000000' },
    });
    assert.equal(res.statusCode, 416);
  });

  it('persists watch history and favorites in SQLite', async () => {
    const progRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/history/progress',
      payload: {
        torrentId: fakeHash,
        fileIndex: 0,
        fileName: 'movie.mp4',
        torrentName: 'Test Open Movie',
        positionSeconds: 120,
        durationSeconds: 600,
      },
    });
    assert.equal(progRes.statusCode, 200);

    const histRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/history' });
    const histBody = histRes.json() as { history: Array<{ position_seconds: number }> };
    assert.equal(histBody.history.length, 1);
    assert.equal(histBody.history[0].position_seconds, 120);
  });

  it('rejects cross-origin mutating requests and updates runtime settings', async () => {
    const csrfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/history/progress',
      headers: { origin: 'https://evil.example.com' },
      payload: {},
    });
    assert.equal(csrfRes.statusCode, 403);

    const dnsRebindRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/torrents',
      headers: { host: 'evil.example.com:4000' },
    });
    assert.equal(dnsRebindRes.statusCode, 403);

    const dupSave1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/torrents/${fakeHash}/save/0`,
      payload: {},
    });
    const dupSave2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/torrents/${fakeHash}/save/0`,
      payload: {},
    });
    assert.equal(dupSave1.statusCode, 202);
    assert.equal(dupSave2.statusCode, 202);
    assert.equal((dupSave1.json() as { downloadId: string }).downloadId, (dupSave2.json() as { downloadId: string }).downloadId);

    const badDestRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/torrents/${fakeHash}/save/0`,
      payload: { destinationDir: '/etc' },
    });
    assert.equal(badDestRes.statusCode, 400);

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { maxActiveTorrents: 8, lookAheadBytes: 32 * 1024 * 1024 },
    });
    assert.equal(patchRes.statusCode, 200);
    const getRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/settings' });
    const body = getRes.json() as { settings: { maxActiveTorrents: number; lookAheadBytes: number } };
    assert.equal(body.settings.maxActiveTorrents, 8);
    assert.equal(body.settings.lookAheadBytes, 32 * 1024 * 1024);
  });
});

function expectLen(actual: number, expected: number) {
  assert.equal(actual, expected);
}
