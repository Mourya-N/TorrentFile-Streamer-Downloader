# Veloce — Local Torrent Streaming & Downloading Platform

Veloce is a locally hosted, Webtor-inspired BitTorrent streaming and downloading application built with Node.js, TypeScript, Fastify, WebTorrent, FFmpeg, SQLite, and React.

Paste a magnet link, enter an infohash, or drop a `.torrent` file to browse contents, stream video before full download completion, switch audio tracks and subtitles, and manage persistent downloads locally on `127.0.0.1`.

---

## Key Features

- **Torrent Ingestion & Discovery:** Magnet URIs, 40-char/32-char infohashes, and `.torrent` file uploads (drag-and-drop supported) with duplicate prevention, `45s` metadata timeout, DHT, PEX, LSD, and TCP/uTP peer connections (`webtorrent@3.0.21`).
- **Playback-Aware Streaming Engine:**
  - HTTP `GET` & `HEAD` `206 Partial Content` byte-range streaming (`416` on out-of-bounds ranges).
  - Adaptive buffer controller (`AdaptiveBufferEngine`) tracking real buffer duration in seconds (`INITIALIZING`, `BUFFERING`, `READY`, `HEALTHY`, `DEGRADED`, `STARVING`, `RECOVERING`, `COMPLETED`) using `ffprobe` bitrate and moving-average download throughput.
  - Dynamic critical (`2–16 MB`) and look-ahead (`12–96 MB`) piece windows with safe behind-the-playhead deselection (`8 MB` rewind window) and concurrent reader isolation.
- **Media Compatibility & Subtitles:**
  - Native HTML5 Direct Play for MP4, WebM, MOV, and M4V.
  - Lossless video-copy fragmented MP4 remuxing (`-c:v copy -tag:v hvc1 -c:a aac`) for MKV/HEVC/EAC3 streams, plus VideoToolbox/libx264 transcoding fallback for legacy codecs without default downscaling.
  - Automatic `ffprobe` audio & subtitle track detection with dropdown selectors and WebVTT extraction for embedded/sidecar `.srt`/`.vtt`/`.ass` subtitles and local subtitle uploads.
- **Persistent Download Manager & Cache Governance:**
  - Individual file save jobs persisted in SQLite (`downloads` table) with disk-space validation, real-time speed/ETA, WebSocket progress events, and pause/resume/cancel/remove controls.
  - LRU cache governance (`maxCacheSizeBytes`) protecting active torrent sessions and completed user downloads.
- **Local Media Library, History & Live Settings:**
  - SQLite (WAL mode) persistence for favorites, watch history, and automatic resume positions.
  - Editable Settings UI applied live to runtime configuration, plus an expandable Diagnostics drawer (connected peers, verified piece bitfield, buffer seconds, event-loop `p95`, cache usage, and active FFmpeg jobs).
- **Localhost Security:** Binds to `127.0.0.1` by default, validates magnet/infohash inputs and filesystem paths (`safeResolveWithin`), restricts CORS to trusted `127.0.0.1`/`localhost` origins, and rejects cross-origin mutating requests (`403`).

---

## Tech Stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, Lucide React
- **Backend:** Node.js 20+, Fastify 5, TypeScript, WebSocket (`@fastify/websocket`), OpenAPI (`@fastify/swagger`), SQLite (`better-sqlite3`)
- **Torrent Engine:** `webtorrent@3.0.21` behind `ITorrentEngine`
- **Media Pipeline:** Native `ffmpeg` / `ffprobe` (Apple Silicon VideoToolbox supported)

---

## Prerequisites

- **Node.js** `20+` and **npm** `10+`
- **FFmpeg & FFprobe** installed on `PATH` (e.g., `brew install ffmpeg` on macOS)

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Development mode (API on 127.0.0.1:4000 + Vite UI on 127.0.0.1:5173)
npm run dev

# 3. Production build & single-server start (serves API + UI on http://127.0.0.1:4000)
npm run build
npm start
```

- **Web App:** `http://127.0.0.1:4000` (or `http://localhost:5173` in `npm run dev`)
- **OpenAPI / Swagger Docs:** `http://127.0.0.1:4000/docs`

---

## Testing & Verification

```bash
# Run backend (node:test) and frontend (vitest) test suites
npm test

# Run local seeder-leecher E2E integration suite & benchmark
npx --workspace=server tsx src/__tests__/e2e-local-swarm.mts
```

---

## Documentation

- [Technical Analysis & Architecture](docs/WEBTOR_TECHNICAL_ANALYSIS.md)
- [Performance Root-Cause Analysis](docs/VELOCE_PERFORMANCE_ROOT_CAUSE.md)
- [Veloce Turbo Benchmarks](docs/VELOCE_TURBO_BENCHMARKS.md)
- [Veloce Turbo Engineering Report](docs/VELOCE_TURBO_ENGINEERING_REPORT.md)
- [Project Status Audit](docs/CURRENT_PROJECT_STATUS_AUDIT.md)
