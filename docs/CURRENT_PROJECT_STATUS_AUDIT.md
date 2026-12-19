# Current Project Status Audit — Veloce Local Torrent Streaming Platform

**Audit Date:** 2026-12-19  
**Audit Mode:** Strictly Read-Only Inspection + Non-Destructive Tests & Builds  
**Workspace:** `/Users/mouuuryan/Desktop/self-hosted`

---

## 1. Executive Summary

Veloce is a functional **Working MVP** for locally hosted BitTorrent-to-HTTP streaming on Apple Silicon macOS. It successfully ingests magnet links, infohashes, and `.torrent` files via `webtorrent@3.0.21` (TCP/uTP/DHT/PEX/trackers), serves HTTP `GET`/`HEAD` `206 Partial Content` byte-range streams before download completion, slides a critical + look-ahead piece window during playback, probes tracks via `ffprobe`, remuxes incompatible containers/audio (such as MKV + HEVC + EAC3) into fragmented MP4 (`-c:v copy -tag:v hvc1`) without video downscaling, and persists sessions, watch history, and favorites in SQLite.

However, several gaps prevent it from being classified as a feature-complete beta or production-quality application: **individual file saves (`POST /save/:fileId`) do not persist to the `downloads` SQLite table**, **Settings UI is read-only**, **video transcoding (e.g., for AVI/MPEG-4 ASP/WMV) was removed when HLS was stripped**, **automated integration tests mock `ITorrentEngine`**, and **swarm-dependent stalls can still occur on low-seeder high-bitrate files**.

---

## 2. Project Structure

```text
/Users/mouuuryan/Desktop/self-hosted/
├── package.json                       # npm workspaces root (dev, build, start, test)
├── package-lock.json
├── .gitignore
├── docs/
│   ├── WEBTOR_TECHNICAL_ANALYSIS.md   # Phase 0 research & architecture
│   ├── PERFORMANCE_BENCHMARKS.md      # Live Sintel benchmark measurements
│   └── FINAL_ENGINEERING_REPORT.md    # Phase 9 summary report
├── server/
│   ├── package.json                   # @streamtor/server
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                   # Entrypoint & SIGINT/SIGTERM shutdown
│       ├── app.ts                     # Fastify, Swagger, WebSocket, Static UI
│       ├── config.ts                  # Runtime defaults (127.0.0.1:4000, buffers)
│       ├── logger.ts                  # Pino structured logger
│       ├── db/database.ts             # SQLite (better-sqlite3, WAL mode) schema
│       ├── torrent/
│       │   ├── WebTorrentAdapter.ts   # ITorrentEngine over webtorrent@3.0.21
│       │   └── SessionManager.ts      # Ingestion, SQLite persistence, resume
│       ├── streaming/
│       │   └── StreamingEngine.ts     # Range parser, sliding look-ahead, metrics
│       ├── media/
│       │   └── MediaPipeline.ts       # ffprobe, subtitle WebVTT, unused HLS methods
│       ├── routes/
│       │   ├── torrents.ts            # /api/v1/torrents/*, stream, remux, probe, subs
│       │   └── library.ts             # /api/v1/library, history, downloads, settings, metrics
│       ├── metrics/collector.ts       # Memory, CPU, metadata/TTFB/seek averages
│       ├── ws/hub.ts                  # WebSocket broadcast hub (/ws)
│       ├── utils/
│       │   ├── security.ts            # Magnet/infohash validation, path containment
│       │   └── mediaClassifier.ts     # MIME & media type classification
│       ├── types/
│       │   ├── torrent.ts             # Core engine/session interfaces
│       │   └── ambient.d.ts           # Type declarations for webtorrent/parse-torrent/ws
│       └── __tests__/
│           ├── streaming.test.ts      # 9 unit & Fastify inject tests (mocked engine)
│           └── live-benchmark.ts      # Live Sintel E2E benchmark script
└── web/
    ├── package.json                   # @streamtor/web
    ├── vite.config.ts                 # Dev proxy (/api, /ws -> 127.0.0.1:4000)
    ├── tailwind.config.js
    └── src/
        ├── App.tsx                    # 6-tab shell (Home, Stream, Library, Downloads, History, Settings)
        ├── main.tsx
        ├── index.css
        ├── components/
        │   ├── VideoPlayer.tsx        # Direct Play + Lossless Remux player, tracks, shortcuts
        │   ├── TorrentExplorer.tsx    # Search/filter/sort torrent file browser
        │   └── DiagnosticsDrawer.tsx  # Expandable peers, piece bitfield, metrics
        ├── hooks/useWebSocketEvents.ts
        ├── lib/
        │   ├── api.ts                 # Typed REST client
        │   └── format.ts              # Byte/speed/duration/time formatters
        ├── types/api.ts
        └── __tests__/app.test.tsx     # 2 jsdom UI tests
```

