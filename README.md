# Veloce — Local Torrent Streaming & Downloading Platform

Veloce is a locally hosted, Webtor-inspired BitTorrent streaming and downloading application built with **Node.js, TypeScript, Fastify, WebTorrent, FFmpeg, SQLite, and React**.

Paste a magnet link, enter an infohash, or drop a `.torrent` file to browse torrent contents, start video playback before the download completes, switch audio tracks and subtitles, and manage persistent downloads locally on `127.0.0.1`.

---

## Core Capabilities

- **Torrent Ingestion & Peer Discovery:** Supports magnet URIs, 40-char hex / 32-char base32 infohashes, and `.torrent` file uploads (drag-and-drop, 10 MB limit) with duplicate session prevention, `45s` metadata timeout, DHT, PEX, LSD, and TCP/uTP/WebRTC peer connections (`webtorrent@3.0.21`).
- **Playback-Aware Streaming Engine:**
  - HTTP `GET` and `HEAD` `206 Partial Content` byte-range streaming (`416` on out-of-bounds ranges) with multi-file offset mapping.
  - `AdaptiveBufferEngine` tracks real buffer duration in seconds (`INITIALIZING`, `BUFFERING`, `READY`, `HEALTHY`, `DEGRADED`, `STARVING`, `RECOVERING`, `COMPLETED`) using `ffprobe` bitrate and moving-average download throughput.
  - Dynamic critical (`2–16 MB`) and look-ahead (`12–96 MB`) piece windows, concurrent HTTP reader isolation, and safe behind-the-playhead deselection (`8 MB` rewind window).
- **Media Compatibility & Track Switching:**
  - Native HTML5 **Direct Play** for MP4, WebM, MOV, and M4V.
  - **Lossless Video-Copy Remuxing** (`-c:v copy -tag:v hvc1 -c:a aac`) for MKV/HEVC/EAC3 streams, plus VideoToolbox (`h264_videotoolbox`) / `libx264` transcode fallback for legacy codecs without default downscaling.
  - Automatic `ffprobe` audio & subtitle track detection with dropdown selectors, WebVTT extraction for embedded/sidecar `.srt`/`.vtt`/`.ass` subtitles, and local `.srt`/`.vtt` upload.
- **Persistent Download Manager & Cache Governance:**
  - Individual file save jobs persisted in SQLite (`downloads` table) with duplicate-save prevention, `downloadsDir` containment, disk-space validation (`100 MB` safety margin), byte-for-byte size integrity verification, real-time speed/ETA, `download:progress` WebSocket events, and pause/resume/cancel/remove controls.
  - LRU `CacheManager` enforcing `maxCacheSizeBytes` (`20 GB` default) while protecting active torrent sessions, paused `downloads` jobs, and user-owned `downloadsDir` files.
- **Local Library, History & Live Settings:**
  - SQLite WAL persistence for favorites, watch history, and automatic resume positions.
  - Editable **Settings** UI applied live to runtime `AppConfig`, and an expandable **Diagnostics** drawer (connected peers, verified piece bitfield, buffer seconds, event-loop `p95`, cache usage, and active FFmpeg jobs).
- **Localhost Security:** Binds to `127.0.0.1` by default, enforces `Host` header validation against DNS rebinding (`403`), validates magnet/infohash inputs and filesystem paths (`safeResolveWithin`), restricts CORS to `127.0.0.1`/`localhost`, and rejects cross-origin mutating requests (`403`).

---

## Project Structure

