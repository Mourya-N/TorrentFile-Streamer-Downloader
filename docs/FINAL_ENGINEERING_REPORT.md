# Final Engineering Report — Veloce Local Torrent Streaming Platform

## 1. Executive Summary
Veloce is a locally hosted, Webtor-class torrent-to-streaming web application built for Apple Silicon macOS (`127.0.0.1` binding by default). It ingests magnet links, infohashes, and `.torrent` files, browses torrent contents, prioritizes pieces for immediate playback before full download completion, serves HTTP `GET`/`HEAD` `206 Partial Content` streams, probes and transcodes incompatible media via FFmpeg (`h264_videotoolbox` / `libx264`), and persists library, watch history, resume positions, and settings in SQLite.

## 2. Implemented Architecture & Features
- **Phase 0 (Research & Architecture):** [WEBTOR_TECHNICAL_ANALYSIS.md](file:///Users/mouuuryan/Desktop/self-hosted/docs/WEBTOR_TECHNICAL_ANALYSIS.md)
- **Backend (`server/`):**
  - Fastify v5 REST API (`/api/v1/*`) + OpenAPI/Swagger UI (`/docs`) + WebSocket hub (`/ws`).
  - Pluggable `ITorrentEngine` interface implemented by `WebTorrentAdapter` (`webtorrent@3.0.21` with TCP/uTP/DHT/PEX/trackers).
  - `StreamingEngine` with strict `Range` parsing (`206`/`416`), critical piece prioritization, look-ahead windowing, trailing-atom prioritization for MP4/MKV, and immediate stream teardown on client abort/seek.
  - `MediaPipeline` using `ffprobe` for container/codec/track inspection, `ffmpeg` for on-demand HLS transcoding (with `h264_videotoolbox` hardware acceleration on macOS ARM64), and WebVTT extraction for embedded/sidecar `.srt`/`.vtt`/`.ass` subtitles.
  - SQLite (`better-sqlite3` in WAL mode) for torrents, files, watch history, favorites, downloads, and settings.
- **Frontend (`web/`):**
  - React 18 + TypeScript + Vite + Tailwind CSS + Framer Motion + HLS.js.
  - 6 views: **Home** (magnet/infohash input, `.torrent` upload, drag-and-drop, Continue Watching, Active Torrents), **Stream** (cinema `VideoPlayer` with Direct Play & HLS fallback, keyboard shortcuts, subtitles, audio tracks, `TorrentExplorer`, expandable `DiagnosticsDrawer`), **Library**, **Downloads**, **History**, and **Settings**.

## 3. Automated Test & Verification Results
- **Backend Test Suite (`npm run test --workspace=server`):** 9/9 tests passed (`Security & Validation`, `HTTP Range Parser`, `Fastify API & Streaming Integration` including `HEAD`, `206` partial content, mid-stream seek critical prioritization, `416` out-of-bounds, and SQLite watch history persistence).
- **Frontend Test Suite (`npm run test --workspace=web`):** 2/2 tests passed (`Formatting utilities`, `App UI` magnet validation and navigation).
- **Live BitTorrent E2E Benchmark (`live-benchmark.ts` on *Sintel*):** Passed in 23s; streamed `Sintel.mp4` (`206 Partial Content`) at `0.177%` torrent completion, verified mid-stream seek at 10 MB offset, and probed tracks over HTTP Range.
- **Production Build (`npm run build`):** Both `@streamtor/server` and `@streamtor/web` compiled cleanly with zero TypeScript errors.

## 4. Known Limitations & Engineering Notes
1. **`fs-native-extensions` on Darwin 27.3 ARM64:** The optional `fs-native-extensions` prebuild segfaults on Node 20 / Darwin 27.3 ARM64. A `postinstall` script removes it so `random-access-file` cleanly uses standard Node `fs`.
2. **Swarm-Dependent Speed:** Streaming startup and seek latency depend on live peer availability and upload capacity; torrents with 0 seeders will time out after 45s with a descriptive error.
3. **Engine Warnings:** `webtorrent@3.0.21` declares `engines.node >= 22`, though it passes all unit and live Sintel streaming tests on Node `v20.19.6`.

## 5. Startup & Usage Instructions
```bash
# Development mode (runs Fastify API on :4000 and Vite UI on :5173)
npm run dev

# Production build & single-server start (serves API + UI on http://127.0.0.1:4000)
npm run build
npm start

# Run automated tests
npm test
```
Open `http://localhost:5173` (dev) or `http://127.0.0.1:4000` (production) and `http://127.0.0.1:4000/docs` for OpenAPI documentation.