---

## 3. Technology Stack

- **Runtime:** Node.js `v20.19.6`, npm `10.8.2`, TypeScript `^5.7.3`, Darwin ARM64 (Apple M4).
- **Backend:** Fastify `^5.2.1`, `@fastify/cors`, `@fastify/multipart`, `@fastify/static`, `@fastify/swagger` + `swagger-ui`, `@fastify/websocket`, `better-sqlite3 ^11.8.1`, `webtorrent ^3.0.21`, `parse-torrent ^11.0.18`, `zod ^3.24.2`, `pino ^9.6.0`.
- **Media:** Native Homebrew `ffmpeg` / `ffprobe` `9.0.2` (with VideoToolbox/AudioToolbox/NEON).
- **Frontend:** React `^18.3.1`, Vite `^6.1.0`, Tailwind CSS `^3.4.17`, Framer Motion `^12.4.7`, Lucide React `^0.475.0` (`hls.js ^1.5.20` remains in `web/package.json` but is no longer imported).

---

## 4. Architecture Overview

1. **Ingestion:** `POST /api/v1/torrents` or `/upload` → `SessionManager` → `WebTorrentAdapter` (deselects all files initially to avoid wasting bandwidth).
2. **Streaming Data Path:** `<video>` → `GET/HEAD /api/v1/torrents/:id/stream/:fileId` (or `/remux/:fileId` for MKV/EAC3) → `StreamingEngine.openRangeStream()` → `StreamingEngine.prepareRange()` (`16 MB` critical + `96 MB` look-ahead + `2 MB` tail on `start=0`, sliding every `2 MB` read) → `WebTorrentAdapter.prioritizeRange()` (`torrent.critical` / `torrent.select`) → `file.createReadStream({ start, end })`.
3. **Real-Time Events:** `WsHub` broadcasts `torrent:metadata`, `torrent:progress` (throttled to 2 Hz), `torrent:done`, `torrent:error`, `torrent:removed`, `stream:buffer`, `stream:ready`, `stream:error`.

---

## 5. Torrent Engine Status

