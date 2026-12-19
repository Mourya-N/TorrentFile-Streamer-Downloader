# Veloce Turbo Stage 12 — Real-World & Shaped Network Benchmarks

**Hardware:** Apple MacBook Air M4 (10-core CPU, 16 GB unified memory, ARM64 macOS)  
**Test Media:** `15.16 MB` synthetic 720p H.264/AAC MP4 (`~6 Mbps` bitrate)  
**Shaping Method:** `WebTorrent` `uploadLimit` (`speed-limiter` `ThrottleGroup`) on local seeder (`127.0.0.1`)

---

## 1. Bandwidth-Shaped Streaming Matrix (Workstream B)

| Scenario | Metadata (ms) | TTFB (ms) | 2 MB Read (ms) | Throughput (Mbps) | Fwd Seek 8 MB (ms) | Bwd Seek 1 MB (ms) | Buffer State | Buffer (s) | RSS (MB) | ELD p50 / p95 (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- | ---: | ---: | ---: |
| **1. Unrestricted Loopback** | 141 | 18 | 100 | 167.77 | 86 | 6 | `READY` | 4.62 | 229.5 | 10.22 / 12.08 |
| **2. 25 Mbps** | 140 | 11 | 484 | 34.66 | 520 | 4 | `DEGRADED` | 1.75 | 239.1 | 10.22 / 11.10 |
| **3. 10 Mbps** | 137 | 9 | 1505 | 11.15 | 941 | 4 | `STARVING` | 1.44 | 232.9 | 10.32 / 11.50 |
| **4. 5 Mbps** | 138 | 8 | 3198 | 5.25 | 758 | 1 | `STARVING` | 0.97 | 237.1 | 10.45 / 11.40 |
| **5. 2 Mbps** | 128 | 136 | 8138 | 2.06 | 1375 | 3 | `STARVING` | 0.88 | 240.1 | 10.76 / 11.34 |

### Shaping Limitations Documented
- **High Latency (`120 ms` RTT):** A user-space per-chunk `setTimeout` TCP proxy caused chunk reordering and timed out metadata (`20,006 ms`); kernel-level `dnctl`/`pfctl` `dummynet` shaping requires `root` (`sudo`) and was not executed.
- **Packet Loss:** Kernel `dnctl` packet-loss (`plr`) injection was not executed without `root` privileges.

---

## 2. M4 Hardware Transcoding Benchmark (Workstream F)

15-second 720p H.264 MP4 transcode on Apple M4 (`ffmpeg 9.0.2`):
- **`h264_videotoolbox` (`-b:v 6000k`):** `1,261 ms`
- **`libx264` (`-preset veryfast -crf 20`):** `587 ms` (**2.15x faster** for short 720p clips due to VideoToolbox hardware session setup overhead).

---

## 3. Post-Fix E2E Verification (`e2e-local-swarm.mts`, `task-533`)
- **Metadata:** `164 ms` | **TTFB:** `18 ms` | **6 MB Read:** `301 ms` (`19.93 MB/s`)
- **Forward Seek (10 MB):** `9 ms` | **Backward Seek (2 MB):** `4 ms`
- **Adaptive Buffer:** `READY` (`7.51s`, `11.27 MB` ahead, EMA `9.94 MB/s`, `0` underruns)
- **Persistent Save:** `completed` in SQLite, byte-for-byte identical to source (`15,159,124` bytes).
