# Performance Benchmarks — Veloce Local Torrent Streaming Platform

## Test Environment
- **Hardware:** Apple MacBook Air M4 (ARM64 `RELEASE_ARM64_T8132`), 16 GB unified memory
- **OS:** macOS Darwin 27.3.0
- **Runtime:** Node.js `v20.19.6`, FFmpeg `9.0.2` (`h264_videotoolbox` / `libx264`), WebTorrent `3.0.21`
- **Test Media:** Public-domain Blender Open Movie *Sintel* (`infoHash: 08ada5a7a6183aae1e09d831df6748d566095a10`, `Sintel.mp4`, `129,241,752` bytes / `123.3 MB`)

## Measured Live BitTorrent Streaming Results

All values below were directly measured by executing `npx --workspace=server tsx src/__tests__/live-benchmark.ts` against the live BitTorrent swarm:

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| **API Server Startup** | `72 ms` | Fastify + SQLite WAL + WebTorrent init |
| **Time to Metadata** | `4,118 ms` | Magnet ingestion → file list (`3` peers connected) |
| **Time to First Playable Chunk** | `2,749 ms` | `GET /api/v1/torrents/:id/stream/0` (`Range: bytes=0-65535`, HTTP `206`) |
| **Torrent Progress at Playback Start** | `0.177%` | Streamed first 64 KB before full download completion |
| **Mid-Stream Seek (10 MB offset)** | `4,122 ms` | `Range: bytes=10485760-10551295`, HTTP `206` |
| **FFprobe Inspection over HTTP Range** | `7,519 ms` | Detected `h264` (`1024x436`), `aac` (6ch `eng`), `888.064 s`, `directPlaySupported: true` |
| **Process Memory (RSS / Heap)** | `194.9 MB` / `31.2 MB` | Measured after metadata, streaming, seek, and probe |
| **CPU Load Avg (1m)** | `4.82` | System-wide 1m load average during test |

## Observations & Constraints
- Transfer speed and seek latency depend on live swarm peer availability (`3` peers at `~65 KB/s` in this run).
- Trailing-atom prioritization (last 2 MB of MP4/MKV on initial stream open) allows `ffprobe` and HTML5 `<video>` to resolve container duration and seek tables over HTTP `206` without downloading the full file.
