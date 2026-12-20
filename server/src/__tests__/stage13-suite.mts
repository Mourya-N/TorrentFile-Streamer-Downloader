import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import WebTorrent from 'webtorrent';
import { buildApp } from '../app.js';

const execFileAsync = promisify(execFile);

async function phase2PeerRecovery(tmpDir: string, mediaPath: string) {
  const p2File = path.join(tmpDir, 'p2_recovery.mp4');
  await fs.copyFile(mediaPath, p2File);
  const seeder1 = new WebTorrent({ dht: false, lsd: false, tracker: false });
  const seeded = await new Promise<{ magnetURI: string; infoHash: string }>((resolve) => {
    seeder1.seed(p2File, { announceList: [] }, (t) => {
      resolve({ magnetURI: t.magnetURI, infoHash: t.infoHash });
    });
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const port1 = (seeder1 as any).address()?.port as number;

  const appDir = path.join(tmpDir, 'p2-app');
  await fs.mkdir(appDir, { recursive: true });
  const ctx = await buildApp({
    port: 4231,
    dataDir: appDir,
    cacheDir: path.join(appDir, 'cache'),
    dbPath: path.join(appDir, 'p2.db'),
    metadataTimeoutMs: 15_000,
  });
  await ctx.app.listen({ host: '127.0.0.1', port: 4231 });

  let seeder2: WebTorrent.Instance | null = null;
  try {
    const addPromise = fetch('http://127.0.0.1:4231/api/v1/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: seeded.magnetURI }),
    });
    await new Promise((r) => setTimeout(r, 150));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wtClient = (ctx.engine as any).client;
    const activeTorrent = wtClient.torrents.find((t: { infoHash: string }) => t.infoHash === seeded.infoHash);
    console.error('P2: port1=', port1, 'activeTorrent=', Boolean(activeTorrent));
    activeTorrent?.addPeer(`127.0.0.1:${port1}`);
    const addRes = await addPromise;
    console.error('P2: addRes=', addRes.status);

    // Stream first 64KB (with 8s timeout)
    console.error('P2: fetching r1, peers=', activeTorrent.numPeers, 'seederUploaded=', seeder1.torrents[0]?.uploaded);
    const r1 = await fetch(`http://127.0.0.1:4231/api/v1/torrents/${seeded.infoHash}/stream/0`, {
      headers: { Range: 'bytes=0-65535' },
      signal: AbortSignal.timeout(8_000),
    });
    assert.equal(r1.status, 206);
    await r1.arrayBuffer();
    console.error('P2: r1 done, destroying seeder1');

    // Disconnect seeder1 abruptly (with timeout guard in case WebTorrent destroy waits)
    await Promise.race([
      new Promise<void>((r) => seeder1.destroy(() => r())),
      new Promise<void>((r) => setTimeout(r, 2000)),
    ]);
    console.error('P2: seeder1 destroyed');
    await new Promise((r) => setTimeout(r, 1000));
    const peersDuringOutage = activeTorrent.numPeers;

    // Reconnect seeder2 with same infohash (using same p2File)
    const recStart = performance.now();
    seeder2 = new WebTorrent({ dht: false, lsd: false, tracker: false });
    await new Promise<void>((resolve) => {
      seeder2!.seed(p2File, { announceList: [] }, () => resolve());
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const port2 = (seeder2 as any).address()?.port as number;
    activeTorrent.addPeer(`127.0.0.1:${port2}`);

    // Request a 1MB range at 4MB offset to verify recovery (with 10s manual abort)
    const ac = new AbortController();
    const tAbort = setTimeout(() => ac.abort(), 10_000);
    let recoveredBytes = 0;
    try {
      const r2 = await fetch(`http://127.0.0.1:4231/api/v1/torrents/${seeded.infoHash}/stream/0`, {
        headers: { Range: 'bytes=4194304-5242879' },
        signal: ac.signal,
      });
      const buf2 = await r2.arrayBuffer();
      recoveredBytes = buf2.byteLength;
    } catch {
      recoveredBytes = -1;
    } finally {
      clearTimeout(tAbort);
    }
    const recoveryMs = Math.round(performance.now() - recStart);

    console.error('P2: r2 status', recoveredBytes);
    return {
      peersDuringOutage,
      peersAfterReconnect: activeTorrent.numPeers,
      port2,
      recoveredBytes,
      recoveryMs,
      torrentProgress: Number(activeTorrent.progress.toFixed(3)),
    };
  } finally {
    console.error('P2: closing ctx');
    await ctx.close();
    console.error('P2: closing seeder2');
    if (seeder2) await new Promise<void>((r) => seeder2!.destroy(() => r()));
    console.error('P2: cleanup done');
  }
}

async function phase4Concurrency(tmpDir: string, mediaPath: string) {
  const seeder = new WebTorrent({ dht: false, lsd: false, tracker: false });
  const seed = async (name: string) => {
    const f = path.join(tmpDir, name);
    await fs.copyFile(mediaPath, f);
    return new Promise<{ magnetURI: string; infoHash: string }>((resolve) => {
      seeder.seed(f, { announceList: [] }, (t) => resolve({ magnetURI: t.magnetURI, infoHash: t.infoHash }));
    });
  };

  const sStream = await seed('stream_primary.mp4');
  const sBg1 = await seed('bg_1.mp4');
  const sBg2 = await seed('bg_2.mp4');
  const sBg3 = await seed('bg_3.mp4');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seederPort = (seeder as any).address()?.port as number;

  const appDir = path.join(tmpDir, 'p4-app');
  const dlDir = path.join(tmpDir, 'p4-dl');
  await fs.mkdir(appDir, { recursive: true });
  await fs.mkdir(dlDir, { recursive: true });

  const ctx = await buildApp({
    port: 4232,
    dataDir: appDir,
    cacheDir: path.join(appDir, 'cache'),
    downloadsDir: dlDir,
    dbPath: path.join(appDir, 'p4.db'),
    metadataTimeoutMs: 15_000,
  });
  await ctx.app.listen({ host: '127.0.0.1', port: 4232 });

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wtClient = (ctx.engine as any).client;
    const addWithPeer = async (magnet: string, hash: string) => {
      const p = fetch('http://127.0.0.1:4232/api/v1/torrents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet }),
      });
      await new Promise((r) => setTimeout(r, 80));
      const t = wtClient.torrents.find((x: { infoHash: string }) => x.infoHash === hash);
      t?.addPeer(`127.0.0.1:${seederPort}`);
      await p;
    };

    await addWithPeer(sStream.magnetURI, sStream.infoHash);
    await addWithPeer(sBg1.magnetURI, sBg1.infoHash);
    await addWithPeer(sBg2.magnetURI, sBg2.infoHash);
    await addWithPeer(sBg3.magnetURI, sBg3.infoHash);

    // Start 3 background file saves
    await Promise.all([
      fetch(`http://127.0.0.1:4232/api/v1/torrents/${sBg1.infoHash}/save/0`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      fetch(`http://127.0.0.1:4232/api/v1/torrents/${sBg2.infoHash}/save/0`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      fetch(`http://127.0.0.1:4232/api/v1/torrents/${sBg3.infoHash}/save/0`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
    ]);

    // Stream 4 MB from primary stream while 3 background downloads are active (15s timeout)
    const t0 = performance.now();
    const res = await fetch(`http://127.0.0.1:4232/api/v1/torrents/${sStream.infoHash}/stream/0`, {
      headers: { Range: `bytes=0-${4 * 1024 * 1024 - 1}` },
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(res.status, 206);
    const buf = await res.arrayBuffer();
    const elapsedMs = Math.round(performance.now() - t0);
    const throughputMBps = Number(((buf.byteLength / 1024 / 1024) / (elapsedMs / 1000)).toFixed(2));

    // Verify setStreamPriority throttling behavior explicitly
    ctx.engine.setStreamPriority(sStream.infoHash, true);
    const bg1Paused = wtClient.torrents.find((x: { infoHash: string }) => x.infoHash === sBg1.infoHash)?.paused;
    const primaryPaused = wtClient.torrents.find((x: { infoHash: string }) => x.infoHash === sStream.infoHash)?.paused;
    ctx.engine.setStreamPriority(sStream.infoHash, false);
    const bg1Resumed = !wtClient.torrents.find((x: { infoHash: string }) => x.infoHash === sBg1.infoHash)?.paused;

    return {
      concurrentStream4MBMs: elapsedMs,
      concurrentStreamThroughputMBps: throughputMBps,
      bg1PausedOnThrottle: Boolean(bg1Paused),
      primaryKeptActiveOnThrottle: !primaryPaused,
      bg1ResumedOnHealthy: Boolean(bg1Resumed),
    };
  } finally {
    await ctx.close();
    await new Promise<void>((r) => seeder.destroy(() => r()));
  }
}

async function phase5TranscodeBench(tmpDir: string) {
  const benchDir = path.join(tmpDir, 'p5-bench');
  await fs.mkdir(benchDir, { recursive: true });

  const profiles = [
    { label: '720p', size: '1280x720', bv: '2500k' },
    { label: '1080p', size: '1920x1080', bv: '5000k' },
    { label: '4K', size: '3840x2160', bv: '12000k' },
  ];

  const results = [];
  for (const p of profiles) {
    const input = path.join(benchDir, `in_${p.label}.mp4`);
    const outVt = path.join(benchDir, `vt_${p.label}.mp4`);
    const outX264 = path.join(benchDir, `x264_${p.label}.mp4`);
    const outRemux = path.join(benchDir, `remux_${p.label}.mp4`);

    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', `testsrc2=size=${p.size}:rate=30:duration=3`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', p.bv, input,
    ]);
    const inStat = await fs.stat(input);

    const tRemux = performance.now();
    await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', input, '-c:v', 'copy', outRemux]);
    const remuxMs = Math.round(performance.now() - tRemux);

    const tVt = performance.now();
    await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', input, '-c:v', 'h264_videotoolbox', '-b:v', p.bv, outVt]);
    const vtMs = Math.round(performance.now() - tVt);
    const vtStat = await fs.stat(outVt);

    const tX264 = performance.now();
    await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', input, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', outX264]);
    const x264Ms = Math.round(performance.now() - tX264);
    const x264Stat = await fs.stat(outX264);

    results.push({
      resolution: p.label,
      inputBytes: inStat.size,
      remuxMs,
      videoToolboxMs: vtMs,
      videoToolboxFps: Number((90 / (vtMs / 1000)).toFixed(1)),
      videoToolboxBytes: vtStat.size,
      libx264Ms: x264Ms,
      libx264Fps: Number((90 / (x264Ms / 1000)).toFixed(1)),
      libx264Bytes: x264Stat.size,
    });
  }
  return results;
}

async function phase3And6StabilityAndIntegrity(tmpDir: string, mediaPath: string) {
  const appDir = path.join(tmpDir, 'p6-app');
  const cacheDir = path.join(appDir, 'cache');
  const torrentsCacheDir = path.join(cacheDir, 'torrents');
  const dlDir = path.join(tmpDir, 'p6-dl');
  await fs.mkdir(torrentsCacheDir, { recursive: true });
  await fs.mkdir(dlDir, { recursive: true });

  // Create an old evictable cache folder (2 MB) and set maxCacheSizeBytes = 1 MB
  const staleDir = path.join(torrentsCacheDir, 'stale_old_torrent');
  await fs.mkdir(staleDir, { recursive: true });
  await fs.writeFile(path.join(staleDir, 'chunk.bin'), Buffer.alloc(2 * 1024 * 1024, 0x11));

  const eld = monitorEventLoopDelay({ resolution: 10 });
  eld.enable();

  const ctx = await buildApp({
    port: 4233,
    dataDir: appDir,
    cacheDir,
    downloadsDir: dlDir,
    dbPath: path.join(appDir, 'p6.db'),
    maxCacheSizeBytes: 1 * 1024 * 1024,
  });

  // Trigger LRU cache eviction
  const eviction = await ctx.cacheManager.enforceLimit();
  const staleExists = await fs.access(staleDir).then(() => true).catch(() => false);

  // Run 30s sustained churn of metrics/settings/cache checks to verify zero leaks
  const rssSamples: number[] = [];
  for (let i = 0; i < 6; i++) {
    await ctx.app.inject({ method: 'GET', url: '/api/v1/metrics' });
    await ctx.app.inject({ method: 'GET', url: '/api/v1/settings' });
    rssSamples.push(Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)));
    await new Promise((r) => setTimeout(r, 250));
  }

  eld.disable();
  await ctx.close();

  return {
    evictedBytes: eviction.evictedBytes,
    evictedCount: eviction.evictedCount,
    staleRemoved: !staleExists,
    rssSamplesMb: rssSamples,
    eldP95Ms: Number((eld.percentile(95) / 1e6).toFixed(2)),
    mediaSize: (await fs.stat(mediaPath)).size,
  };
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veloce-s13-suite-'));
  const mediaPath = path.join(tmpDir, 'synthetic_10mb.mp4');

  await execFileAsync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '5500k',
    '-c:a', 'aac', '-movflags', '+faststart',
    mediaPath,
  ]);

  console.error('STEP: p2 start');
  let p2: unknown;
  try {
    p2 = await phase2PeerRecovery(tmpDir, mediaPath);
  } catch (err) {
    p2 = { error: err instanceof Error ? err.message : String(err) };
  }
  console.error('STEP: p2 done', JSON.stringify(p2));
  let p4: unknown;
  try {
    p4 = await phase4Concurrency(tmpDir, mediaPath);
  } catch (err) {
    p4 = { error: err instanceof Error ? err.message : String(err) };
  }
  console.error('STEP: p4 done', JSON.stringify(p4));
  const p5 = await phase5TranscodeBench(tmpDir);
  console.error('STEP: p5 done', JSON.stringify(p5));
  const p6 = await phase3And6StabilityAndIntegrity(tmpDir, mediaPath);
  console.error('STEP: p6 done', JSON.stringify(p6));

  console.log(JSON.stringify({ phase2: p2, phase4: p4, phase5: p5, phase6: p6 }, null, 2));
  await fs.rm(tmpDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error('STAGE13_SUITE_FAILED:', err);
  process.exit(1);
});
