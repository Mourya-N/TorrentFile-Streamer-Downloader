# Webtor-Class Torrent Streaming Platform — Technical Analysis & Architecture

## 1. Existing Project Audit

- **Workspace:** `/Users/mouuuryan/Desktop/self-hosted`
- **Current State:** Empty git repository (`.git` only, no source files, `package.json`, or existing build artifacts).
- **Host Environment (Verified):**
  - **OS / Arch:** macOS Darwin 27.3.0, ARM64 (`RELEASE_ARM64_T8132`, Apple Silicon M4).
  - **Runtime:** Node.js `v20.19.6`, npm `10.8.2`, Python `3`.
  - **Media Engine:** FFmpeg `9.0.2` (Homebrew, Apple Clang 21) with `--enable-videotoolbox`, `--enable-audiotoolbox`, `--enable-neon`, `libx264`, `h264_videotoolbox`, `libx265`, `hevc_videotoolbox`, `aac`, `aac_at`, `libopus`, `libsvtav1`.

---

## 2. Reverse-Engineering & Reference Analysis (Webtor.io)

Based on public inspection of `webtor-io/self-hosted`, `webtor-io/torrent-http-proxy`, `webtor-io/torrent-web-seeder`, `webtor-io/content-transcoder`, and `webtor-io/embed-sdk-js`:

### 2.1 Reference Architecture
Webtor.io's `self-hosted` distribution packages ~15 microservices inside a single container supervised by `s6-overlay v3`, backed by embedded PostgreSQL, Redis, NATS, `versitygw` (S3-compatible vault), and `nginx` (with `nginx-vod-module`):
- **`torrent-http-proxy`**: Reverse proxy that intercepts `/{info_hash}/{filepath}` requests, dynamically spawns `torrent-web-seeder` workloads, and supports chained processing pipelines via `~` suffixes (e.g., `~hls/index.m3u8`).
- **`torrent-web-seeder`**: Built in Go on `anacrolix/torrent`. Handles BitTorrent peer discovery, piece prioritization, memory-mapped (`mmap`) storage with LRU caching, and HTTP `Range` request serving.
- **`content-transcoder`**: Built in Go wrapping FFmpeg. Reads the raw HTTP range stream from `torrent-web-seeder` and transcodes incompatible containers/codecs into HLS segments on demand, shutting down after inactivity.
- **`embed-sdk-js`**: Client-side player SDK exposing lifecycle events (`TORRENT_FETCHED`, `TORRENT_ERROR`), feature toggles (`playpause`, `timeline`, `p2pProgress`, `subtitles`, `download`, `browse`, `continue`), and i18n status strings.

### 2.2 Feature Comparison: Webtor vs. Local-First Platform

| Capability | Webtor.io Self-Hosted | Our Local-First Platform |
| :--- | :--- | :--- |
| **Deployment Model** | All-in-one Docker (`s6-overlay`, Postgres, Redis, NATS, S3) | Single-command native Node.js + Vite app on macOS ARM64 |
| **Torrent Engine** | Go `anacrolix/torrent` | Pluggable `TorrentEngineAdapter` (default: `webtorrent` Node.js TCP/uTP/DHT) |
| **Storage / Cache** | `mmap` + S3 vault (`/storage/vault`) | Bounded local filesystem cache + user-selectable download dir + SQLite metadata |
| **Streaming Delivery** | `torrent-http-proxy` → `torrent-web-seeder` | Fastify HTTP `GET`/`HEAD` `206 Partial Content` Range streaming with piece-waiter |
| **Transcoding** | `content-transcoder` → HLS | On-demand FFmpeg remux/transcode to fMP4/HLS (`h264_videotoolbox` / `libx264`) |
| **UI / Library** | Web UI + Embed SDK | Apple-inspired Cinema UI, local media library, watch history, resume positions |

---

## 3. Technology Comparison & Selection

