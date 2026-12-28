"""Phase 38: Redis-optional fallback, FTS guards, index migrations.

Unit-level: no live Redis/Postgres exists at zero cost, so Redis is faked
in-process and Postgres paths are verified by dialect-compiled SQL + the
SQLite guards that must make them honest no-ops locally.
"""

import os
import sys
import tempfile

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase38_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
os.environ.setdefault("REDIS_URL", "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from sqlalchemy import create_engine, inspect, text  # noqa: E402
from sqlalchemy.dialects import postgresql, sqlite  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.database import cache, polyglot  # noqa: E402
from app.database.config import settings  # noqa: E402
from app.database.search import text_search_condition  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.user import User  # noqa: E402


class _Bind:
    """Fake session bind: dialect only, no DB driver/connection needed."""

    def __init__(self, dialect):
        self._dialect = dialect

    def get_bind(self):
        from types import SimpleNamespace

        return SimpleNamespace(dialect=self._dialect)


# --- Redis-optional fallback ---


def test_rate_limit_memory_fallback_sliding_window():
    cache.reset_for_tests()
    assert cache.backend_name() == "memory"  # REDIS_URL unset
    assert cache.rate_limit_hit("t:1.2.3.4", 1000.0, 60, 2) is False
    assert cache.rate_limit_hit("t:1.2.3.4", 1001.0, 60, 2) is False
    assert cache.rate_limit_hit("t:1.2.3.4", 1002.0, 60, 2) is True
    assert cache.rate_limit_hit("t:1.2.3.4", 1070.0, 60, 2) is False
    assert cache.rate_limit_hit("other:1.2.3.4", 1070.0, 60, 2) is False


def test_cache_and_presence_memory_fallback():
    cache.reset_for_tests()
    assert cache.cache_get("k") is None
    cache.cache_set("k", "v", ttl_seconds=60)
    assert cache.cache_get("k") == "v"
    cache.cache_delete("k")
    assert cache.cache_get("k") is None
    assert cache.presence_online(7) is False
    cache.presence_heartbeat(7, ttl_seconds=60)
    assert cache.presence_online(7) is True


def test_unreachable_redis_falls_back_never_crashes(monkeypatch):
    cache.reset_for_tests()
    # redis package may be absent, or connection refused: either way the
    # call must succeed via memory.
    monkeypatch.setattr(settings, "REDIS_URL", "redis://127.0.0.1:6399/0")
    monkeypatch.setattr(settings, "REDIS_SOCKET_TIMEOUT", 0.05)
    assert cache.rate_limit_hit("x:ip", 1000.0, 60, 1) is False
    assert cache.rate_limit_hit("x:ip", 1001.0, 60, 1) is True
    cache.cache_set("k", "v")
    assert cache.cache_get("k") == "v"
    cache.reset_for_tests()


class _FakePipeline:
    def __init__(self, store):
        self.store = store
        self.ops = []

    def zremrangebyscore(self, key, lo, hi):
        self.ops.append(("zrem", key, hi))
        return self

    def zcard(self, key):
        self.ops.append(("zcard", key))
        return self

    def zadd(self, key, members):
        self.ops.append(("zadd", key, members))
        return self

    def expire(self, key, ttl):
        self.ops.append(("expire", key, ttl))
        return self

    def execute(self):
        out = []
        for op in self.ops:
            if op[0] == "zrem":
                bucket = self.store.setdefault(op[1], {})
                for member in [m for m, s in bucket.items() if s <= op[2]]:
                    del bucket[member]
                out.append(0)
            elif op[0] == "zcard":
                out.append(len(self.store.get(op[1], {})))
            elif op[0] == "zadd":
                self.store.setdefault(op[1], {}).update(op[2])
                out.append(1)
            else:
                out.append(True)
        return out


class _FakeRedis:
    def __init__(self):
        self.store = {}
        self.kv = {}

    def pipeline(self):
        return _FakePipeline(self.store)

    def get(self, key):
        return self.kv.get(key)

    def set(self, key, value, ex=None):
        self.kv[key] = value

    def delete(self, key):
        self.kv.pop(key, None)

    def exists(self, key):
        return 1 if key in self.kv else 0


def test_redis_backend_used_when_configured(monkeypatch):
    cache.reset_for_tests()
    monkeypatch.setattr(settings, "REDIS_URL", "redis://fake/0")
    cache._redis_client = _FakeRedis()
    try:
        assert cache.backend_name() == "redis"
        assert cache.rate_limit_hit("t:ip", 1000.0, 60, 1) is False
        assert cache.rate_limit_hit("t:ip", 1001.0, 60, 1) is True
        cache.cache_set("k", "v")
        assert cache.cache_get("k") == "v"
        cache.presence_heartbeat(3)
        assert cache.presence_online(3) is True
    finally:
        cache.reset_for_tests()


def test_main_rate_limit_alias_clears_memory_buckets():
    from app.main import _rate_limit_hit, _request_counts

    _request_counts.clear()
    assert _rate_limit_hit("1.2.3.4", "t", 1000.0, 60, 1) is False
    assert _rate_limit_hit("1.2.3.4", "t", 1001.0, 60, 1) is True
    _request_counts.clear()
    assert _rate_limit_hit("1.2.3.4", "t", 1002.0, 60, 1) is False
    _request_counts.clear()


# --- Search: SQLite ILIKE fallback, Postgres FTS OR-ed ---


def test_search_sqlite_is_plain_ilike():
    cond = text_search_condition(_Bind(sqlite.dialect()), [Message.content], "hello")
    sql = str(cond.compile(dialect=sqlite.dialect(), compile_kwargs={"literal_binds": True}))
    assert "LIKE" in sql.upper()
    assert "tsvector" not in sql


def test_search_postgres_adds_tsvector():
    cond = text_search_condition(
        _Bind(postgresql.dialect()), [Message.content], "hello world"
    )
    sql = str(
        cond.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})
    )
    assert "to_tsvector('simple'" in sql
    assert "plainto_tsquery('simple'" in sql
    assert "@@" in sql
    assert "ILIKE" in sql.upper()  # substring behaviour preserved


