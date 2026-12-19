# Veloce Turbo — Performance Root-Cause & Baseline Report (Stage 1)

**Date:** 2026-12-19  
**Hardware:** Apple MacBook Air M4 (10-core CPU, 16 GB unified memory, ARM64 macOS)  
**Runtime:** Node.js `v20.19.6`, Fastify `5.2.1`, WebTorrent `3.0.21`, FFmpeg `9.0.2`

---

## 1. Baseline Measurements (Measured Before Code Modifications)

### 1.1 Local Loopback Seeder–Leecher Baseline (`15.16 MB` Synthetic 720p MP4)
Measured via local `WebTorrent` seeder (`127.0.0.1:59445`) → `Veloce` (`127.0.0.1:4211`):

| Metric | Measured Baseline |
| :--- | :--- |
| **File Size** | `15,160,393` bytes (`14.46 MB`) |
| **Metadata Retrieval** | `164 ms` |
| **Time to First Byte (64 KB `Range`)** | `18 ms` |
| **Sequential 6 MB Read** | `303 ms` (`19.8 MB/s`) |
| **Forward Seek (10 MB offset)** | `8 ms` |
| **Backward Seek (2 MB offset)** | `6 ms` |
| **Process RSS / V8 Heap** | `270.5 MB` / `30.0 MB` |
| **Event-Loop Delay (`p50` / `p95` / `max`)** | `10.16 ms` / `12.50 ms` / `26.21 ms` |

### 1.2 Live Public Swarm Baseline (*Sintel* `129.24 MB` MP4, `docs/PERFORMANCE_BENCHMARKS.md`)
- **Metadata Retrieval:** `4,118 ms` (`3` peers)
- **Time to First Playable Chunk (64 KB `206`):** `2,749 ms` at `0.177%` torrent progress
- **Mid-Stream Seek (10 MB offset):** `4,122 ms`
- **FFprobe Inspection:** `7,519 ms`

---

## 2. Identified Root-Cause Bottlenecks

### Bottleneck 1: Static Piece Window & Missing Behind-Playhead Deselection
- **Evidence:** `StreamingEngine.prepareRange()` always requests `16 MB` critical + `96 MB` look-ahead (`config.ts`) and slides every `2 MB` read without ever calling `deselect()` on passed pieces.
- **Root Cause:** Fixed byte-window scheduling ignores media bitrate and download throughput, and accumulates active selections over multi-gigabyte streams.
- **Files:** `server/src/streaming/StreamingEngine.ts`, `server/src/torrent/WebTorrentAdapter.ts`, `server/src/config.ts`.
- **Impact:** On low-bitrate files, `16 MB` critical over-fetches; on slow swarms with high-bitrate 4K files, stale selections compete with immediate playback pieces.
- **Correction:** Implement a playback-aware dynamic scheduler with bitrate-scaled critical/look-ahead windows and safe behind-the-playhead deselection (preserving a configurable rewind window and shared pieces).
- **Verification:** Local seeder–leecher tests verifying bounded active piece selections during forward/backward seeks.

### Bottleneck 2: No Predictive Buffer-in-Seconds Engine
- **Evidence:** `StreamingEngine.ts` only emits `file.progress` (`0..1`) via `stream:buffer` without estimating remaining playable seconds (`availableBytes / mediaConsumptionBps`) or moving-average throughput.
- **Root Cause:** Absence of a stateful buffer controller tracking consumption rate vs. moving-average download rate.
- **Files:** `server/src/streaming/StreamingEngine.ts`, `web/src/components/VideoPlayer.tsx`, `web/src/components/DiagnosticsDrawer.tsx`.
- **Impact:** Player cannot anticipate underruns or differentiate `HEALTHY`, `DEGRADED`, `STARVING`, and `RECOVERING` states.
- **Correction:** Build `AdaptiveBufferEngine` exposing real buffer seconds, moving-average throughput, and explicit buffer state transitions over WebSocket and `/stats`.
- **Verification:** Low-bandwidth simulation test verifying transition to `DEGRADED`/`STARVING` and recovery to `HEALTHY`.