```text
├── package.json                 # npm workspaces root (dev, build, start, test)
├── server/                      # @streamtor/server (Fastify 5 + TypeScript)
│   └── src/
│       ├── index.ts             # Server entrypoint & graceful shutdown
│       ├── app.ts               # Fastify, CORS/CSRF guard, Swagger, WS, static UI
│       ├── config.ts            # Runtime defaults & environment overrides
│       ├── db/database.ts       # SQLite (better-sqlite3, WAL mode) migrations
│       ├── torrent/             # WebTorrentAdapter (ITorrentEngine) & SessionManager
│       ├── streaming/           # StreamingEngine & AdaptiveBufferEngine
│       ├── media/               # MediaPipeline (ffprobe, remux/transcode, WebVTT)
│       ├── downloads/           # DownloadManager (persistent jobs & disk checks)
│       ├── cache/               # CacheManager (LRU eviction & active protection)
│       ├── routes/              # /api/v1/torrents/* & /api/v1/library|history|downloads|settings|metrics
│       ├── metrics/             # MetricsCollector (RSS, heap, event-loop delay, latencies)
│       ├── ws/                  # WsHub (/ws real-time events)
│       └── __tests__/           # Unit/API tests & local seeder-leecher E2E suite
├── web/                         # @streamtor/web (React 18 + Vite + Tailwind CSS)
│   └── src/
│       ├── App.tsx              # 6 views: Home, Stream, Library, Downloads, History, Settings
│       ├── components/          # VideoPlayer, TorrentExplorer, DiagnosticsDrawer
│       ├── hooks/               # useWebSocketEvents
│       └── lib/                 # Typed REST client & formatters
└── docs/                        # Architecture, root-cause, benchmarks & audit reports
```

---

## Prerequisites & Setup

- **Node.js** `20+` and **npm** `10+`
- **FFmpeg & FFprobe** installed on `PATH` (e.g., `brew install ffmpeg` on macOS)

```bash
# Install dependencies (includes postinstall cleanup of fs-native-extensions for macOS ARM64 stability)
npm install

# Development mode (API on 127.0.0.1:4000 + Vite UI on 127.0.0.1:5173)
npm run dev

# Production build & single-server start (serves API + UI on http://127.0.0.1:4000)
npm run build
npm start
```

- **Web App:** `http://127.0.0.1:4000` (or `http://localhost:5173` during `npm run dev`)
- **OpenAPI / Swagger UI:** `http://127.0.0.1:4000/docs`

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `4000` | HTTP & WebSocket port on `127.0.0.1` |
| `DATA_DIR` | `../data` | Base directory for SQLite DB and cache |
| `DOWNLOADS_DIR` | `~/Downloads/Veloce` | Destination for saved file downloads |
| `CACHE_DIR` | `<DATA_DIR>/cache` | Torrent piece cache directory |
| `DB_PATH` | `<DATA_DIR>/veloce.db` | SQLite database file path |
| `FFMPEG_PATH` | `ffmpeg` | Path to FFmpeg binary |
| `FFPROBE_PATH` | `ffprobe` | Path to FFprobe binary |
| `LOG_LEVEL` | `info` | Pino log level |

---

## Player Keyboard Shortcuts

- `Space` / `K` — Play / Pause
- `J` / `ArrowLeft` — Seek backward 10s
- `L` / `ArrowRight` — Seek forward 10s
- `M` — Toggle mute
- `F` — Toggle fullscreen

---

## API Overview (`/api/v1`)

- **Torrents:** `POST /torrents`, `POST /torrents/upload`, `GET /torrents`, `GET /torrents/:id`, `GET /torrents/:id/files`, `POST /torrents/:id/select`, `POST /torrents/:id/pause`, `POST /torrents/:id/resume`, `DELETE /torrents/:id`, `GET /torrents/:id/stats`
- **Streaming & Media:** `GET|HEAD /torrents/:id/stream/:fileId`, `GET /torrents/:id/probe/:fileId`, `GET /torrents/:id/remux/:fileId`, `GET /torrents/:id/subtitles/:fileId`, `POST /torrents/:id/playback-state`, `GET /torrents/:id/download/:fileId`, `POST /torrents/:id/save/:fileId`
- **Library, Downloads & System:** `GET|POST|DELETE /library*`, `GET|POST|DELETE /history*`, `GET /downloads`, `POST /downloads/:id/{pause,resume,cancel}`, `DELETE /downloads/:id`, `GET|PATCH /settings`, `POST /settings/cleanup-cache`, `GET /metrics`, `WS /ws`