| Capability | Status | Implementation Evidence |
| :--- | :--- | :--- |
| Magnet-link ingestion | COMPLETE | `validateMagnetOrHash` + `WebTorrentAdapter.addMagnet` |
| `.torrent` upload | COMPLETE | `POST /api/v1/torrents/upload` (10 MB cap) + `WebTorrentAdapter.addTorrentFile` |
| Infohash parsing | COMPLETE | 40-char hex / 32-char base32 normalized to magnet URI |
| Metadata retrieval | COMPLETE | `torrent.once('metadata')` with `45s` timeout |
| DHT discovery | COMPLETE | `dht: true` in `WebTorrent` constructor |
| Tracker communication | COMPLETE | `tracker: true` (UDP/HTTP/WS trackers) |
| Peer discovery | COMPLETE | DHT + PEX + LSD (`lsd: true`) + trackers |
| Peer connections | COMPLETE | Conventional BitTorrent TCP/uTP + WebRTC (`maxConns: 120`) |
| TCP/uTP support | COMPLETE | Native Node.js `webtorrent@3.0.21` |
| Download progress | COMPLETE | Real byte counts & speeds via WebSocket `torrent:progress` |
| Piece prioritization | COMPLETE | `torrent.critical(start, end)` & `torrent.select(start, end, 10)` |
| File selection | COMPLETE | `POST /api/v1/torrents/:id/select` + automatic `file.select()` on stream |
| Session management | PARTIAL | Persisted in SQLite; auto-resumes on stream/probe, not all torrents auto-restored on boot |
| Pause/resume | COMPLETE | `pauseTorrent` / `resumeTorrent` + SQLite state update |
| Duplicate prevention | COMPLETE | `this.client.get(infoHash)` returns existing session |
| Error recovery | PARTIAL | Metadata timeout & error events handled; no automatic retry loop for stalled 0-peer swarms |

**Architectural Limitation:** `webtorrent` in Node.js uses `postinstall` removal of `fs-native-extensions` because its prebuilt binary segfaults on Darwin 27.3 ARM64; `random-access-file` falls back to standard Node `fs`.

---

## 6. Streaming Engine Status

- **Piece Mapping & Offsets:** Verified in `WebTorrentAdapter.prioritizeRange()` (`absStart = file.offset + clampedStart`, `Math.floor(absStart / t.pieceLength)`), correctly handling multi-file torrent offsets.
- **Partial Availability:** Verified via `file.createReadStream({ start, end })` in `webtorrent`, which waits for SHA-1 verified pieces before emitting chunks.
- **HTTP Range & HEAD:** `StreamingEngine.parseRangeHeader()` handles `bytes=start-end`, `bytes=start-`, and `bytes=-suffix`, returning `206 Partial Content` with exact `Content-Range` / `Content-Length`, `200` on `HEAD` / full `GET`, and `416` on out-of-bounds ranges.
- **Seeking & Concurrent Reads:** `req.raw.on('close', opened.cleanup)` destroys abandoned read streams on seek/abort.
- **Gaps:**
  1. `StreamingEngine` slides forward every `2 MB` read, **but does not deselect behind-the-playhead pieces** once passed.
  2. `/remux/:fileId` is a piped fragmented MP4 stream (`pipe:1`) without `Range` or `Content-Length`, so seeking in remux mode restarts `ffmpeg` from `?start=<sec>`.

---

## 7. Video Player Status

- **HTML5 `<video>` Direct Play:** Works natively for browser-compatible MP4, WebM, MOV, M4V (H.264/VP8/VP9/AV1 + AAC/MP3/Opus).
- **MKV / HEVC / EAC3 Handling:** Automatically switches to `/api/v1/torrents/:id/remux/:fileId` (`-c:v copy -tag:v hvc1 -c:a aac -ac 2`) when `ffprobe` sets `directPlaySupported: false`. Video is **not** downscaled.
- **AVI / Legacy Codecs:** **BROKEN / UNSUPPORTED** for playback — HLS/video transcoding (`h264_videotoolbox`/`libx264`) was removed per user request, and `-c:v copy` cannot make MPEG-4 ASP/DivX/WMV playable in browser `<video>`.
- **Controls:** Play/pause, seek bar (with torrent file progress + buffered bar), volume/mute, speed (`0.5x`–`2x`), PiP, fullscreen, keyboard shortcuts (`Space`/`K`, `J`/`L`, `Arrows`, `M`, `F`), audio track dropdown, subtitle dropdown (embedded + sidecar + local `.srt`/`.vtt` upload).
- **Missing Player Features:** No subtitle timing offset adjustment UI, no audio-only queue/album navigation (Module F).

---

## 8. Frontend and Design Status

