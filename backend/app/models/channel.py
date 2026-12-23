from sqlalchemy import (
    Boolean,
    Column,
    Integer,
    String,
    Text,
    DateTime,
    ForeignKey,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.database.connection import Base


class Channel(Base):
    """WhatsApp-style channel: one-way broadcast feed.

    The owner posts updates; anyone authenticated can discover and follow
    the channel, followers read posts. No replies — like announcements.
    """

    __tablename__ = "channels"

    id = Column(Integer, primary_key=True, index=True)
    owner_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    # Customizable identity: emoji icon, image avatar, cover theme / image.
    # All nullable so old rows keep working; auto-migrated by _ensure_missing_columns.
    avatar_url = Column(String(500), nullable=True)
    icon = Column(String(16), nullable=True)
    cover_theme = Column(String(50), nullable=True)
    cover_url = Column(String(500), nullable=True)
    # Discovery category (tech/gaming/design/ai/music) + logo gradient style.
    category = Column(String(30), nullable=True)
    avatar_theme = Column(String(50), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ChannelFollow(Base):
    """A user's follow on a channel (many-to-many)."""

    __tablename__ = "channel_follows"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(
        Integer,
        ForeignKey("channels.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # Per-follower mute (Phase 17). Nullable so the online migration adds
    # it safely to existing rows; NULL reads as False.
    is_muted = Column(Boolean, default=False, nullable=True)
    # Unread tracking (Phase 23): highest post id this follower has seen.
    # NULL on legacy rows reads as "all caught up" so old followers are
    # not suddenly badged for history; new follows set a baseline.
    last_read_post_id = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("channel_id", "user_id", name="uq_channel_follow"),
    )


class ChannelPostReaction(Base):
    """Follower emoji reaction on a channel post (many per post)."""

    __tablename__ = "channel_post_reactions"

    id = Column(Integer, primary_key=True, index=True)
    post_id = Column(
        Integer,
        ForeignKey("channel_posts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    emoji = Column(String(16), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint(
            "post_id", "user_id", "emoji", name="uq_channel_post_reaction"
        ),
    )


class ChannelPost(Base):
    """A single owner update posted into a channel feed."""

    __tablename__ = "channel_posts"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(
        Integer,
        ForeignKey("channels.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sender_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    content = Column(Text, nullable=False)
    message_type = Column(String(20), nullable=False, default="text")
    # Phase 23: pin + edit. Nullable so the online migration adds them
    # safely; NULL pinned reads as False, NULL edited_at = never edited.
    is_pinned = Column(Boolean, default=False, nullable=True)
    edited_at = Column(DateTime(timezone=True), nullable=True)
    # Phase 23.1: real forwards into chats/groups. Nullable so the
    # online migration adds it safely; NULL reads as 0. Only an actual
    # forward action increments it — never seeded or estimated.
    forward_count = Column(Integer, default=0, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ChannelAdmin(Base):
    """Phase 23: owner-appointed admin who can post/poll/pin.

    Admins are not followers (they do not inflate follower_count);
    the owner alone edits/deletes the channel and manages admins.
    """

    __tablename__ = "channel_admins"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(
        Integer,
        ForeignKey("channels.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("channel_id", "user_id", name="uq_channel_admin"),
    )


class ChannelPoll(Base):
    """Owner-created votable poll inside a channel feed (single choice)."""

    __tablename__ = "channel_polls"

    id = Column(Integer, primary_key=True, index=True)
    channel_id = Column(
        Integer,
        ForeignKey("channels.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    creator_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    question = Column(Text, nullable=False)
    closes_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ChannelPollOption(Base):
    __tablename__ = "channel_poll_options"

    id = Column(Integer, primary_key=True, index=True)
    poll_id = Column(
        Integer,
        ForeignKey("channel_polls.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    text = Column(String(500), nullable=False)
    position = Column(Integer, default=0)


class ChannelPollVote(Base):
    __tablename__ = "channel_poll_votes"

    id = Column(Integer, primary_key=True, index=True)
    poll_option_id = Column(
        Integer,
        ForeignKey("channel_poll_options.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("poll_option_id", "user_id", name="uq_channel_poll_vote"),
    )
