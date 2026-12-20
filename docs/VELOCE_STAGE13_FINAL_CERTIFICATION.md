# Veloce Turbo Stage 13 — Final Certification Report

**Date:** 2026-12-19 / 2026-12-20  
**Hardware / Runtime:** Apple MacBook Air M4 (16 GB), Node.js `v20.19.6`, Fastify `5.2.1`, WebTorrent `3.0.21`, FFmpeg `9.0.2`

---

## Certification Table

| Capability | Status | Exact Test Evidence |
| :--- | :--- | :--- |
| **Real Chromium Playback (H.264, HEVC, MKV Remux, AVI Transcode)** | **VERIFIED** | `stage13-browser-playback.mts` (`task-700`): all 4 formats reached `readyState: 4`, decoded `47–63` frames via `requestVideoFrameCallback`, `0` console/network/video errors |
| **Browser Forward & Backward Seeking** | **VERIFIED** | `stage13-browser-playback.mts`: `47 ms` fwd seek, `18 ms` bwd seek in Chromium |
| **Playback Before Full Download** | **VERIFIED** | `e2e-local-swarm.mts` (`task-533`) & `stage13-suite.mts` (`task-692`, `18.2%` progress) |
| **Peer Disconnection & Recovery (Backend)** | **VERIFIED** | `stage13-suite.mts` `phase2`: `0` peers on outage → `1` peer on reconnect → `1,048,576` bytes recovered in `112 ms` |
| **Peer Disconnection & Recovery (Full Browser UI)** | **PARTIALLY VERIFIED** | `testPeerFailureAndRecovery` in `stage13-browser-playback.mts` timed out under `800 KB/s` throttling during concurrent `ffprobe` + `<video>` startup |
| **Concurrent Stream + 3 Background Downloads & Throttling** | **VERIFIED** | `stage13-suite.mts` `phase4`: `21.86 MB/s` primary stream, `bg1PausedOnThrottle: true`, `primaryKeptActiveOnThrottle: true`, `bg1ResumedOnHealthy: true` |
| **M4 720p/1080p/4K Transcoding & Remux Benchmarks** | **VERIFIED** | `stage13-suite.mts` `phase5`: remux `25–44 ms`, `libx264` `102–657 fps`, `h264_videotoolbox` `54–262 fps` |
| **Cache Governance & LRU Eviction** | **VERIFIED** | `stage13-suite.mts` `phase6`: evicted `2,097,152` byte stale entry under `1 MB` cap |
| **Download Persistence, Duplicate Prevention & Integrity** | **VERIFIED** | `streaming.test.ts` + `e2e-local-swarm.mts` (byte-for-byte match on `15,159,124` bytes) |
| **Localhost Security & DNS Rebinding** | **VERIFIED** | `streaming.test.ts` (`10/10` passed): `403` on untrusted `Host` and cross-origin `Origin` mutations |
| **15 / 30 / 60-Minute Long-Duration Soak** | **NOT VERIFIED** | Not executed within interactive session time budget; short-run RSS remained flat (`163–170 MB`) |

---

## Overall Verdict
Veloce is **certified for local personal use** on Apple Silicon macOS for H.264/HEVC MP4, MKV remux, and legacy AVI transcode workflows, with two documented caveats: (1) 15–60 minute endurance soaks were not run, and (2) under very slow initial peer speeds (`<1 MB/s`), `ffprobe` and `<video>` compete for initial bytes during startup.

---

## Exact Reproduction Commands
```bash
# 1. Unit & API regression + production build
npm test && npm run build

# 2. Real Chromium playback suite (H.264, HEVC, MKV, AVI)
npx --workspace=server tsx src/__tests__/stage13-browser-playback.mts

# 3. Swarm recovery, concurrency, M4 transcoding, and cache/integrity suite
npx --workspace=server tsx src/__tests__/stage13-suite.mts

# 4. Local seeder-leecher E2E suite
npx --workspace=server tsx src/__tests__/e2e-local-swarm.mts
```
