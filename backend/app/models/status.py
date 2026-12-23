from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey,
    Text,
    Index,
    JSON,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from app.database.connection import Base


class Status(Base):
    __tablename__ = "statuses"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    content = Column(Text, nullable=True)  # text status
    media_url = Column(String(500), nullable=True)
    media_type = Column(String(20), default="text")  # text, image, video
    background = Column(String(50), nullable=True)  # for text status
    caption = Column(Text, nullable=True)
    privacy = Column(String(20), default="contacts")  # contacts, selected, close_friends, nobody
    # Explicit audience for privacy="selected"/"close_friends" (snapshot of
    # the close-friends list at post time): JSON list of user ids.
    allowed_user_ids = Column(JSON, nullable=True)
    # Phase 25: optional link sticker, text font style, mentioned people.
    # Nullable so the online ALTER TABLE migration works on live rows.
    link_url = Column(String(500), nullable=True)
    font_style = Column(String(20), nullable=True)
    mentioned_user_ids = Column(JSON, nullable=True)
    is_deleted = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    viewers = relationship(
        "StatusViewer", back_populates="status", cascade="all, delete-orphan"
    )

    __table_args__ = (Index("ix_status_user_created", "user_id", "created_at"),)


class StatusViewer(Base):
    __tablename__ = "status_viewers"
    id = Column(Integer, primary_key=True, index=True)
    status_id = Column(
        Integer,
        ForeignKey("statuses.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    viewer_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    viewed_at = Column(DateTime(timezone=True), server_default=func.now())

    status = relationship("Status", back_populates="viewers")
    viewer = relationship("User")

    __table_args__ = (
        Index("ix_status_viewer_status_viewer", "status_id", "viewer_id"),
    )


class StatusMute(Base):
    """Viewer-side mute: user_id has muted muted_user_id's statuses.

    Muted authors' statuses move to the feed's "muted" bucket instead of
    recent/viewed (WhatsApp-style); nothing is hidden from the author and
    the author is not notified.
    """

    __tablename__ = "status_mutes"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    muted_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "muted_user_id", name="uq_status_mute"),
    )


class StatusReaction(Base):
    """Phase 25: one reaction per person per status (toggle/change)."""

    __tablename__ = "status_reactions"
    id = Column(Integer, primary_key=True, index=True)
    status_id = Column(
        Integer,
        ForeignKey("statuses.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    emoji = Column(String(16), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("status_id", "user_id", name="uq_status_reaction"),
    )


class StatusCloseFriend(Base):
    """Phase 25: owner's saved Close Friends list for status audience."""

    __tablename__ = "status_close_friends"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    friend_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "friend_id", name="uq_status_close_friend"),
    )
