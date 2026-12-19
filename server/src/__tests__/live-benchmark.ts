import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { buildApp } from '../app.js';

const SINTEL_MAGNET =
  'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.coppersmith.tk%3A6969&tr=udp%3A%2F%2Ftracker.empire-js.us%3A1337&tr=udp%3A%2F%2Ftracker.leechers-paradise.org%3A6969&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=wss%3A%2F%2Ftracker.btorrent.xyz&tr=wss%3A%2F%2Ftracker.fastcast.nz&tr=wss%3A%2F%2Ftracker.openwebtorrent.com';

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veloce-live-bench-'));
  const t0 = performance.now();
  const ctx = await buildApp({
    port: 4199,
    dataDir: tmpDir,
    cacheDir: path.join(tmpDir, 'cache'),
    dbPath: path.join(tmpDir, 'bench.db'),
    metadataTimeoutMs: 30_000,
  });

  await ctx.app.listen({ host: '127.0.0.1', port: 4199 });
  const startupMs = Math.round(performance.now() - t0);

  try {
    console.log(JSON.stringify({ phase: 'startup', startupMs }));

    const metaStart = performance.now();
    const ingestRes = await fetch('http://127.0.0.1:4199/api/v1/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: SINTEL_MAGNET }),
    });
    const ingestData = (await ingestRes.json()) as {
      id: string;
      name: string;
      files: Array<{ index: number; name: string; length: number; mediaType: string }>;
      numPeers: number;
      progress: number;
    };
    const metadataMs = Math.round(performance.now() - metaStart);

    if (!ingestRes.ok) {
      throw new Error(`Ingest failed (${ingestRes.status}): ${JSON.stringify(ingestData)}`);
    }

    const videoFile = ingestData.files.find((f) => f.mediaType === 'video') || ingestData.files[0];
    console.log(
      JSON.stringify({
        phase: 'metadata',
        metadataMs,
        name: ingestData.name,
        file: videoFile.name,
        fileSize: videoFile.length,
        numPeers: ingestData.numPeers,
      })
    );

    // 1. Stream first 64KB before full download
    const ttfbStart = performance.now();
    const firstChunkRes = await fetch(
      `http://127.0.0.1:4199/api/v1/torrents/${ingestData.id}/stream/${videoFile.index}`,
      { headers: { Range: 'bytes=0-65535' } }
    );
    const firstBuf = Buffer.from(await firstChunkRes.arrayBuffer());
    const ttfbMs = Math.round(performance.now() - ttfbStart);

    // Check torrent progress at moment of first playback
    const midStatusRes = await fetch(`http://127.0.0.1:4199/api/v1/torrents/${ingestData.id}`);
    const midStatus = (await midStatusRes.json()) as { progress: number; numPeers: number; downloadSpeed: number };

    console.log(
      JSON.stringify({
        phase: 'first_chunk',
        status: firstChunkRes.status,
        bytesReceived: firstBuf.length,
        ttfbMs,
        torrentProgressPct: Number((midStatus.progress * 100).toFixed(3)),
        peers: midStatus.numPeers,
        downloadSpeedBps: midStatus.downloadSpeed,
      })
    );

    // 2. Mid-stream seek to 10 MB offset
    const seekStart = performance.now();
    const seekRes = await fetch(
      `http://127.0.0.1:4199/api/v1/torrents/${ingestData.id}/stream/${videoFile.index}`,
      { headers: { Range: 'bytes=10485760-10551295' } }
    );
    const seekBuf = Buffer.from(await seekRes.arrayBuffer());
    const seekMs = Math.round(performance.now() - seekStart);

    console.log(
      JSON.stringify({
        phase: 'seek_10mb',
        status: seekRes.status,
        bytesReceived: seekBuf.length,
        seekMs,
      })
    );

    // 3. FFprobe over HTTP Range
    const probeStart = performance.now();
    const probeRes = await fetch(
      `http://127.0.0.1:4199/api/v1/torrents/${ingestData.id}/probe/${videoFile.index}`
    );
    const probeData = await probeRes.json();
    const probeMs = Math.round(performance.now() - probeStart);
    console.log(JSON.stringify({ phase: 'ffprobe', probeMs, probeData }));

    const metricsRes = await fetch('http://127.0.0.1:4199/api/v1/metrics');
    const metrics = await metricsRes.json();
    console.log(JSON.stringify({ phase: 'metrics', metrics }));
  } finally {
    await ctx.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('LIVE_BENCHMARK_ERROR:', err);
  process.exit(1);
});
