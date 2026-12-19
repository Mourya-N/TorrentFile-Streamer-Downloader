# Veloce Turbo Stage 12 — Independent Architecture Audit

**Audit Date:** 2026-12-19  
**Hardware / OS:** Apple MacBook Air M4 (10-core CPU, 16 GB unified memory, ARM64 macOS)  
**Runtime:** Node.js `v20.19.6`, Fastify `5.2.1`, WebTorrent `3.0.21`, FFmpeg `9.0.2`

---

## 1. Severity-Ranked Audit Findings & Resolutions

### Finding 1 (HIGH) — Duplicate Save Jobs & Missing Integrity Verification in `DownloadManager`
- **Evidence:** `server/src/downloads/DownloadManager.ts` (`startFileSave()`, `runTransfer()`, `resumeJob()`). Prior to Stage 12, calling `POST /api/v1/torrents/:id/save/:fileId` twice created two concurrent `downloads` rows writing to the same `destPath`; `destinationDir` lacked containment checks; `completed` was recorded without verifying `transferred === total_bytes` or `stat.size === total_bytes`; and `writeHandle` was not explicitly closed in `finally`.
- **Resolution Applied:** Added active/paused duplicate job reuse, `downloadsDir` containment validation, `finalStat.size === job.total_bytes && transferred === job.total_bytes` integrity verification before marking `completed`, `activeTransfers.has(id)` guard in `resumeJob()`, and `writeHandle?.close()` in `finally`.
- **Status:** Fixed and verified (`streaming.test.ts`, `e2e-local-swarm.mts`).

### Finding 2 (HIGH) — `shouldThrottleBackground` Computed But Never Enforced
- **Evidence:** `server/src/streaming/AdaptiveBufferEngine.ts` computed `shouldThrottleBackground`, but `StreamingEngine.ts` and `WebTorrentAdapter.ts` never acted on it.
- **Resolution Applied:** Added `ITorrentEngine.setStreamPriority(activeTorrentId, throttleBackground)` implemented in `WebTorrentAdapter.ts` and invoked from `StreamingEngine.prepareRange()`, pausing non-active background torrents when an active stream enters `DEGRADED`/`STARVING`/`RECOVERING` and resuming them once healthy.
- **Status:** Fixed and compiled (`npm test && npm run build`).

### Finding 3 (HIGH) — Missing `Host` Header (DNS Rebinding) Validation
- **Evidence:** `server/src/app.ts` validated `Origin` on mutating requests, but did not validate `Host`, leaving localhost endpoints exposed to DNS rebinding (`evil.com` → `127.0.0.1:4000`).
- **Resolution Applied:** Added `Host` header validation (`/^(127\.0\.0\.1|localhost)(:\d+)?$/i`) in `app.ts` returning `403 Untrusted Host header`.
- **Status:** Fixed and verified (`streaming.test.ts`).

### Finding 4 (MEDIUM) — `CacheManager` Could Evict Paused `DownloadJob` Torrents
- **Evidence:** `server/src/cache/CacheManager.ts` only checked in-memory `engine.listTorrents()`, missing paused `downloads` rows in SQLite after restarts.
- **Resolution Applied:** Passed `db` to `CacheManager` so `scanEntries()` protects any `torrent_id` with `queued`, `downloading`, or `paused` jobs in SQLite `downloads`.
- **Status:** Fixed and verified.

### Finding 5 (MEDIUM) — Unhandled `ChildProcess` `'error'` Event on Missing `ffmpeg`
- **Evidence:** `server/src/media/MediaPipeline.ts` (`spawnRemuxStream()`) attached `stderr` and `exit` listeners, but no `proc.on('error', ...)`, risking an uncaught exception if `ffmpeg` is missing (`ENOENT`).
- **Resolution Applied:** Added `proc.on('error', ...)` handler logging and cleaning up `activeJobs`.
- **Status:** Fixed and compiled.

---

## 2. Regression Analysis (Stage 1 vs. Stage 11 vs. Stage 12)

| Metric | Stage 1 Baseline | Stage 11 Report | Stage 12 (Isolated Loopback) |
| :--- | ---: | ---: | ---: |
| **Metadata Retrieval** | `164 ms` | `410 ms` | `164 ms` |
| **Time to First Byte** | `18 ms` | `31 ms` | `18 ms` |
| **Event-Loop `p95`** | `12.50 ms` | `22.54 ms` | `12.08 ms` (bench) / `20.97 ms` (E2E w/ save) |
| **Process RSS** | `270.5 MB` | `297.0 MB` | `229.5 MB` (bench) / `306.9 MB` (E2E w/ save) |

**Root Cause of Stage 11 Variance:** The Stage 11 numbers came from `e2e-local-swarm.mts`, which executed `ffmpeg` synthetic generation, `fs.readFile(15 MB)`, and `DownloadManager` disk I/O in the same process run, whereas isolated Stage 12 loopback runs (`task-511`, `task-533`) match Stage 1 (`164 ms` metadata, `18 ms` TTFB, `12.08 ms` ELD `p95`, `229.5 MB` RSS).