### 3.1 Torrent Engine Evaluation
1. **WebTorrent (`webtorrent` v2.x in Node.js):**
   - *Pros:* Pure JavaScript (zero `node-gyp` or C++ toolchain friction on Node 20 ARM64), full TCP + uTP + DHT + PEX + LSD + HTTP/UDP/WebSocket trackers in Node.js, native `torrent.select(start, end, priority)`, `torrent.critical(start, end)`, and `file.createReadStream({ start, end })` with built-in piece-waiter semantics.
   - *Cons:* Higher GC/memory overhead under thousands of peers compared to C++.
2. **libtorrent-rasterbar (Node.js native bindings):**
   - *Pros:* C++ performance and full protocol compliance.
   - *Cons:* Community Node bindings (`hadouken/libtorrent-nodejs`, `@porla/libtorrent`) are largely unmaintained for Node 20+ on `darwin-arm64`, creating high build fragility.
3. **Go `anacrolix/torrent` sidecar:**
   - *Pros:* Battle-tested in Webtor.
   - *Cons:* Introduces a second language runtime and IPC boundary when Node.js `webtorrent` already runs natively.

**Decision:** Use **WebTorrent (Node.js)** behind a strict `ITorrentEngine` adapter interface. This guarantees native ARM64 execution, TCP/uTP/DHT compatibility with conventional BitTorrent swarms, and clean future swappability.

### 3.2 Backend & Persistence Stack
- **Backend:** Node.js + TypeScript + **Fastify** (low overhead, native schema validation, `@fastify/websocket`, `@fastify/multipart`, `@fastify/swagger` OpenAPI).
- **Database:** **SQLite** via `better-sqlite3` (synchronous, zero-config, single-file persistence, WAL mode for concurrent reads).
- **Media Pipeline:** Native `ffmpeg` / `ffprobe` (`9.0.2`) spawned via `execFile` / `spawn` with strict argument arrays (no shell interpolation), using `h264_videotoolbox` when available with `libx264` fallback.

### 3.3 Frontend Stack
- **React 18 + TypeScript + Vite**
- **Tailwind CSS** + **Framer Motion** + **Lucide Icons**
- **HTML5 `<video>`** for direct-playable formats (MP4, WebM, MOV/M4V with H.264/AAC) + **HLS.js** for FFmpeg-transcoded HLS streams (MKV/AVI/HEVC/AC3/DTS).

---

## 4. System Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         FRONTEND (React + Vite)                         │
│  Home │ Stream (Cinema Player + HLS.js) │ Library │ Downloads │ History │
│                     ▲                               ▲                   │
│                     │ REST + Range / HLS            │ WebSocket Events  │
└─────────────────────┼───────────────────────────────┼───────────────────┘
                      │                               │
