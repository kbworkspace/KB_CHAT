from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, Index
from sqlalchemy.sql import func
from app.database.connection import Base

class CallHistory(Base):
    __tablename__ = "call_history"
    id = Column(Integer, primary_key=True, index=True)
    caller_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    callee_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    conversation_id = Column(Integer, ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True, index=True)
    call_type = Column(String(20), default="voice")  # voice, video
    status = Column(String(20), default="ended")  # missed, ended, rejected, ongoing
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    ended_at = Column(DateTime(timezone=True), nullable=True)
    duration_seconds = Column(Integer, default=0)

    __table_args__ = (
        Index("ix_call_caller", "caller_id"),
        Index("ix_call_callee", "callee_id"),
    )


class CallLink(Base):
    """Phase 24: a shareable link that rings the host.

    Anyone signed in who opens the link sees a preview (host + call
    type) and only rings the host when they tap Call — opening the
    link never starts a call by itself. The host chooses an expiry
    and can revoke at any time; a revoked/expired link rings nobody.
    The link is the host's consent to be rung by link holders, so it
    bypasses silence-unknown-callers, but blocks still apply.
    """

    __tablename__ = "call_links"
    id = Column(Integer, primary_key=True, index=True)
    token = Column(String(64), unique=True, index=True, nullable=False)
    host_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    call_type = Column(String(20), default="voice")  # voice, video
    expires_at = Column(DateTime(timezone=True), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    use_count = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
