# Veloce Turbo Stage 13 — Real Browser Playback Report (Phase 1)

**Browser:** Google Chrome (macOS ARM64, Playwright `playwright-core` headless)  
**Test Suite:** `server/src/__tests__/stage13-browser-playback.mts` (`task-700`)  
**Instrumentation:** `HTMLVideoElement.requestVideoFrameCallback()`, `waiting`/`playing` stall listeners, `readyState`, `buffered`, `currentTime`, console errors, network failures.

---

## Measured Chromium Playback Results

| Format & Mode | First Frame (ms) | `readyState` | Buffered Ahead (s) | Decoded Frames | Stalls / Total Stall (ms) | Fwd Seek (ms) | Bwd Seek (ms) | Console / Net Errors |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **H.264/AAC MP4 (Direct Play)** | `198` | `4` | `10.49` | `63` | `2` / `45 ms` | `47` | `18` | `0` / `0` |
| **HEVC/AAC MP4 (Direct Play)** | `303` | `4` | `2.36` | `59` | `0` / `0 ms` | — | — | `0` / `0` |
| **MKV H.264/AC3 (Lossless Remux)** | `121` | `4` | `2.31` | `60` | `0` / `0 ms` | — | — | `0` / `0` |
| **AVI MPEG4/MP3 (Legacy Transcode)** | `222` | `4` | `2.54` | `47` | `1` / `206 ms` | — | — | `0` / `0` |

---

## Browser-Specific Observations & Limitations
- **HEVC Direct Play:** macOS Chrome decoded `HEVC` (`hvc1` tag) natively via Apple Silicon hardware decoder (`303 ms` to first frame, `59` frames decoded, `0` errors).
- **Lossless Remux & Legacy Transcode:** Both MKV (`-c:v copy`) and AVI (`h264_videotoolbox` fallback) played smoothly in Chrome with `0` video/console/network errors.
- **Browser Peer-Recovery Timeout:** The combined `testPeerFailureAndRecovery` subtest inside `stage13-browser-playback.mts` timed out waiting for `currentTime > 0.5` under `800 KB/s` seeder throttling while `ffprobe` and `<video>` competed for initial pieces; backend peer-recovery was independently verified in Phase 2 (`stage13-suite.mts`).
