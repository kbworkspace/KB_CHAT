"""Phase 38: Postgres full-text search with an identical SQLite fallback.

Search today is substring ``ILIKE '%q%'``. On Postgres we keep that exact
substring match (partial words, handles, Hindi and other scripts text all keep working)
and OR it with a ``tsvector @@ plainto_tsquery`` match backed by GIN
indexes (see polyglot.py), so whole-word search gets index support and
tokenised matching without losing any result the old query returned.
``'simple'`` config is deliberate: no English stemming assumptions for a
multilingual user base. On SQLite (local/tests) only the ILIKE runs,
byte-for-byte the previous behaviour.

The tsvector expressions here MUST match the index expressions in
polyglot.FTS_INDEXES or Postgres will not use the GIN indexes.
"""

from sqlalchemy import func, literal_column, or_

from app.database.config import settings


def dialect_name(db) -> str:
    try:
        bind = db.get_bind() if hasattr(db, "get_bind") else db
        return bind.dialect.name
    except Exception:
        return ""


def is_postgres(db) -> bool:
    return dialect_name(db) == "postgresql"


def _fts_condition(columns, q: str):
    """to_tsvector('simple', coalesce(col,'') || ' ' || ...) @@ query."""
    expr = None
    for col in columns:
        part = func.coalesce(col, "")
        expr = part if expr is None else expr.op("||")(" ").op("||")(part)
    # literal 'simple'::regconfig (not a bind param) so the expression
    # matches the GIN index expression exactly and Postgres uses it.
    simple = literal_column("'simple'::regconfig")
    return func.to_tsvector(simple, expr).op("@@")(
        func.plainto_tsquery(simple, q)
    )


def text_search_condition(db, columns, q: str):
    """Filter condition: substring ILIKE on any column, plus FTS on PG."""
    pattern = f"%{q}%"
    conditions = [col.ilike(pattern) for col in columns]
    if q.strip() and is_postgres(db) and getattr(settings, "SEARCH_FTS_ENABLED", True):
        conditions.append(_fts_condition(columns, q))
    return or_(*conditions)
