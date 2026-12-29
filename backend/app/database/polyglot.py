"""Phase 38: guarded, idempotent, dialect-checked index/FTS/vector DDL.

Called from create_tables() after tables/columns exist. Every statement is
fail-soft (logged, skipped) so boot never dies on a migration, and every
statement is ``IF NOT EXISTS`` so re-running is a no-op. On Postgres index
creation uses CONCURRENTLY (online, no write lock) on an AUTOCOMMIT
connection; on SQLite plain CREATE INDEX IF NOT EXISTS.

Audit note: messages(conversation_id, created_at/id), reactions(message_id)
and several others already existed — they are NOT duplicated here. There is
no notifications table; notification_settings + security_alerts (unread
alerts) are the notification-shaped hot paths.
"""

from sqlalchemy import inspect

from app.database.config import settings

# (index name, table, columns) — created only if table+columns exist.
HOT_INDEXES = [
    # Conversation list ordering + member reverse lookup
    ("ix_conversations_updated", "conversations", ("updated_at",)),
    ("ix_conv_member_user_conv", "conversation_members", ("user_id", "conversation_id")),
    # Message search order / sender history (memories, leaderboard)
    ("ix_messages_conv_deleted_created", "messages", ("conversation_id", "is_deleted", "created_at")),
    ("ix_messages_sender_created", "messages", ("sender_id", "created_at")),
    # Media tabs: attachments of a message filtered by type
    ("ix_attachments_message_mime", "attachments", ("message_id", "mime_type")),
    # Reactions grouped per post/status (message_reactions already covered
    # by its unique constraint prefix)
    ("ix_channel_post_reactions_post_emoji", "channel_post_reactions", ("post_id", "emoji")),
    ("ix_status_reactions_status_emoji", "status_reactions", ("status_id", "emoji")),
    # Channel feed paging + my-follows reverse lookup
    ("ix_channel_posts_channel_id", "channel_posts", ("channel_id", "id")),
    ("ix_channel_follows_user_channel", "channel_follows", ("user_id", "channel_id")),
    # Notification-shaped paths (no notifications table exists)
    ("ix_notif_settings_user_conv_key", "notification_settings", ("user_id", "conversation_id", "setting_key")),
    ("ix_security_alerts_user_seen", "security_alerts", ("user_id", "seen_at", "id")),
    # Saved list ordering, due scheduled messages, agent history, polls
    ("ix_saved_user_saved_at", "saved_messages", ("user_id", "saved_at")),
    ("ix_scheduled_sent_at", "scheduled_messages", ("sent", "scheduled_at")),
    ("ix_agent_messages_conv_id", "agent_messages", ("conversation_id", "id")),
    ("ix_polls_conv_created", "polls", ("conversation_id", "created_at")),
]

# Postgres-only GIN full-text indexes. Expressions must match search.py.
FTS_INDEXES = [
    (
        "ix_messages_content_fts",
        "messages",
        ("content",),
        "to_tsvector('simple', coalesce(content, ''))",
    ),
    (
        "ix_users_search_fts",
        "users",
        ("username", "display_name"),
        "to_tsvector('simple', coalesce(username, '') || ' ' || coalesce(display_name, ''))",
    ),
    (
        "ix_channel_posts_content_fts",
        "channel_posts",
        ("content",),
        "to_tsvector('simple', coalesce(content, ''))",
    ),
    (
        "ix_channels_search_fts",
        "channels",
        ("name", "description"),
        "to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(description, ''))",
    ),
]


def ai_memory_ddl(dim: int):
    """pgvector table + HNSW index DDL (Postgres with vector ext only)."""
    dim = max(1, int(dim))
    return [
        "CREATE TABLE IF NOT EXISTS ai_memories ("
        "id SERIAL PRIMARY KEY, "
        "user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
        "content TEXT NOT NULL, "
        "source VARCHAR(50), "
        f"embedding vector({dim}), "
        "created_at TIMESTAMPTZ DEFAULT now())",
        "CREATE INDEX IF NOT EXISTS ix_ai_memories_user ON ai_memories (user_id)",
        "CREATE INDEX IF NOT EXISTS ix_ai_memories_embedding_hnsw "
        "ON ai_memories USING hnsw (embedding vector_cosine_ops)",
    ]


def _existing_schema(engine):
    insp = inspect(engine)
    tables = set(insp.get_table_names())
    columns = {}
    for table in tables:
        try:
            columns[table] = {c["name"] for c in insp.get_columns(table)}
        except Exception:
            columns[table] = set()
    return tables, columns