### Bottleneck 3: Uncoordinated Streaming vs. Background Downloads
- **Evidence:** `WebTorrentAdapter` treats all selected files with equal `file.select()` priority; background downloads can saturate peers while an active stream is starving.
- **Root Cause:** No coordinator throttling or deprioritizing background torrents/files when an active stream enters `DEGRADED`/`STARVING`.
- **Files:** `server/src/torrent/WebTorrentAdapter.ts`, `server/src/torrent/SessionManager.ts`.
- **Impact:** Concurrent background downloads can induce video buffer underruns.
- **Correction:** Coordinate stream priority vs. background download priority dynamically based on buffer health.
- **Verification:** Concurrent stream + background download integration test.

### Bottleneck 4: Broken Download Job Persistence & Error Handling
- **Evidence:** `POST /api/v1/torrents/:id/save/:fileId` in `server/src/routes/torrents.ts` runs `pipeline(nodeStream, writeStream)` with empty `.then(() => {}).catch(() => {})` and never writes to the SQLite `downloads` table.
- **Root Cause:** Incomplete Stage 6 implementation.
- **Files:** `server/src/routes/torrents.ts`, `server/src/routes/library.ts`, `web/src/App.tsx`.
- **Impact:** Saved file jobs are lost on restart, progress is invisible, and write errors are silently swallowed.
- **Correction:** Implement a dedicated `DownloadManager` persisting jobs (`queued`, `downloading`, `paused`, `completed`, `error`, `cancelled`) to SQLite, validating disk space, emitting `download:progress`, and supporting pause/resume/retry/cancel.
- **Verification:** API + restart persistence test.

### Bottleneck 5: Unenforced Cache Size Governance (`maxCacheSizeBytes`)
- **Evidence:** `config.maxCacheSizeBytes` (`20 GB`) is defined in `server/src/config.ts` but never checked or enforced anywhere.
- **Root Cause:** Missing cache-eviction service.
- **Files:** `server/src/config.ts`, `server/src/routes/library.ts`.
- **Impact:** Unbounded disk growth in `data/cache/`.
- **Correction:** Implement `CacheManager` enforcing `maxCacheSizeBytes` via LRU eviction while strictly protecting active playback sessions, incomplete active sessions, and user-owned `downloadsDir` files.
- **Verification:** Unit + integration test verifying LRU eviction and active-session protection.

### Bottleneck 6: FFmpeg Concurrency, Error Visibility & Legacy Codec Gap
- **Evidence:** `/remux/:fileId` spawns `ffmpeg` with no concurrency limit, no `stderr` capture on failure, and no fallback transcoding for legacy non-H.264/HEVC codecs (e.g., AVI/DivX/WMV).
- **Root Cause:** Direct `spawn` inside route handler without a process supervisor.
- **Files:** `server/src/routes/torrents.ts`, `server/src/media/MediaPipeline.ts`.
- **Impact:** Orphaned/untracked FFmpeg failures and unplayable legacy containers.
- **Correction:** Manage FFmpeg remux/transcode jobs in `MediaPipeline` with concurrency limits, `stderr` ring-buffer diagnostics, clean process termination, and opt-in H.264 VideoToolbox/libx264 transcoding fallback for incompatible video codecs (preserving source resolution by default).
- **Verification:** FFmpeg job tracking & cleanup tests.

### Bottleneck 7: Static Settings & Permissive Localhost CORS
- **Evidence:** `PATCH /api/v1/settings` writes to SQLite `settings`, but `AppConfig` is static at boot and `App.tsx` Settings UI is read-only. `app.ts` uses `cors({ origin: true })` without Origin/CSRF guards.
- **Root Cause:** Missing runtime config hydration and localhost origin allowlist.
- **Files:** `server/src/app.ts`, `server/src/routes/library.ts`, `web/src/App.tsx`.
- **Impact:** User settings changes have no runtime effect; mutating routes accept cross-origin local requests.
- **Correction:** Hydrate and live-update `AppConfig` from SQLite, build editable Settings UI, and restrict CORS/Origin to `127.0.0.1` / `localhost`.
- **Verification:** Settings persistence/runtime test and CORS/Origin rejection test.