def test_search_sqlite_substring_still_matches_partial():
    engine = create_engine("sqlite://")
    User.__table__.create(engine)
    with Session(engine) as db:
        db.add(User(username="krishna_dev", email="k@ex.com", display_name="Krishna", hashed_password="x"))
        db.commit()
        rows = (
            db.query(User)
            .filter(text_search_condition(db, [User.username, User.display_name], "rish"))
            .all()
        )
        assert [r.username for r in rows] == ["krishna_dev"]


# --- Guarded index / FTS / pgvector migrations ---


def _mini_engine(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path}/mini.db")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id INTEGER,"
            " sender_id INTEGER, is_deleted BOOLEAN, created_at DATETIME, content TEXT)"
        )
        conn.exec_driver_sql(
            "CREATE TABLE conversations (id INTEGER PRIMARY KEY, updated_at DATETIME)"
        )
    return engine


def test_hot_indexes_created_idempotently_and_guarded(tmp_path):
    engine = _mini_engine(tmp_path)
    done = polyglot.ensure_hot_indexes(engine)
    # Only indexes whose table+columns exist are attempted.
    assert any("ix_messages_sender_created" in s for s in done)
    assert not any("channel_posts" in s for s in done)
    names = {i["name"] for i in inspect(engine).get_indexes("messages")}
    assert "ix_messages_conv_deleted_created" in names
    # Second run: IF NOT EXISTS makes it a no-op, still succeeds.
    assert polyglot.ensure_hot_indexes(engine)


def test_fts_and_ai_memory_are_noops_on_sqlite(tmp_path):
    engine = _mini_engine(tmp_path)
    assert polyglot.ensure_fts_indexes(engine) == []
    assert polyglot.ensure_ai_memory(engine) == "unavailable"
    polyglot.ensure_phase38(engine)  # never raises, creates no ai_memories
    assert "ai_memories" not in inspect(engine).get_table_names()


def test_ai_memory_ddl_is_pgvector_ready():
    ddl = " ".join(polyglot.ai_memory_ddl(384))
    assert "vector(384)" in ddl
    assert "hnsw" in ddl and "vector_cosine_ops" in ddl
    assert "IF NOT EXISTS" in ddl


def test_ai_memory_model_not_in_main_metadata():
    from app.database.connection import Base
    from app.models.ai_memory import AiMemory

    assert AiMemory.__tablename__ == "ai_memories"
    # Own declarative base: create_tables() can never create it without
    # the pgvector guard.
    assert "ai_memories" not in Base.metadata.tables


def test_fts_index_expressions_match_search_expressions():
    # The GIN index expression and the query expression must agree or
    # Postgres will not use the index.
    by_name = {name: expr for name, _t, _c, expr in polyglot.FTS_INDEXES}
    cond = text_search_condition(
        _Bind(postgresql.dialect()),
        [User.username, User.display_name],
        "krishna",
    )
    sql = str(cond.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "coalesce(users.username" in sql
    assert "coalesce(username, '') || ' ' || coalesce(display_name, '')" in by_name[
        "ix_users_search_fts"
    ]