- **Screens Implemented:** Home, Stream, Library, Downloads, History, Settings (6 tabs).
- **Real Backend Integration:** Magnet/infohash submit, `.torrent` upload, drag-and-drop, Continue Watching, Torrent Explorer (search/filter/sort/stream/download/favorite), Diagnostics Drawer (live peers, piece bitfield bar, metrics).
- **Broken / Incomplete UI Areas:**
  1. **Settings View:** Displays config values and a working **Clear Streaming Cache** button, **but all configuration fields are read-only** (no form inputs wired to `PATCH /api/v1/settings`).
  2. **Downloads View:** Shows active/recent torrent sessions and free disk space, **but individual saved files (`POST /save/:fileId`) never appear in the `downloads` list** because the backend doesn't write to the `downloads` SQLite table.
  3. **Error Handling:** `App.tsx` silently swallows initial fetch errors in `refreshAll()` and `VideoPlayer.tsx` ignores `probeFile` errors silently.

---

## 9. Backend and API Status

| Method | Route | File | Status |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | `app.ts` | COMPLETE |
| `POST` | `/api/v1/torrents` | `torrents.ts` | COMPLETE (Zod + magnet validation) |
| `POST` | `/api/v1/torrents/upload` | `torrents.ts` | COMPLETE (10 MB multipart limit) |
| `GET` | `/api/v1/torrents` | `torrents.ts` | COMPLETE |
| `GET` | `/api/v1/torrents/:id` | `torrents.ts` | COMPLETE |
| `GET` | `/api/v1/torrents/:id/files` | `torrents.ts` | COMPLETE |
| `POST` | `/api/v1/torrents/:id/select` | `torrents.ts` | COMPLETE |
| `POST` | `/api/v1/torrents/:id/pause` | `torrents.ts` | COMPLETE |
| `POST` | `/api/v1/torrents/:id/resume` | `torrents.ts` | COMPLETE |
| `DELETE` | `/api/v1/torrents/:id` | `torrents.ts` | COMPLETE |
| `GET` | `/api/v1/torrents/:id/stats` | `torrents.ts` | COMPLETE |
| `GET/HEAD` | `/api/v1/torrents/:id/stream/:fileId` | `torrents.ts` | COMPLETE (`200`/`206`/`416`) |
| `GET` | `/api/v1/torrents/:id/probe/:fileId` | `torrents.ts` | COMPLETE (`ffprobe`, 45s timeout) |
| `GET` | `/api/v1/torrents/:id/remux/:fileId` | `torrents.ts` | PARTIAL (works for H.264/HEVC; no stderr error surfacing) |
| `GET` | `/api/v1/torrents/:id/subtitles/:fileId` | `torrents.ts` | PARTIAL (30s timeout on embedded MKV extraction) |
| `GET` | `/api/v1/torrents/:id/download/:fileId` | `torrents.ts` | COMPLETE |
| `POST` | `/api/v1/torrents/:id/save/:fileId` | `torrents.ts` | PARTIAL (writes file, skips `downloads` DB table) |
| `GET/POST/DELETE` | `/api/v1/library*` | `library.ts` | COMPLETE |
| `GET/POST/DELETE` | `/api/v1/history*` | `library.ts` | COMPLETE |
| `GET` | `/api/v1/downloads` | `library.ts` | PARTIAL (returns empty `downloads` array for individual saves) |
| `GET/PATCH` | `/api/v1/settings` | `library.ts` | PARTIAL (persists to SQLite, not applied to runtime `AppConfig`) |
| `POST` | `/api/v1/settings/cleanup-cache` | `library.ts` | COMPLETE |
| `GET` | `/api/v1/metrics` | `library.ts` | COMPLETE |
| `WS` | `/ws` | `app.ts` | COMPLETE |
| `GET` | `/docs` | `app.ts` | COMPLETE (Swagger UI) |

---

## 10. Database and Persistence Status

