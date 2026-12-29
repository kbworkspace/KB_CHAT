# Kronizen scale-ready checklist (Phase 47)

The reel's 10 things before launch, checked against Kronizen. Status is
honest: "done" = in code and tested, "partial" = works at current scale
with a named trigger to upgrade, "manual" = dashboard step only Krishna
can do.

| # | Check | Status |
|---|-------|--------|
| 1 | Auth/session | Done: sid-bound JWT + refresh rotation, revocation on logout/password reset, Google OAuth, passkeys, verification codes with expiry/purge |
| 2 | Rate limits | Done: per-user buckets when authenticated (Phase 47 — per-IP punished shared Wi-Fi/NAT), per-IP for auth, WS send limiter, AI/upload caps, Redis-shared when REDIS_URL set |
| 3 | DB indexes/pool/N+1 | Done: hot indexes + FTS (Phase 38), N+1 killed (42/46), pool size/timeout/recycle env-tunable, warm send = 3 statements |
| 4 | Caching | Done: Redis-optional layer with in-memory fallback, panel/prefetch caches, immutable hashed assets, private no-store API |
| 5 | WebSocket scaling/presence | Partial: socket cap per user, typing coalescing, send limiter, 60s idle close. Presence/fan-out are single-process — >1 instance needs Redis pub/sub (trigger: second instance) |
| 6 | Upload limits/storage | Done: Phase 47 capped streaming reads (abort over cap, no whole-file memory load), type/executable checks, Cloudinary persistent storage, local disk is cache only |
| 7 | Error handling | Done: Phase 47 sanitized 500s with request_id matching server log; plain-language client errors; idempotent sends with retry queue |
| 8 | Logging/monitoring/health | Done: slow-request log (>500ms, no query/body), X-Response-Time, /api/health (cheap), /api/health/ready (DB + pool, Phase 47), Sentry when DSN set |
| 9 | Backup/export | Partial: per-user export/restore in app. Database backup is a dashboard step (below) — no automated DB backup in code |
| 10 | Security headers/secrets | Done: CSP/HSTS/nosniff/frame-deny/permissions-policy, docs+schema off in production (Phase 47), 1MB JSON body cap, secrets dashboard-managed. Manual: JWT_SECRET must be set strong in Render (boot warns if default) |

## Backup / restore (manual, zero cost)

1. Render dashboard → your Postgres → check the region matches the web
   service region (mismatch = every query pays cross-region latency).
2. Free Postgres has limited/no point-in-time recovery. Weekly manual
   safety: `pg_dump "$DATABASE_URL" > kronizen-YYYY-MM-DD.sql` from any
   machine, keep the file somewhere private. Never commit it.
3. Restore drill once: create a scratch DB, `psql "$SCRATCH_URL" < dump`,
   point a local run at it, confirm login + chats load.
4. Media lives on Cloudinary, not the DB — a DB restore does not need
   file restore. Local `uploads/` on Render is ephemeral cache.

## Honest capacity on Render free

- 1,000 concurrent users will NOT run well on one free instance:
  ~0.1 CPU class, 512MB RAM, cold wake ~1 minute after idle, single
  process for WebSockets/presence, DB pool of 5.
- What the code now guarantees: no per-IP false 429s, no memory blow-up
  from uploads/bodies, idempotent sends, bounded queries per action.
- Upgrade path when users actually arrive (in order): co-locate DB +
  web region → set REDIS_URL (free Upstash) → paid instance (no cold
  wake, more CPU/RAM) → second instance + Redis pub/sub for WS.
- Load test locally: `python scripts/loadtest.py --users 50`
  (in-process SQLite; compares code changes, not production capacity).
