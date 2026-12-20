# Veloce Turbo Stage 13 — Apple Silicon M4 Transcoding Benchmarks (Phase 5)

**Hardware:** Apple MacBook Air M4 (10-core CPU, 16 GB unified memory, ARM64 macOS)  
**FFmpeg:** `9.0.2` (`h264_videotoolbox`, `libx264 -preset veryfast -crf 20`, `-c:v copy` remux)  
**Input Clips:** 3-second (`90` frames @ `30 fps`) synthetic H.264 MP4s at 720p, 1080p, and 4K.

---

## Measured Results (`stage13-suite.mts`, `task-692`)

| Resolution | Input Size | Remux (`-c:v copy`) | `h264_videotoolbox` Time / FPS / Size | `libx264 veryfast` Time / FPS / Size |
| :--- | ---: | ---: | ---: | ---: |
| **720p** (`1280x720`) | `1.15 MB` | `32 ms` | `344 ms` / `261.6 fps` / `0.94 MB` | `137 ms` / `656.9 fps` / `1.16 MB` |
| **1080p** (`1920x1080`) | `2.27 MB` | `25 ms` | `542 ms` / `166.1 fps` / `1.86 MB` | `358 ms` / `251.4 fps` / `2.21 MB` |
| **4K** (`3840x2160`) | `5.47 MB` | `44 ms` | `1,668 ms` / `54.0 fps` / `4.56 MB` | `882 ms` / `102.0 fps` / `5.32 MB` |

---

## Engineering Conclusions
1. **Direct Play & Remux (`25–44 ms`)** are orders of magnitude faster than any re-encode and preserve 100% original video quality.
2. **Short-Clip Startup Latency:** `libx264 -preset veryfast` is `1.5x–2.5x` faster than `h264_videotoolbox` on short clips due to VideoToolbox hardware session initialization overhead, while `h264_videotoolbox` produces ~15–18% smaller output at target bitrates and offloads sustained CPU load on longer streams.
3. **Policy Preserved:** Veloce uses Direct Play first, Lossless Remux (`-c:v copy`) second, and transcoding only for legacy non-browser codecs (preserving source resolution by default).
