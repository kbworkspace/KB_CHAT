# Kronizen database design — right store per job (Phase 38)

Polyglot persistence, honestly sized: Kronizen today is a single Render web
service with one Postgres database (SQLite locally/in tests) and a small
early user base. One well-indexed Postgres does almost every job at this
scale. Each extra store below is **optional and off by default** — it turns
on by setting one env var when a real threshold is crossed, at zero cost
until then. Nothing here requires a paid plan.

## Job → store, now and later

| Job | Now (live) | Later, when triggered | Trigger / threshold |
|---|---|---|---|
| Users, chats, messages, channels, communities, polls, status, calls metadata | Postgres (SQLite local) — system of record | Same Postgres, bigger plan / read replica | DB CPU or storage pressure; replica only when reads clearly dominate and lag is acceptable for chat lists (never for message send) |
| Rate limiting | In-memory sliding window (`app/database/cache.py`) | Redis sorted sets, same code path | Running **>1 web instance** (per-instance limits stop being global), or abuse traffic. Set `REDIS_URL` (free Upstash tier is enough to start) |
| Presence (online/last-seen) | `users.is_online`/`last_seen` in Postgres + in-process WebSocket manager | Redis TTL heartbeat keys (`presence_heartbeat` in cache.py) | >1 instance (a user connected to instance A must look online on B), or presence writes start contending with message writes |
| Cache (hot read data) | None needed; DB queries are indexed | Redis via `cache_get/set` in cache.py | A measured hot query (slow-log) that an index cannot fix, e.g. leaderboard/channel discovery at thousands of DAU |
| Message / user / channel-post search | Postgres `tsvector` GIN indexes OR-ed with substring `ILIKE` (`app/database/search.py`); SQLite = ILIKE only | Elasticsearch / OpenSearch **only if** ranking, typo tolerance, or faceting becomes a product need | Search p95 stays slow after FTS, or millions of messages **and** users complain search quality — not before. FTS handles far more than current scale |
| AI memory / semantic search | SQLite code-index vector store (existing); `ai_memories` table created **only if** pgvector extension is available, no rows written | pgvector in the same Postgres (HNSW index ready in `polyglot.ai_memory_ddl`) | A real semantic embedding provider is configured. Current hash embeddings are **not** semantic and are never stored as memory. A separate vector DB (Qdrant etc.) only if vectors outgrow Postgres (millions of rows / heavy ANN load) |
| Message history at huge scale | Postgres, `messages(conversation_id, id/created_at)` indexes | Partition `messages` by time/conversation first; Cassandra/Scylla only as a last resort | Tens of millions of messages **and** write throughput saturating one Postgres despite partitioning. Cassandra trades away joins/transactions chat features rely on — expect a major rewrite, not a config change |
| Media files | Cloudinary (persistent) + local uploads cache | Same; object storage (S3/R2) if Cloudinary limits bite | Storage/bandwidth quota, not database pressure |
| Push tokens, sessions, verification codes | Postgres tables (indexed) | Redis with TTL for codes/sessions if write churn grows | Measured write contention; correctness (revocation) must stay DB-backed |

## What Phase 38 actually changed

- **Redis-optional layer** (`backend/app/database/cache.py`): cache,
  presence heartbeat, and sliding-window rate limiting behind one
  abstraction. `REDIS_URL` unset/unreachable/package missing → in-memory,
  behaviour identical to before, never a crash (30s retry cooldown).
  Wired into the real rate-limit middleware in `app/main.py`.
- **Full-text search** (`backend/app/database/search.py` +
  `polyglot.FTS_INDEXES`): GIN `tsvector('simple', …)` indexes on
  `messages.content`, `users(username, display_name)`,
  `channel_posts.content`, `channels(name, description)`. Queries keep the
  old substring `ILIKE` (partial words/handles/Hindi and other scripts keep working)
  and OR the FTS match on Postgres. `'simple'` = no English stemming
  assumptions. Kill switch: `SEARCH_FTS_ENABLED=false`.
- **Hot-path indexes** (`polyglot.HOT_INDEXES`): conversation list order,
  member/follow reverse lookups, message search order + sender history,
  attachment media tabs, channel/status reaction grouping, channel feed
  paging, notification settings + unread security alerts (there is no
  notifications table), saved ordering, due scheduled messages, agent
  history, polls. Already-existing indexes (e.g.
  `messages(conversation_id, created_at/id)`, `message_reactions(message_id)`)
  were audited and **not** duplicated.
- **Guarded migrations**: every index is `CREATE INDEX IF NOT EXISTS`,
  dialect-checked, table/column-checked, fail-soft per statement, and
  `CONCURRENTLY` (online, no write lock) on Postgres. Safe on every boot.
- **Connection pooling**: `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` /
  `DB_POOL_TIMEOUT` / `DB_POOL_RECYCLE` / `DB_POOL_PRE_PING` env-tunable;
  SQLite ignores sizing. Defaults unchanged (10/20/30s/3600s/pre-ping on).
  Note: pool_size + max_overflow per instance must stay under the Postgres
  plan's connection limit — lower them before adding instances.
- **pgvector-ready AI memory** (`app/models/ai_memory.py`, own declarative
  base so `create_tables()` never creates it): `ai_memories` with
  `vector(AI_MEMORY_EMBEDDING_DIM)` + HNSW cosine index is created only
  when the `vector` extension is actually available; otherwise an honest
  no-op. No embeddings are written yet.

## Zero-cost path from here

1. **Now:** do nothing. Postgres FTS + indexes + in-memory limits = ₹0.
2. **Second instance or real abuse:** create a free Upstash Redis, set
   `REDIS_URL` in Render. No code change; verify `[cache] Redis connected`
   in logs. Free tiers have request caps — rate-limit keys are small, but
   watch usage before moving presence heartbeats there.
3. **AI memory feature:** check whether the Postgres host offers pgvector
   (Neon/Supabase free tiers do; Render Postgres availability varies by
   plan). If yes, the table appears on next boot; wire a real embedding
   provider before writing any row.
4. **Search quality complaints:** tune FTS first (ranking with `ts_rank`,
   `pg_trgm` for typos — both free, in Postgres) before considering
   Elasticsearch, which is the first item on this page that really costs
   money/effort to run well.
5. **Cassandra:** not on the roadmap. Partition Postgres first; revisit
   only with measured write saturation at a scale Kronizen is nowhere
   near today.

## Honest limits

- Redis code is exercised against the in-memory fallback in tests; it has
  not run against a live Redis in production (none is configured).
- FTS/pgvector DDL is Postgres-only and is verified by construction +
  SQLite guard tests locally, not against the live Render database.
- `CREATE INDEX CONCURRENTLY IF NOT EXISTS` skips an index left invalid by
  an interrupted build; if an index is ever suspected invalid, drop and
  recreate it manually.