---

## Testing & Measured Benchmarks

```bash
# Run backend (10/10) and frontend (2/2) test suites
npm test

# Run local loopback seeder-leecher E2E integration suite & benchmark
npx --workspace=server tsx src/__tests__/e2e-local-swarm.mts

# Run Stage 13 real Chromium playback suite (H.264, HEVC, MKV remux, AVI transcode)
npx --workspace=server tsx src/__tests__/stage13-browser-playback.mts

# Run Stage 13 peer recovery, concurrency, M4 transcode, and cache/integrity suite
npx --workspace=server tsx src/__tests__/stage13-suite.mts
```

Measured on Apple MacBook Air M4 (`15.16 MB` synthetic 720p H.264/AAC MP4 over local `127.0.0.1` WebTorrent seeder–leecher):

| Metric | Measured Result |
| :--- | :--- |
| **Metadata Retrieval** | `410 ms` |
| **Time to First Byte (64 KB `206`)** | `31 ms` |
| **Sequential 6 MB Read** | `295 ms` (`20.34 MB/s`) |
| **Forward Seek (10 MB offset)** | `8 ms` |
| **Backward Seek (2 MB offset)** | `4 ms` |
| **V8 Heap / Process RSS** | `28.8 MB` / `297.0 MB` |

Real Chromium (`playwright-core`) playback & Stage 13 certification highlights:

| Test Case | Measured Result |
| :--- | :--- |
| **H.264/AAC MP4 (Direct Play)** | First frame `198 ms`, `readyState: 4`, `47 ms` fwd / `18 ms` bwd seek |
| **HEVC/AAC MP4 (Direct Play)** | First frame `303 ms`, `readyState: 4`, `0` errors |
| **MKV H.264/AC3 (Lossless Remux)** | First frame `121 ms`, `readyState: 4`, `0` errors |
| **AVI MPEG4/MP3 (Transcode Fallback)** | First frame `222 ms`, `readyState: 4`, `0` errors |
| **Peer Drop & Reconnect Recovery** | `1,048,576` bytes recovered in `112 ms` at `18.2%` progress |
| **Stream + 3 Background Downloads** | `21.86 MB/s` primary stream, background throttling verified |

---

## Documentation

- [Technical Analysis & Architecture](docs/WEBTOR_TECHNICAL_ANALYSIS.md)
- [Performance Root-Cause Analysis](docs/VELOCE_PERFORMANCE_ROOT_CAUSE.md)
- [Veloce Turbo Benchmarks](docs/VELOCE_TURBO_BENCHMARKS.md)
- [Veloce Turbo Engineering Report](docs/VELOCE_TURBO_ENGINEERING_REPORT.md)
- [Project Status Audit](docs/CURRENT_PROJECT_STATUS_AUDIT.md)
- [Stage 12 Independent Architecture Audit](docs/VELOCE_STAGE12_INDEPENDENT_AUDIT.md)
- [Stage 12 Shaped-Network Benchmarks](docs/VELOCE_STAGE12_REAL_WORLD_BENCHMARKS.md)
- [Stage 12 Reliability & Acceptance Report](docs/VELOCE_STAGE12_RELIABILITY_REPORT.md)
- [Stage 12 Security Audit](docs/VELOCE_STAGE12_SECURITY_AUDIT.md)
- [Stage 13 Real Browser Playback Report](docs/VELOCE_STAGE13_BROWSER_PLAYBACK.md)
- [Stage 13 Swarm Resilience & Concurrency](docs/VELOCE_STAGE13_SWARM_RESILIENCE.md)
- [Stage 13 Long-Duration Stability & Integrity](docs/VELOCE_STAGE13_LONG_DURATION_STABILITY.md)
- [Stage 13 M4 Transcoding Benchmarks](docs/VELOCE_STAGE13_TRANSCODING_BENCHMARKS.md)
- [Stage 13 Final Certification Report](docs/VELOCE_STAGE13_FINAL_CERTIFICATION.md)
