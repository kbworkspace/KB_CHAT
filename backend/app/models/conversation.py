from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey,
    Text,
    UniqueConstraint,
    Index,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from app.database.connection import Base


class Conversation(Base):
    __tablename__ = "conversations"

    id = Column(Integer, primary_key=True, index=True)
    is_group = Column(Boolean, default=False, nullable=False)
    title = Column(String(100), nullable=True)  # group name
    description = Column(Text, nullable=True)
    avatar_url = Column(String(500), nullable=True)
    # Phase 39: emoji group icon chosen at creation. Nullable additive.
    icon = Column(String(16), nullable=True)
    created_by = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    # Group invite links: unguessable token; NULL = disabled. Nullable so the
    # online migration adds it safely; NULLs never collide in a unique index.
    invite_token = Column(String(64), nullable=True, unique=True, index=True)
    # Disappearing messages: auto-delete new messages after this many
    # seconds. NULL = off. Nullable so the online migration adds it safely.
    disappearing_seconds = Column(Integer, nullable=True)
    # Announcement mode: when True, only owner/admin may send messages.
    # Nullable + python-side default so _ensure_missing_columns can backfill.
    only_admins_can_send = Column(Boolean, default=False, nullable=True)
    # Slow mode (Telegram-style spam control): minimum seconds between two
    # messages from the same non-admin member. NULL/0 = off. Nullable so the
    # online migration adds it safely.
    slow_mode_seconds = Column(Integer, nullable=True)
    # Group Pet: shared creature that grows as the group chats. NULL name =
    # auto ("Puddi"), NULL xp reads as 0. Nullable so the online migration
    # adds it safely.
    pet_name = Column(String(50), nullable=True)
    pet_xp = Column(Integer, nullable=True)

    members = relationship(
        "ConversationMember",
        back_populates="conversation",
        cascade="all, delete-orphan",
    )
    messages = relationship(
        "Message", back_populates="conversation", cascade="all, delete-orphan"
    )


class ConversationMember(Base):
    __tablename__ = "conversation_members"

    id = Column(Integer, primary_key=True, index=True)
    conversation_id = Column(
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    role = Column(String(20), default="member", nullable=False)  # owner, admin, member
    joined_at = Column(DateTime(timezone=True), server_default=func.now())
    last_read_message_id = Column(Integer, nullable=True)
    last_delivered_message_id = Column(Integer, nullable=True)
    # Per-user "clear chat": messages at or below this id are hidden for this
    # member only (nothing is deleted for anyone else).
    cleared_before_id = Column(Integer, nullable=True)
    # Phase 31: same per-user clear watermark for polls (poll ids are a
    # separate sequence from message ids). Nullable; online migration adds it.
    cleared_polls_before_id = Column(Integer, nullable=True)
    # Phase 33: same per-user clear watermarks for group events and
    # predictions (each its own id sequence). Nullable; the online
    # additive-column migration in database/connection.py adds them.
    cleared_events_before_id = Column(Integer, nullable=True)
    cleared_predictions_before_id = Column(Integer, nullable=True)
    is_muted = Column(Boolean, default=False)
    muted_until = Column(DateTime(timezone=True), nullable=True)
    is_pinned = Column(Boolean, default=False)
    is_archived = Column(Boolean, default=False)
    is_favorite = Column(Boolean, default=False)

    conversation = relationship("Conversation", back_populates="members")
    user = relationship("User")

    __table_args__ = (
        UniqueConstraint("conversation_id", "user_id", name="uq_conversation_user"),
        Index("ix_conv_member_conv_user", "conversation_id", "user_id"),
        Index("ix_conv_member_user", "user_id"),
    )
