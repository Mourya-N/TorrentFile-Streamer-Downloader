# Veloce Turbo Stage 12 — Security & Localhost Isolation Audit

**Date:** 2026-12-19  
**Scope:** Localhost binding, CORS, CSRF, DNS rebinding, path traversal, upload limits, FFmpeg execution, and error hygiene.

---

## Security Controls Verified

| Control | Implementation | Verification |
| :--- | :--- | :--- |
| **Loopback-Only Binding** | `config.host = '127.0.0.1'` (`config.ts`, `index.ts`) | Verified |
| **Host Header (DNS Rebinding)** | `onRequest` hook rejects non-`127.0.0.1`/`localhost` `Host` with `403` (`app.ts`) | Verified (`streaming.test.ts`) |
| **CORS Allowlist** | `TRUSTED_LOCAL_ORIGIN` regex `/^https?:\/\/(127\.0\.0\.1\|localhost)(:\d+)?$/` (`app.ts`) | Verified |
| **CSRF / Origin on Mutations** | `POST`/`PUT`/`PATCH`/`DELETE` reject untrusted `Origin` with `403` (`app.ts`) | Verified (`streaming.test.ts`) |
| **Missing Origin Behavior** | Allowed only when `Host` is `127.0.0.1` or `localhost` (supports local CLI/curl & `<video>`) | Verified |
| **Magnet / Infohash Validation** | `validateMagnetOrHash` enforces strict regex & `4096` char cap (`security.ts`) | Verified (`streaming.test.ts`) |
| **Upload Limits** | `.torrent` multipart upload capped at `10 MB` + `.torrent` extension check (`torrents.ts`) | Verified |
| **Path Traversal Protection** | `safeResolveWithin()` + `sanitizeFilename()` + `downloadsDir` containment in `DownloadManager` | Verified (`streaming.test.ts`) |
| **FFmpeg Shell Injection** | `execFile` / `spawn` with strict argument arrays only; zero shell interpolation (`MediaPipeline.ts`) | Verified |

## Residual Risk
- Local processes running on the same user account can call `http://127.0.0.1:4000` without `Origin` headers (standard for unauthenticated localhost-only desktop services).