┌─────────────────────▼───────────────────────────────▼───────────────────┐
│                    BACKEND (Fastify + TypeScript)                       │
│  ┌──────────────┐  ┌───────────────────┐  ┌──────────────────────────┐  │
│  │ REST API v1  │  │ Streaming Engine  │  │  FFmpeg Media Pipeline   │  │
│  │ /api/v1/*    │  │ - Piece Scheduler │  │  - ffprobe Inspector     │  │
│  │ OpenAPI Spec │  │ - Range Handler   │  │  - Subtitle Extractor    │  │
│  └──────┬───────┘  │ - Seek Waiter     │  │  - On-Demand HLS/Remux   │  │
│         │          └─────────┬─────────┘  └────────────┬─────────────┘  │
│         ▼                    ▼                         ▼                │
│  ┌──────────────┐  ┌─────────────────────────────────────────────────┐  │
│  │   SQLite     │  │      TorrentEngineAdapter (WebTorrent Node)     │  │
│  │  (WAL Mode)  │  │  TCP / uTP / DHT / PEX / Trackers / Piece Cache │  │
│  └──────────────┘  └─────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Database Design (SQLite)

1. **`torrents`**: `id` (PK, infoHash), `name`, `magnet_uri`, `torrent_file_path`, `total_size`, `file_count`, `status` (`fetching_metadata` | `downloading` | `seeding` | `paused` | `completed` | `error`), `progress`, `save_path`, `is_saved`, `added_at`, `updated_at`, `last_error`.
2. **`torrent_files`**: `id` (PK), `torrent_id` (FK), `file_index`, `name`, `path`, `size`, `mime_type`, `media_type` (`video` | `audio` | `subtitle` | `other`), `is_selected`, `downloaded_bytes`.
3. **`watch_history`**: `id` (PK), `torrent_id` (FK), `file_index`, `file_name`, `position_seconds`, `duration_seconds`, `completed`, `last_watched_at`.
4. **`library_items`**: `id` (PK), `torrent_id` (FK), `file_index`, `title`, `media_type`, `is_favorite`, `added_at`, `notes`.
5. **`downloads`**: `id` (PK), `torrent_id` (FK), `file_index` (nullable for whole torrent), `destination_path`, `status`, `bytes_transferred`, `total_bytes`, `created_at`, `completed_at`.
6. **`settings`**: `key` (PK), `value` (JSON-encoded string).

---

## 6. REST & WebSocket API Specification (`/api/v1`)

### REST Endpoints
- `POST /api/v1/torrents` — Add torrent via magnet URI or infohash.
- `POST /api/v1/torrents/upload` — Upload `.torrent` file (multipart, size-limited).
- `GET /api/v1/torrents` — List all sessions with live stats.
- `GET /api/v1/torrents/:id` — Get single torrent details & trackers/peers.
- `GET /api/v1/torrents/:id/files` — Browse torrent file tree with media classification.
- `POST /api/v1/torrents/:id/select` — Select/deselect files for download/prioritization.
- `POST /api/v1/torrents/:id/pause` & `POST /api/v1/torrents/:id/resume`
- `DELETE /api/v1/torrents/:id?deleteData=false` — Remove session (safe cleanup).
- `GET /api/v1/torrents/:id/stream/:fileId` — HTTP `GET`/`HEAD` `206 Partial Content` byte-range stream.
- `GET /api/v1/torrents/:id/probe/:fileId` — FFprobe container/codec/track/subtitle inspection.
- `GET /api/v1/torrents/:id/hls/:fileId/master.m3u8` & segment routes — On-demand FFmpeg HLS transcode/remux.
- `GET /api/v1/torrents/:id/subtitles/:fileId` — Extract/convert embedded or sidecar subtitles to WebVTT.
- `GET /api/v1/torrents/:id/download/:fileId` — Direct file download (`Content-Disposition: attachment`).
- `GET /api/v1/torrents/:id/stats` — Detailed piece map, peer list, and streaming metrics.
- `GET /api/v1/library`, `POST /api/v1/library/favorite`, `DELETE /api/v1/library/:id`
- `GET /api/v1/history`, `POST /api/v1/history/progress`
- `GET /api/v1/downloads`, `POST /api/v1/downloads`
- `GET /api/v1/settings`, `PATCH /api/v1/settings`
- `GET /api/v1/metrics` — Performance telemetry (TTFB, time-to-metadata, seek latency, memory/CPU).
- `GET /docs` — OpenAPI (Swagger) UI & JSON spec.

### WebSocket (`/ws`)
Events pushed in real time: `torrent:metadata`, `torrent:progress`, `torrent:peer`, `torrent:done`, `torrent:error`, `stream:buffer`, `stream:ready`, `stream:error`, `download:progress`.

---

## 7. Streaming-Engine Design

1. **Byte-to-Piece Mapping:** Each `torrent_file` has `offset` (in torrent) and `length`. Given a byte range `[start, end]`, compute `startPiece = Math.floor((file.offset + start) / pieceLength)` and `endPiece = Math.floor((file.offset + end) / pieceLength)`.
2. **Startup & Container Header/Footer Prioritization:**
   - Immediately prioritize the first N pieces (e.g., 2 MB) for container header (`moov` atom / EBML header).
   - Also prioritize the last 1–2 pieces of MP4/MKV files so browsers/FFprobe can read trailing `moov` atoms or Cues indexes without stalling.
3. **Adaptive Look-Ahead Window:**
   - Maintain a sliding critical window of `[currentPiece, currentPiece + criticalAhead]` (e.g., 4–8 MB) and a secondary look-ahead window `[currentPiece + criticalAhead, currentPiece + lookAhead]` (e.g., 16–32 MB).
   - Deselect/deprioritize stale pieces outside the active playback window when the user seeks.
4. **HTTP Range & Async Availability:**
   - Parse `Range: bytes=start-end` strictly; return `416 Range Not Satisfiable` on out-of-bounds.
   - `HEAD` returns `200` / `206` headers (`Accept-Ranges: bytes`, `Content-Length`, `Content-Type`) without streaming body.
   - `GET` opens a piece-aware `ReadStream` that waits asynchronously for each piece to pass SHA-1 verification before pushing bytes to the HTTP response, tearing down cleanly on `req.raw.on('close')` (abort/seek).
5. **Direct Play vs. On-Demand Transcode:**
   - Direct Play: MP4/M4V/MOV (H.264 + AAC/MP3) and WebM (VP8/VP9/AV1 + Opus/Vorbis).
   - Transcode / Remux: MKV/AVI/TS or incompatible codecs (HEVC/AC3/DTS) routed through FFmpeg into segmented HLS (`master.m3u8` + `.ts`/`.m4s`), using `h264_videotoolbox` on Apple Silicon for low CPU usage.

---

## 8. Security & Privacy Architecture

- Bind to `127.0.0.1` by default (localhost-only).
- Strict magnet URI regex + infohash validation (hex40 or base32-32) and `.torrent` bencode validation with 10 MB upload cap.
- Path traversal sanitization (`path.resolve` containment checks) for all file downloads, save paths, and cache cleanup.
- No shell execution (`execFile`/`spawn` with argument arrays only, never `exec` with string interpolation).
- Zero silent external requests (no automatic OpenSubtitles/TMDB calls unless explicitly enabled by user).

---

## 9. Phased Implementation Plan

- **Phase 1:** Workspace monorepo setup (`server/` + `web/`), TypeScript config, Fastify server, SQLite schema & migrations, OpenAPI, structured Pino logging, single-command dev runner.
- **Phase 2:** `ITorrentEngine` + `WebTorrentAdapter`, magnet & `.torrent` ingestion, metadata retrieval, file tree classification, session persistence & recovery, WebSocket broadcaster.
- **Phase 3:** Piece-prioritized HTTP `GET`/`HEAD` Range streaming engine, trailing-atom prioritization, seek cancellation, buffer health & performance telemetry.
- **Phase 4:** FFprobe media inspection, FFmpeg on-demand HLS transcoding (`h264_videotoolbox`/`libx264`), embedded & external `.srt`/`.vtt`/`.ass` subtitle pipeline, multi-audio track selection.
- **Phase 5:** Cinema-grade React video player (native + HLS.js), keyboard shortcuts, buffer/download HUD, subtitle/audio/quality menus, playback error recovery.
- **Phase 6:** Media library, watch history, resume-playback persistence, download manager with disk space checks, settings & storage cleanup.
- **Phase 7:** Premium Apple-inspired UI polish, Framer Motion transitions, dark/light themes, responsive layouts.
- **Phase 8–9:** Automated unit/integration tests (including real Sintel/public-domain torrent streaming verification), performance benchmarks (`docs/PERFORMANCE_BENCHMARKS.md`), and `docs/FINAL_ENGINEERING_REPORT.md`.
