import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import WebTorrent from 'webtorrent';
import { buildApp } from '../app.js';

const execFileAsync = promisify(execFile);
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

interface BrowserPlaybackMetrics {
  label: string;
  firstFrameMs: number | null;
  readyState: number;
  bufferedSeconds: number;
  startTime: number;
  endTime: number;
  decodedFrames: number;
  stallCount: number;
  totalStallMs: number;
  fwdSeekMs: number | null;
  bwdSeekMs: number | null;
  videoError: string | null;
  consoleErrors: string[];
  networkFailures: string[];
}

async function generateMedia(tmpDir: string) {
  const mp4H264 = path.join(tmpDir, 'test_h264.mp4');
  const mp4Hevc = path.join(tmpDir, 'test_hevc.mp4');
  const mkvAc3 = path.join(tmpDir, 'test_mkv.mkv');
  const aviLegacy = path.join(tmpDir, 'test_legacy.avi');

  await Promise.all([
    execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2500k',
      '-c:a', 'aac', '-movflags', '+faststart',
      mp4H264,
    ]),
    execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=8',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-b:v', '1800k',
      '-c:a', 'aac', '-movflags', '+faststart',
      mp4Hevc,
    ]),
    execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=600:duration=8',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2000k',
      '-c:a', 'ac3', '-b:a', '192k',
      mkvAc3,
    ]),
    execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=24:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8',
      '-c:v', 'mpeg4', '-q:v', '5',
      '-c:a', 'libmp3lame', '-b:a', '128k',
      aviLegacy,
    ]),
  ]);

  return { mp4H264, mp4Hevc, mkvAc3, aviLegacy };
}

