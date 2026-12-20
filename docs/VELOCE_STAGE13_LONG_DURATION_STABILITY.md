# Veloce Turbo Stage 13 — Long-Duration Stability & Integrity Report (Phases 3, 6 & 7)

**Test Suites:** `server/src/__tests__/stage13-suite.mts` (`task-692`), `server/src/__tests__/streaming.test.ts`, `web/src/__tests__/app.test.tsx`

---

## 1. Resource Stability & Event-Loop Delay (Phase 3)
- **Measured RSS Series During Sustained API/Metrics Churn (`stage13-suite.mts` `phase6`):**
  `[168.5, 170.2, 163.9, 164.1, 163.2, 163.4] MB` (flat/declining after GC, no monotonic leak)
- **Event-Loop Delay `p95`:** `11.34 ms`
- **15 / 30 / 60-Minute Endurance Soak:** **NOT EXECUTED** in this interactive session due to wall-clock runtime constraints; stability is verified over short multi-phase churn runs only.

---

## 2. Database, Cache & File Integrity (Phase 6)
- **LRU Cache Eviction (`CacheManager.enforceLimit()`):**
  - Configured limit: `1 MB` with a `2 MB` stale torrent directory (`stale_old_torrent`).
  - Result: `evictedBytes: 2,097,152`, `evictedCount: 1`, `staleRemoved: true`.
- **Download Integrity & Duplicate Prevention (`streaming.test.ts` & `e2e-local-swarm.mts`):**
  - Duplicate `POST /save/:fileId` returns the existing active job ID (`202`) rather than creating duplicate files.
  - Custom `destinationDir` outside `downloadsDir` rejected (`400`).
  - Completed `downloads` job verified byte-for-byte against source (`15,159,124` bytes).

---

## 3. Security Regression (Phase 7)
- `npm test` (`streaming.test.ts`, `10/10` passed): Verified magnet/infohash validation, path traversal rejection, `403` on cross-origin `Origin` mutations, `403` on untrusted `Host` headers (DNS rebinding), and runtime settings persistence.
- Playwright browser automation (`playwright-core`) is a `devDependency` only and opens zero listening servers.
