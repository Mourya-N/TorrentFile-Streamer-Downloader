# Veloce Turbo Stage 13 — Swarm Resilience & Concurrency Report (Phases 2 & 4)

**Test Suite:** `server/src/__tests__/stage13-suite.mts` (`task-692`)

---

## 1. Peer Disconnection & Recovery (Phase 2)
Scenario: Local `WebTorrent` seeder (`port1: 63232`) seeds `p2_recovery.mp4` → Veloce ingests magnet (`201`) and streams `bytes=0-65535` → `seeder1` destroyed abruptly (`peersDuringOutage: 0`) → `seeder2` (`port2: 63236`) started with identical file & infoHash and reconnected → Veloce requests `bytes=4194304-5242879` (1 MB at 4 MB offset).

- **Peers During Outage:** `0`
- **Peers After Reconnect:** `1`
- **Recovered Bytes:** `1,048,576` (`HTTP 206`)
- **Recovery Time:** `112 ms`
- **Torrent Progress at Recovery:** `18.2%` (verified recovery before full completion)

---

## 2. Concurrent Playback & Background Downloads (Phase 4)
Scenario: 1 primary stream (`stream_primary.mp4`) + 3 concurrent background file saves (`bg_1.mp4`, `bg_2.mp4`, `bg_3.mp4`) running simultaneously against a local seeder:

- **4 MB Primary Stream Read Time:** `183 ms` (`21.86 MB/s`)
- **Background Throttling (`setStreamPriority(primary, true)`):**
  - `bg1PausedOnThrottle`: `true`
  - `primaryKeptActiveOnThrottle`: `true`
  - `bg1ResumedOnHealthy`: `true`

---

## 3. Conditions Not Automated in Stage 13
- Public DHT discovery delay, real-world tracker timeouts, and unequal multi-peer swarm choking were not simulated with separate external tracker/DHT daemons in this local suite.
