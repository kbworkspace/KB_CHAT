"""Phase 38: pgvector-ready AI memory — model only, no fake embeddings.

Deliberately on its OWN declarative base, not app.database.connection.Base:
create_tables() must never create this table. It is created only by
polyglot.ensure_phase38() when the Postgres ``vector`` extension is
actually available; otherwise it is an honest no-op and AI memory keeps
using the existing SQLite code-index store. Nothing writes rows here yet —
that waits for a real embedding provider (the current hash embeddings are
not semantic and must not be stored as if they were).

On Postgres the ``embedding`` column is ``vector(<dim>)`` (raw DDL in
polyglot.ai_memory_ddl); the Text type below is only an ORM placeholder so
the model is importable/inspectable on any dialect.
"""

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import declarative_base
from sqlalchemy.sql import func

AiMemoryBase = declarative_base()


class AiMemory(AiMemoryBase):
    __tablename__ = "ai_memories"

    id = Column(Integer, primary_key=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    content = Column(Text, nullable=False)
    source = Column(String(50), nullable=True)  # e.g. chat, note, import
    embedding = Column(Text, nullable=True)  # vector(dim) on Postgres
    created_at = Column(DateTime(timezone=True), server_default=func.now())