def _run(engine, statements, concurrently=False):
    """Execute DDL fail-soft; returns list of statements that succeeded."""
    done = []
    for sql in statements:
        try:
            if concurrently:
                with engine.connect().execution_options(
                    isolation_level="AUTOCOMMIT"
                ) as conn:
                    conn.exec_driver_sql(sql)
            else:
                with engine.begin() as conn:
                    conn.exec_driver_sql(sql)
            done.append(sql)
        except Exception as e:
            print(f"[phase38] skipped: {sql[:80]}... ({e})")
    return done


def ensure_hot_indexes(engine):
    tables, columns = _existing_schema(engine)
    is_pg = engine.dialect.name == "postgresql"
    statements = []
    for name, table, cols in HOT_INDEXES:
        if table not in tables or not set(cols) <= columns.get(table, set()):
            continue
        concurrent = "CONCURRENTLY " if is_pg else ""
        statements.append(
            f'CREATE INDEX {concurrent}IF NOT EXISTS "{name}" '
            f'ON "{table}" ({", ".join(cols)})'
        )
    return _run(engine, statements, concurrently=is_pg)


def ensure_fts_indexes(engine):
    if engine.dialect.name != "postgresql":
        return []  # SQLite: ILIKE fallback, no tsvector
    tables, columns = _existing_schema(engine)
    statements = []
    for name, table, cols, expr in FTS_INDEXES:
        if table not in tables or not set(cols) <= columns.get(table, set()):
            continue
        statements.append(
            f'CREATE INDEX CONCURRENTLY IF NOT EXISTS "{name}" '
            f'ON "{table}" USING GIN ({expr})'
        )
    return _run(engine, statements, concurrently=True)


def ensure_ai_memory(engine):
    """Create ai_memories only if pgvector is available; else honest no-op.

    Returns "created" / "exists" / "unavailable". Tries CREATE EXTENSION
    (fails soft without privilege/availability), then verifies.
    """
    if engine.dialect.name != "postgresql":
        return "unavailable"
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS vector")
    except Exception as e:
        print(f"[phase38] pgvector extension unavailable, AI memory skipped: {e}")
        return "unavailable"
    try:
        with engine.connect() as conn:
            row = conn.exec_driver_sql(
                "SELECT 1 FROM pg_extension WHERE extname = 'vector'"
            ).first()
        if not row:
            return "unavailable"
    except Exception as e:
        print(f"[phase38] pgvector check failed, AI memory skipped: {e}")
        return "unavailable"
    tables, _ = _existing_schema(engine)
    dim = getattr(settings, "AI_MEMORY_EMBEDDING_DIM", 384)
    _run(engine, ai_memory_ddl(dim))
    return "exists" if "ai_memories" in tables else "created"


def ensure_phase45(engine):
    """Phase 45: unique partial index backing send idempotency.

    messages.client_id is added by _ensure_missing_columns; this adds the
    unique index on existing tables (create_all never alters them).
    Fail-soft: if legacy duplicate client_ids somehow exist, index
    creation is skipped and sends keep working without dedupe.
    """
    tables, columns = _existing_schema(engine)
    if "messages" not in tables or "client_id" not in columns.get("messages", set()):
        return []
    is_pg = engine.dialect.name == "postgresql"
    concurrent = "CONCURRENTLY " if is_pg else ""
    sql = (
        f'CREATE UNIQUE INDEX {concurrent}IF NOT EXISTS '
        '"uq_messages_sender_conv_client" '
        "ON messages (sender_id, conversation_id, client_id) "
        "WHERE client_id IS NOT NULL"
    )
    return _run(engine, [sql], concurrently=is_pg)


def ensure_phase38(engine):
    """All Phase 38 DDL. Fail-soft overall; safe to call on every boot."""
    try:
        ensure_hot_indexes(engine)
    except Exception as e:
        print(f"[phase38] hot indexes skipped: {e}")
    try:
        ensure_fts_indexes(engine)
    except Exception as e:
        print(f"[phase38] FTS indexes skipped: {e}")
    try:
        ensure_ai_memory(engine)
    except Exception as e:
        print(f"[phase38] AI memory skipped: {e}")
    try:
        ensure_phase45(engine)
    except Exception as e:
        print(f"[phase45] idempotency index skipped: {e}")
