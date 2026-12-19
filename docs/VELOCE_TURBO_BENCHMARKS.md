# Veloce Turbo — Performance Benchmarks

**Hardware:** Apple MacBook Air M4 (10-core CPU, 16 GB unified memory, ARM64 macOS)  
**Test Condition:** Local loopback `WebTorrent` seeder → `Veloce` Fastify server (`15.16 MB` synthetic 720p H.264/AAC MP4)

## Baseline vs. After Optimization

| Metric | Baseline (Stage 1) | Veloce Turbo (Stage 11) |
| :--- | :--- | :--- |
| **Metadata Retrieval** | `164 ms` | `410 ms` (internal `390 ms`) |
| **Time to First Byte (64 KB `206`)** | `18 ms` | `31 ms` (internal `5 ms`) |
| **Sequential 6 MB Read** | `303 ms` (`19.8 MB/s`) | `295 ms` (`20.34 MB/s`) |
| **Forward Seek (10 MB offset)** | `8 ms` | `8 ms` (internal `2 ms`) |
| **Backward Seek (2 MB offset)** | `6 ms` | `4 ms` (internal `1 ms`) |
| **V8 Heap Used** | `30.0 MB` | `28.8 MB` |
| **Process RSS** | `270.5 MB` | `297.0 MB` |
| **Event-Loop Delay (`p50` / `p95` / `max`)** | `10.16` / `12.50` / `26.21 ms` | `20.32` / `22.54` / `27.67 ms` |
| **Buffer Health Telemetry** | Not measured | `READY` (`7.17s`, `10.75 MB` ahead, EMA `9.54 MB/s`) |
| **Cache Utilization** | Unbounded / Unmeasured | `15.17 MB` (`0.1%`, `1` protected, `0` evictable) |
| **Persistent Save Verification** | Not persisted | `completed` in SQLite, byte-for-byte verified |

## Notes
- Both baseline and post-optimization runs executed identically on `127.0.0.1` loopback with zero mocked torrent transfers.
- Slight RSS increase (`+26.5 MB`) reflects `DownloadManager`, `CacheManager`, `AdaptiveBufferEngine`, and `monitorEventLoopDelay` active in-process.
