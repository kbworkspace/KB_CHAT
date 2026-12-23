from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.sql import func

from app.database.connection import Base


class MessageReminder(Base):
    """Phase 27: server-side "remind me about this message".

    Local reminders die when the app/tab closes; a row here is fired by
    the 30s checker in main.py (WS event when online, offline push
    otherwise), so it survives the app being closed. Snippet/sender/title
    are denormalised snapshots (same shape as the local store) so the
    reminder still reads sensibly if the message is later deleted.
    """

    __tablename__ = "message_reminders"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    conversation_id = Column(
        Integer,
        ForeignKey("conversations.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # Plain integer, no FK: a deleted message must not cascade-delete or
    # block the reminder (the snippet snapshot is what gets shown).
    message_id = Column(Integer, nullable=True)
    conv_title = Column(String(200), nullable=True)
    sender_name = Column(String(200), nullable=True)
    snippet = Column(Text, nullable=True)
    fire_at = Column(DateTime(timezone=True), nullable=False, index=True)
    fired = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("ix_reminders_user_fired_fire", "user_id", "fired", "fire_at"),
    )