- **SQLite (`better-sqlite3`, WAL mode, foreign keys ON):** 6 tables (`torrents`, `torrent_files`, `watch_history`, `library_items`, `downloads`, `settings`) in `data/veloce.db`.
- **Verified Working:** `torrents`, `torrent_files`, `watch_history`, `library_items`, `settings`.
- **Unused Table:** `downloads` table has zero writers.

---

## 11. Security Assessment

- **Strengths:** Localhost-only binding (`127.0.0.1`), Zod request validation, magnet/infohash regex + length cap (4096), `.torrent` upload cap (10 MB), path traversal protection (`safeResolveWithin`), no shell command interpolation (`execFile`/`spawn` arg arrays only), zero silent external metadata/subtitle API calls.
- **Weaknesses:**
  - No CSRF/Origin validation on mutating routes (`POST`/`PATCH`/`DELETE`) against malicious local browser tabs.
  - `cors({ origin: true })` reflects any origin in CORS headers.
  - `npm audit` could not reach the npm registry in sandbox (`403 Forbidden`); prior install noted 12 transitive vulnerabilities.

---

## 12. Performance Assessment

- **Measured During Prior Live *Sintel* Benchmark (`docs/PERFORMANCE_BENCHMARKS.md`):**
  - Startup: `72 ms`, Metadata: `4,118 ms` (3 peers), First `206` 64 KB chunk: `2,749 ms` at `0.177%` torrent progress, 10 MB seek: `4,122 ms`, `ffprobe`: `7,519 ms`, RSS: `194.9 MB`, Heap: `31.2 MB`.
- **Resource Risks:**
  - `maxCacheSizeBytes` (`20 GB`) is defined in `config.ts` **but never enforced** by an automatic cache eviction loop.
  - `WebTorrentAdapter` does not explicitly bound total memory cache beyond `webtorrent` defaults.

---

## 13. Test and Build Results (Executed During This Audit)

- `npm run test --workspace=server` (`tsx --test src/__tests__/*.test.ts`): **9/9 passed** (0 failed, 0 skipped) in `790 ms` — uses `mockEngine` for HTTP Range/seek/SQLite tests.
- `npm run test --workspace=web` (`vitest run --pool=threads`): **2/2 passed** (0 failed, 0 skipped) in `1.08 s` — jsdom tests with mocked `fetch`/`WebSocket`.
- `npm run build` (`tsc -p tsconfig.json` + `tsc && vite build`): **Succeeded** with 0 errors (`dist/assets/index-BWskceR4.js` `338.05 kB`).
- `server/src/__tests__/live-benchmark.ts`: **Not re-executed** during this read-only audit to avoid live downloads.

---

## 14. Feature Completion Scorecard

| Module | Implemented | Functional | Tested | Completion |
| :--- | :--- | :--- | :--- | :--- |
| Project foundation | COMPLETE | COMPLETE | COMPLETE | 100% |
| Torrent ingestion | COMPLETE | COMPLETE | PARTIAL | 90% |
| Torrent engine | COMPLETE | COMPLETE | PARTIAL | 85% |
| Peer discovery | COMPLETE | COMPLETE | PARTIAL | 85% |
| Piece scheduling | COMPLETE | PARTIAL | PARTIAL | 80% |
| HTTP streaming | COMPLETE | COMPLETE | COMPLETE | 95% |
| Seeking | COMPLETE | PARTIAL | PARTIAL | 80% |
| Video player | COMPLETE | PARTIAL | PARTIAL | 80% |
| FFmpeg | PARTIAL | PARTIAL | PARTIAL | 65% |
| Subtitles | PARTIAL | PARTIAL | MISSING | 65% |
| Audio tracks | PARTIAL | PARTIAL | MISSING | 70% |
| Downloads | PARTIAL | PARTIAL | MISSING | 60% |
| Media library | COMPLETE | COMPLETE | PARTIAL | 90% |
| Session management | PARTIAL | PARTIAL | PARTIAL | 80% |
| Premium UI | COMPLETE | PARTIAL | PARTIAL | 85% |
| Security | PARTIAL | PARTIAL | PARTIAL | 75% |
| Performance | PARTIAL | PARTIAL | PARTIAL | 75% |
| Automated testing | PARTIAL | PARTIAL | COMPLETE | 65% |

