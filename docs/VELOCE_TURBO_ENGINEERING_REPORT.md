# Veloce Turbo — Engineering Report

## 1. Summary of Completed Engineering Upgrades

1. **Root-Cause Profiling (`docs/VELOCE_PERFORMANCE_ROOT_CAUSE.md`):** Established reproducible local seeder–leecher baseline metrics before modifying code.
2. **Playback-Aware Torrent Scheduler (`WebTorrentAdapter.ts`, `StreamingEngine.ts`):**
   - Implemented `deselectRange()` with multi-file boundary protection and an `8 MB` rewind window, deselecting obsolete behind-the-playhead pieces every `4 MB` advance.
   - Implemented `getContiguousAvailableBytes()` inspecting `torrent.bitfield` to measure real verified bytes ahead of the playhead.
   - Added concurrent reader isolation (`activeReaders` tracking) so multiple HTTP range readers never deselect pieces needed by another active reader.
3. **Adaptive Buffer Engine (`AdaptiveBufferEngine.ts`):**
   - Tracks buffer health in **seconds** (`availableAheadBytes / mediaConsumptionBps`) using real `ffprobe` bitrate and EMA download throughput (`alpha = 0.3`).
   - Exposes `INITIALIZING`, `BUFFERING`, `READY`, `HEALTHY`, `DEGRADED`, `STARVING`, `RECOVERING`, and `COMPLETED` states, dynamically scaling critical (`2–16 MB`) and look-ahead (`12–96 MB`) windows and signaling background-download throttling on starvation.
4. **Persistent Download Manager (`DownloadManager.ts`):**
   - Wired `POST /api/v1/torrents/:id/save/:fileId` to SQLite `downloads` table with disk-space validation (`100 MB` safety margin), real-time speed/ETA, `download:progress` WebSocket events, and pause/resume/cancel/retry endpoints.
5. **Bounded Cache Governance (`CacheManager.ts`):**
   - Enforces `maxCacheSizeBytes` via LRU eviction every 60s while strictly protecting active torrent sessions and user-owned `downloadsDir` files.
6. **Supervised Media Pipeline (`MediaPipeline.ts`):**
   - Added concurrent FFmpeg job limits (`maxConcurrentJobs = 2`), `stderr` ring-buffer logging, clean process termination, and automatic VideoToolbox/libx264 H.264 transcoding fallback for legacy non-browser codecs (AVI/WMV/FLV) while preserving source resolution.
7. **Diagnostics, Live Settings & Security (`DiagnosticsDrawer.tsx`, `App.tsx`, `app.ts`, `library.ts`):**
   - Upgraded `DiagnosticsDrawer.tsx` with Simple/Advanced views, live buffer seconds, EMA throughput, event-loop `p95`, cache usage, and active FFmpeg jobs.
   - Made **Settings** fully editable and hydrated/applied live to `AppConfig`.
   - Restricted CORS and mutating routes (`POST`/`PUT`/`PATCH`/`DELETE`) to trusted `127.0.0.1`/`localhost` origins (`403` on cross-origin mutations).

## 2. Verification Results
- **Unit & API Integration Tests (`npm test`):**
  - `@streamtor/server`: **10/10 passed**
  - `@streamtor/web`: **2/2 passed**
- **Local Seeder–Leecher E2E Suite (`e2e-local-swarm.mts`):**
  - **ALL_SCENARIOS_PASSED**: initial playback before completion, 6 MB sequential read (`20.34 MB/s`), 10 MB forward seek (`8 ms`), 2 MB backward seek (`4 ms`), `AdaptiveBufferEngine` state transitions, persistent `downloads` job completion with byte-for-byte integrity check, and cache protection.
- **Production Build (`npm run build`):** Both `@streamtor/server` and `@streamtor/web` compiled cleanly.
