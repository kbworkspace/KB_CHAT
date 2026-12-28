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
    # Phase 41: Morning Feather. kind NULL/"regular" = ordinary status,
    # "feather" = answer to the day's prompt (prompt_id + snapshot text
    # so the viewer can show the question after rotation moves on).
    # Nullable so the online ALTER TABLE migration works on live rows.
    # Paper Planes are directed notes, not broadcast statuses, so they
    # live in their own table below (anonymous delivery cannot be a
    # status: the feed always carries the author).
    kind = Column(String(20), nullable=True)
    prompt_id = Column(String(40), nullable=True)
    prompt_text = Column(Text, nullable=True)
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


class PaperPlane(Base):
    """Phase 41: a kind note folded to one contact, gone in 24 hours.

    reveal_sender is the sender's consent choice: when False the API
    never serializes sender id/name/avatar to the recipient (the row
    still stores sender_id server-side so a reply/thank can fly back
    and blocks/rate limits can be enforced). A reply returns the plane
    to the sender; only a revealed plane also starts a chat message,
    because a chat would identify an anonymous sender.
    """

    __tablename__ = "paper_planes"
    id = Column(Integer, primary_key=True, index=True)
    sender_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    recipient_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    note = Column(Text, nullable=False)
    # Optional question the note answers / asks ("prompt" in the API).
    prompt = Column(Text, nullable=True)
    reveal_sender = Column(Boolean, default=True)
    reply_text = Column(Text, nullable=True)
    replied_at = Column(DateTime(timezone=True), nullable=True)
    # Thank-you reaction from the recipient (whitelisted emoji).
    thank_emoji = Column(String(16), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("ix_paper_plane_recipient_created", "recipient_id", "created_at"),
        Index("ix_paper_plane_sender_created", "sender_id", "created_at"),
    )