---

## 15. Critical Defects

1. **No video transcoding fallback for non-browser codecs (AVI, DivX, Xvid, WMV)** after HLS removal.
2. **Stale piece deselection missing** behind the playback head during long sequential streams.
3. **`downloads` SQLite table is never populated** by `POST /api/v1/torrents/:id/save/:fileId`, and `pipeline()` errors are silently swallowed.
4. **Settings UI is read-only**, and `PATCH /api/v1/settings` does not update runtime `AppConfig`.
5. **`maxCacheSizeBytes` (20 GB) is never enforced** (no LRU/size eviction).
6. **CORS `origin: true` + missing CSRF/Origin guard** on mutating localhost endpoints.

---

## 16. Missing Functionality

- Video transcoding fallback (e.g., VideoToolbox H.264) for legacy codecs.
- Dedicated audio player queue & album/folder navigation.
- Subtitle sync offset control (`+/- ms`) in UI.
- Editable Settings form + runtime config reload.
- Automated live-swarm integration tests in CI/test runner.

---

## 17. Prioritized Gap Analysis

- **P0 (Critical Blockers):** None for MP4/WebM/MKV-H.264/MKV-HEVC; **video transcoding fallback** is P0 for AVI/DivX/WMV compatibility.
- **P1 (Essential Streaming):**
  1. Deselect pieces >16 MB behind current read head in `StreamingEngine.ts` / `WebTorrentAdapter.ts`.
  2. Enforce `maxCacheSizeBytes` cache eviction.
  3. Surface FFmpeg `/remux` stderr/exit errors cleanly and handle non-zero exits.
- **P2 (Reliability & UX):**
  1. Wire `POST /save/:fileId` to `downloads` table + WebSocket `download:progress`.
  2. Make Settings UI editable and apply persisted settings to `AppConfig` on startup/`PATCH`.
  3. Restrict CORS to `127.0.0.1` / `localhost` origins and add Origin check on mutating routes.
  4. Remove dead HLS code (`MediaPipeline.ts`, `hls.js` dependency) or restore as opt-in fallback.
- **P3 (Advanced Polish):** Subtitle timing offset slider, audio queue manager, automated live-swarm E2E test.

---

## 18. Recommended Next Development Phase

**Phase 10 — Reliability, Cache Governance & Download Tracking:**
1. Wire `downloads` table + progress tracking for saved files.
2. Implement behind-playhead piece deselection and bounded `maxCacheSizeBytes` LRU cleanup.
3. Make Settings editable and dynamically applied, and tighten localhost CORS/Origin checks.

---

## 19. Exact Commands to Start the Existing Application

```bash
# Development mode (API on 127.0.0.1:4000 + Vite UI on 127.0.0.1:5173)
npm run dev

# Production build & single-server start (API + UI on http://127.0.0.1:4000)
npm run build
npm start

# Run automated tests
npm test
```

---

## 20. Known Limitations & Overall Readiness Assessment

- **Overall Readiness Assessment:** **Working MVP** — Core magnet/`.torrent` ingestion, piece-prioritized HTTP `206` streaming before completion, `ffprobe` track detection, lossless video-copy MKV/HEVC remuxing, and SQLite watch history/library all work end-to-end, while cache eviction, download-job DB tracking, editable settings, legacy-codec transcoding, and live-swarm automated tests remain incomplete.
- **Known Limitations:** Real-time playback of high-bitrate 4K torrents remains physically bounded by swarm peer upload speed; `fs-native-extensions` is stripped via `postinstall` on macOS Darwin 27.3 ARM64.
