import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import WebTorrent from 'webtorrent';
import { buildApp } from '../app.js';
import { AdaptiveBufferEngine } from '../streaming/AdaptiveBufferEngine.js';

const execFileAsync = promisify(execFile);

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veloce-e2e-'));
  const mediaPath = path.join(tmpDir, 'synthetic_e2e.mp4');
  const appDir = path.join(tmpDir, 'app');
  const downloadsDir = path.join(tmpDir, 'downloads');
  await fs.mkdir(appDir, { recursive: true });
  await fs.mkdir(downloadsDir, { recursive: true });

  // Generate ~15 MB synthetic MP4
  await execFileAsync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=20',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=20',
    '-c:v',
    'libx264',
    '-b:v',
    '6000k',
    '-maxrate',
    '6500k',
    '-bufsize',
    '12000k',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    mediaPath,
  ]);

  const sourceBytes = await fs.readFile(mediaPath);
  const seeder = new WebTorrent({ dht: false, lsd: false, tracker: false });
  const seeded = await new Promise<{ magnetURI: string; infoHash: string }>((resolve) => {
    seeder.seed(mediaPath, { name: 'synthetic_e2e.mp4', announceList: [] }, (t) => {
      resolve({ magnetURI: t.magnetURI, infoHash: t.infoHash });
    });
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seederPort = (seeder as any).address()?.port;

  const ctx = await buildApp({
    port: 4215,
    dataDir: appDir,
    cacheDir: path.join(appDir, 'cache'),
    downloadsDir,
    dbPath: path.join(appDir, 'e2e.db'),
    metadataTimeoutMs: 15_000,
  });
  await ctx.app.listen({ host: '127.0.0.1', port: 4215 });

  try {
    // Scenario 1: Initial playback before full download
    const metaStart = performance.now();
    const addPromise = fetch('http://127.0.0.1:4215/api/v1/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: seeded.magnetURI }),
    });
    await new Promise((r) => setTimeout(r, 120));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wtClient = (ctx.engine as any).client;
    const activeTorrent = wtClient.torrents.find((t: { infoHash: string }) => t.infoHash === seeded.infoHash);
    assert.ok(activeTorrent, 'Torrent should be registered in WebTorrent');
    activeTorrent.addPeer(`127.0.0.1:${seederPort}`);

    const addRes = await addPromise;
    assert.equal(addRes.status, 201);
    const metadataMs = Math.round(performance.now() - metaStart);

    const ttfbStart = performance.now();
    const r1 = await fetch(`http://127.0.0.1:4215/api/v1/torrents/${seeded.infoHash}/stream/0`, {
      headers: { Range: 'bytes=0-65535' },
    });
    assert.equal(r1.status, 206);
    const b1 = Buffer.from(await r1.arrayBuffer());
    const ttfbMs = Math.round(performance.now() - ttfbStart);
    assert.equal(b1.equals(sourceBytes.subarray(0, 65536)), true, 'First 64KB must match source');

    // Scenario 2: Sequential 6 MB read
    const seqStart = performance.now();
    const rSeq = await fetch(`http://127.0.0.1:4215/api/v1/torrents/${seeded.infoHash}/stream/0`, {
      headers: { Range: `bytes=0-${6 * 1024 * 1024 - 1}` },
    });
    assert.equal(rSeq.status, 206);
    const seqBuf = Buffer.from(await rSeq.arrayBuffer());
    const seqMs = Math.round(performance.now() - seqStart);
    const seqMBps = Number(((seqBuf.byteLength / 1024 / 1024) / (seqMs / 1000)).toFixed(2));

    // Scenario 3: Forward seek (10 MB) & Backward seek (2 MB)
    const fwdStart = performance.now();
    const rFwd = await fetch(`http://127.0.0.1:4215/api/v1/torrents/${seeded.infoHash}/stream/0`, {
      headers: { Range: 'bytes=10485760-10551295' },
    });
    assert.equal(rFwd.status, 206);
    const bFwd = Buffer.from(await rFwd.arrayBuffer());
    const fwdSeekMs = Math.round(performance.now() - fwdStart);
    assert.equal(bFwd.equals(sourceBytes.subarray(10485760, 10551296)), true, 'Forward seek bytes must match');

    const bwdStart = performance.now();
    const rBwd = await fetch(`http://127.0.0.1:4215/api/v1/torrents/${seeded.infoHash}/stream/0`, {
      headers: { Range: 'bytes=2097152-2162687' },
    });
    assert.equal(rBwd.status, 206);
    const bBwd = Buffer.from(await rBwd.arrayBuffer());
    const bwdSeekMs = Math.round(performance.now() - bwdStart);
    assert.equal(bBwd.equals(sourceBytes.subarray(2097152, 2162688)), true, 'Backward seek bytes must match');

    // Scenario 4: Adaptive buffer state verification
    const bufEngine = new AdaptiveBufferEngine();
    bufEngine.setMediaBitrate('t1', 0, 100_000_000, 100); // 1 MB/s consumption
    const sStarve = bufEngine.update({
      torrentId: 't1',
      fileIndex: 0,
      fileLength: 100_000_000,
      currentByte: 0,
      availableAheadBytes: 500_000, // 0.5s
      instantDownloadSpeedBps: 200_000,
      fileCompleted: false,
    });
    assert.equal(sStarve.state, 'STARVING');
    assert.equal(sStarve.shouldThrottleBackground, true);

    const sHealthy = bufEngine.update({
      torrentId: 't1',
      fileIndex: 0,
      fileLength: 100_000_000,
      currentByte: 0,
      availableAheadBytes: 15_000_000, // 15s
      instantDownloadSpeedBps: 3_000_000,
      fileCompleted: false,
    });
    assert.equal(sHealthy.state, 'HEALTHY');
    assert.equal(sHealthy.shouldThrottleBackground, false);

    // Scenario 5: Persistent file save + SQLite downloads table verification
    const saveRes = await fetch(`http://127.0.0.1:4215/api/v1/torrents/${seeded.infoHash}/save/0`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(saveRes.status, 202);
    const saveBody = (await saveRes.json()) as { downloadId: string; destinationPath: string };

    // Wait up to 5s for local save job to complete
    let savedJobStatus = 'downloading';
    for (let i = 0; i < 25; i++) {
      const dlRes = await fetch('http://127.0.0.1:4215/api/v1/downloads');
      const dlBody = (await dlRes.json()) as { downloads: Array<{ id: string; status: string }> };
      const job = dlBody.downloads.find((j) => j.id === saveBody.downloadId);
      if (job?.status === 'completed') {
        savedJobStatus = 'completed';
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(savedJobStatus, 'completed', 'Saved download job must reach completed in SQLite');
    const savedBytes = await fs.readFile(saveBody.destinationPath);
    assert.equal(savedBytes.equals(sourceBytes), true, 'Saved file must match source byte-for-byte');

    // Scenario 6: Cache governance protection check
    const cacheUsage = await ctx.cacheManager.getUsage();
    assert.equal(cacheUsage.protectedCount >= 1, true, 'Active torrent cache must be protected');

    // Collect final metrics
    const metricsRes = await fetch('http://127.0.0.1:4215/api/v1/metrics');
    const metrics = await metricsRes.json();

    console.log(
      JSON.stringify(
        {
          e2eStatus: 'ALL_SCENARIOS_PASSED',
          fileSizeBytes: sourceBytes.length,
          metadataMs,
          ttfbMs,
          seq6MBMs: seqMs,
          seqThroughputMBps: seqMBps,
          fwdSeek10MBMs: fwdSeekMs,
          bwdSeek2MBMs: bwdSeekMs,
          metrics,
        },
        null,
        2
      )
    );
  } finally {
    await ctx.close();
    await new Promise<void>((r) => seeder.destroy(() => r()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