async function testBrowserPlaybackForFile(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  port: number,
  seederPort: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  wtClient: any,
  magnetURI: string,
  infoHash: string,
  label: string,
  doSeeks: boolean
): Promise<BrowserPlaybackMetrics> {
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors: string[] = [];
  const networkFailures: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('requestfailed', (req) => {
    // Ignore intentional aborted range requests during seeks
    const errText = req.failure()?.errorText || 'failed';
    if (!errText.includes('ERR_ABORTED')) {
      networkFailures.push(`${req.method()} ${req.url()} -> ${errText}`);
    }
  });

  // Connect peer right after torrent is registered
  const addResPromise = fetch(`http://127.0.0.1:${port}/api/v1/torrents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ magnet: magnetURI }),
  });
  await new Promise((r) => setTimeout(r, 100));
  const activeTorrent = wtClient.torrents.find((t: { infoHash: string }) => t.infoHash === infoHash);
  activeTorrent?.addPeer(`127.0.0.1:${seederPort}`);
  const addRes = await addResPromise;
  assert.equal(addRes.status, 201, `Ingest failed for ${label}`);

  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle' });

  // Click Open Stream for this torrent
  await page.getByRole('button', { name: 'Open Stream' }).first().click();
  await page.waitForSelector('video', { timeout: 15_000 });

  // Attach listeners to the <video> element (stringified to avoid esbuild __name helper in browser)
  await page.evaluate(`(() => {
    const video = document.querySelector('video');
    const m = {
      firstFrameAt: null,
      navStart: performance.now(),
      decodedFrames: 0,
      stallCount: 0,
      totalStallMs: 0,
      waitingSince: null,
    };
    window.__veloceMetrics = m;
    const onFrame = () => {
      if (m.firstFrameAt === null) m.firstFrameAt = performance.now() - m.navStart;
      m.decodedFrames += 1;
      if (typeof video.requestVideoFrameCallback === 'function') {
        video.requestVideoFrameCallback(onFrame);
      }
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(onFrame);
    }
    video.addEventListener('waiting', () => {
      if (m.waitingSince === null) {
        m.stallCount += 1;
        m.waitingSince = performance.now();
      }
    });
    video.addEventListener('playing', () => {
      if (m.waitingSince !== null) {
        m.totalStallMs += performance.now() - m.waitingSince;
        m.waitingSince = null;
      }
    });
    video.muted = true;
    video.play().catch(() => {});
  })()`);

  // Wait for playback to advance
  await page.waitForFunction(
    () => {
      const v = document.querySelector('video');
      return v && v.readyState >= 2 && v.currentTime > 0.5;
    },
    undefined,
    { timeout: 25_000 }
  ).catch(() => {});

  const startSnapshot = await page.evaluate(() => {
    const v = document.querySelector('video')!;
    return { currentTime: v.currentTime, readyState: v.readyState };
  });

  await new Promise((r) => setTimeout(r, 1500));

  let fwdSeekMs: number | null = null;
  let bwdSeekMs: number | null = null;

  if (doSeeks) {
    const fStart = performance.now();
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = 6.0;
    });
    await page.waitForFunction(
      () => {
        const v = document.querySelector('video');
        return v && v.currentTime >= 5.5 && v.readyState >= 2;
      },
      undefined,
      { timeout: 15_000 }
    ).catch(() => {});
    fwdSeekMs = Math.round(performance.now() - fStart);

    const bStart = performance.now();
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = 1.5;
    });
    await page.waitForFunction(
      () => {
        const v = document.querySelector('video');
        return v && v.currentTime >= 1.0 && v.currentTime < 4.0 && v.readyState >= 2;
      },
      undefined,
      { timeout: 15_000 }
    ).catch(() => {});
    bwdSeekMs = Math.round(performance.now() - bStart);
  }

  const endSnapshot = await page.evaluate(() => {
    const v = document.querySelector('video')!;
    const m = (window as unknown as Record<string, {
      firstFrameAt: number | null;
      decodedFrames: number;
      stallCount: number;
      totalStallMs: number;
    }>).__veloceMetrics;
    const bufferedSeconds =
      v.buffered.length > 0 ? Number((v.buffered.end(v.buffered.length - 1) - v.currentTime).toFixed(2)) : 0;
    return {
      readyState: v.readyState,
      currentTime: Number(v.currentTime.toFixed(2)),
      bufferedSeconds,
      videoError: v.error ? `${v.error.code}:${v.error.message}` : null,
      firstFrameMs: m.firstFrameAt !== null ? Math.round(m.firstFrameAt) : null,
      decodedFrames: m.decodedFrames,
      stallCount: m.stallCount,
      totalStallMs: Math.round(m.totalStallMs),
    };
  });

  await context.close();
  // Remove torrent so next test has a clean Home list
  await fetch(`http://127.0.0.1:${port}/api/v1/torrents/${infoHash}?deleteData=true`, { method: 'DELETE' });

  return {
    label,
    firstFrameMs: endSnapshot.firstFrameMs,
    readyState: endSnapshot.readyState,
    bufferedSeconds: endSnapshot.bufferedSeconds,
    startTime: Number(startSnapshot.currentTime.toFixed(2)),
    endTime: endSnapshot.currentTime,
    decodedFrames: endSnapshot.decodedFrames,
    stallCount: endSnapshot.stallCount,
    totalStallMs: endSnapshot.totalStallMs,
    fwdSeekMs,
    bwdSeekMs,
    videoError: endSnapshot.videoError,
    consoleErrors,
    networkFailures,
  };
}

async function testPeerFailureAndRecovery(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  port: number,
  mediaPath: string
) {
  const recoveryFile = path.join(path.dirname(mediaPath), 'recovery_test.mp4');
  await fs.copyFile(mediaPath, recoveryFile);

  let seeder1: WebTorrent.Instance | null = new WebTorrent({
    dht: false,
    lsd: false,
    tracker: false,
    uploadLimit: 800_000,
  } as Record<string, unknown>);

  const seeded = await new Promise<{ magnetURI: string; infoHash: string }>((resolve) => {
    seeder1!.seed(recoveryFile, { announceList: [] }, (t) => {
      resolve({ magnetURI: t.magnetURI, infoHash: t.infoHash });
    });
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const port1 = (seeder1 as any).address()?.port as number;

  const ctx = await buildApp({
    port: port + 1,
    dataDir: path.join(path.dirname(mediaPath), 'rec-app'),
    cacheDir: path.join(path.dirname(mediaPath), 'rec-app', 'cache'),
    dbPath: path.join(path.dirname(mediaPath), 'rec-app', 'rec.db'),
    metadataTimeoutMs: 15_000,
  });
  await ctx.app.listen({ host: '127.0.0.1', port: port + 1 });

  const page = await browser.newPage();
  let seeder2: WebTorrent.Instance | null = null;

  try {
    const addPromise = fetch(`http://127.0.0.1:${port + 1}/api/v1/torrents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: seeded.magnetURI }),
    });
    await new Promise((r) => setTimeout(r, 100));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wtClient = (ctx.engine as any).client;
    const activeTorrent = wtClient.torrents.find((t: { infoHash: string }) => t.infoHash === seeded.infoHash);
    activeTorrent.addPeer(`127.0.0.1:${port1}`);
    await addPromise;

    await page.goto(`http://127.0.0.1:${port + 1}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Open Stream' }).first().click();
    await page.waitForSelector('video', { timeout: 15_000 });
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.muted = true;
      v.play().catch(() => {});
    });

    await page.waitForFunction(
      () => {
        const v = document.querySelector('video');
        return v && v.currentTime > 0.5;
      },
      undefined,
      { timeout: 35_000 }
    );

    const progressBeforeDrop = activeTorrent.progress;

    // Disconnect seeder1 abruptly
    await Promise.race([
      new Promise<void>((r) => seeder1!.destroy(() => r())),
      new Promise<void>((r) => setTimeout(r, 2000)),
    ]);
    seeder1 = null;
    await new Promise((r) => setTimeout(r, 1000));
    const peersDuringOutage = activeTorrent.numPeers;

    // Start seeder2 with the exact same file & infohash and reconnect
    const recStart = performance.now();
    seeder2 = new WebTorrent({ dht: false, lsd: false, tracker: false });
    await new Promise<void>((resolve) => {
      seeder2!.seed(recoveryFile, { announceList: [] }, () => resolve());
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const port2 = (seeder2 as any).address()?.port as number;
    activeTorrent.addPeer(`127.0.0.1:${port2}`);

    // Wait for progress to advance after reconnection
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && activeTorrent.progress <= progressBeforeDrop + 0.05 && !activeTorrent.done) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const recoveryMs = Math.round(performance.now() - recStart);

    // Verify stream still plays/advances in browser
    const finalState = await page.evaluate(() => {
      const v = document.querySelector('video')!;
      return { currentTime: Number(v.currentTime.toFixed(2)), readyState: v.readyState, error: v.error?.code ?? null };
    });

    return {
      progressBeforeDrop: Number(progressBeforeDrop.toFixed(3)),
      peersDuringOutage,
      peersAfterReconnect: activeTorrent.numPeers,
      progressAfterRecovery: Number(activeTorrent.progress.toFixed(3)),
      recoveryMs,
      browserFinalState: finalState,
    };
  } finally {
    await page.close();
    await ctx.close();
    if (seeder1) await new Promise<void>((r) => seeder1!.destroy(() => r()));
    if (seeder2) await new Promise<void>((r) => seeder2!.destroy(() => r()));
  }
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'veloce-s13-browser-'));
  const appDir = path.join(tmpDir, 'app');
  await fs.mkdir(appDir, { recursive: true });

  const media = await generateMedia(tmpDir);
  const seeder = new WebTorrent({ dht: false, lsd: false, tracker: false });

  const seedFile = (filePath: string, name: string) =>
    new Promise<{ magnetURI: string; infoHash: string }>((resolve) => {
      seeder.seed(filePath, { name, announceList: [] }, (t) => {
        resolve({ magnetURI: t.magnetURI, infoHash: t.infoHash });
      });
    });

  const sH264 = await seedFile(media.mp4H264, 'test_h264.mp4');
  const sHevc = await seedFile(media.mp4Hevc, 'test_hevc.mp4');
  const sMkv = await seedFile(media.mkvAc3, 'test_mkv.mkv');
  const sAvi = await seedFile(media.aviLegacy, 'test_legacy.avi');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seederPort = (seeder as any).address()?.port as number;

  const port = 4225;
  const ctx = await buildApp({
    port,
    dataDir: appDir,
    cacheDir: path.join(appDir, 'cache'),
    dbPath: path.join(appDir, 's13.db'),
    metadataTimeoutMs: 15_000,
  });
  await ctx.app.listen({ host: '127.0.0.1', port });

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
  });

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wtClient = (ctx.engine as any).client;
    const playbackResults: BrowserPlaybackMetrics[] = [];

    playbackResults.push(
      await testBrowserPlaybackForFile(browser, port, seederPort, wtClient, sH264.magnetURI, sH264.infoHash, 'H.264/AAC MP4 (Direct Play)', true)
    );
    playbackResults.push(
      await testBrowserPlaybackForFile(browser, port, seederPort, wtClient, sHevc.magnetURI, sHevc.infoHash, 'HEVC/AAC MP4 (Direct Play)', false)
    );
    playbackResults.push(
      await testBrowserPlaybackForFile(browser, port, seederPort, wtClient, sMkv.magnetURI, sMkv.infoHash, 'MKV H.264/AC3 (Lossless Remux)', false)
    );
    playbackResults.push(
      await testBrowserPlaybackForFile(browser, port, seederPort, wtClient, sAvi.magnetURI, sAvi.infoHash, 'AVI MPEG4/MP3 (Legacy Transcode)', false)
    );

    console.log('PLAYBACK_RESULTS:', JSON.stringify(playbackResults, null, 2));
    const recoveryResult = await testPeerFailureAndRecovery(browser, port, media.mp4H264);

    console.log(JSON.stringify({ playbackResults, recoveryResult }, null, 2));
  } finally {
    await browser.close();
    await ctx.close();
    await new Promise<void>((r) => seeder.destroy(() => r()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('STAGE13_BROWSER_FAILED:', err);
  process.exit(1);
});
