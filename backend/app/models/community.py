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


class Community(Base):
    """WhatsApp-style community: an umbrella over groups with an
    announcement channel that reaches every linked group."""

    __tablename__ = "communities"

    id = Column(Integer, primary_key=True, index=True)
    owner_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name = Column(String(100), nullable=False)
    description = Column(Text, nullable=True)
    # Phase 18: public communities are discoverable/joinable by any signed-in
    # user. Default False so every pre-existing community stays private.
    # nullable=True (like Channel.is_muted) because the additive migration in
    # database/connection._ensure_missing_columns adds the column to existing
    # Postgres/SQLite tables without a server default; legacy rows read NULL
    # and are treated as private (bool(None) is False) until the owner opts in.
    is_public = Column(Boolean, default=False, nullable=True, index=True)
    # Phase 21: discovery/profile fields. All nullable so the additive
    # migration adds them to existing tables; legacy rows read NULL.
    category = Column(String(30), nullable=True, index=True)
    # JSON-encoded list of lowercase tags (max 8, validated in the API).
    tags = Column(Text, nullable=True)
    rules = Column(Text, nullable=True)
    avatar_url = Column(String(500), nullable=True)
    cover_url = Column(String(500), nullable=True)
    # Named gradient theme for the generated initials avatar/cover.
    avatar_theme = Column(String(30), nullable=True)
    # 'open' (join immediately) | 'approval' (owner/admin approves).
    # NULL reads as 'open' for pre-Phase-21 public communities.
    join_mode = Column(String(20), nullable=True)
    # Invite link/code. Only the owner ever sees the code via the API.
    invite_code = Column(String(64), nullable=True, unique=True, index=True)
    invite_expires_at = Column(DateTime(timezone=True), nullable=True)
    invite_max_uses = Column(Integer, nullable=True)
    invite_uses = Column(Integer, default=0, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class CommunityGroup(Base):
    """Links a group conversation into a community (many-to-many)."""

    __tablename__ = "community_groups"

    id = Column(Integer, primary_key=True, index=True)
    community_id = Column(
        Integer,
        ForeignKey("communities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    conversation_id = Column(
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("community_id", "conversation_id", name="uq_community_group"),
    )


class CommunityMember(Base):
    """A user who explicitly joined a community.

    The owner is implicitly a member and normally has no row here (one is
    created with role 'admin' when ownership transfers away); people who
    reach a community only through a linked group also get no row (their
    access follows the group). Phase 21: ``role`` is 'member' | 'admin';
    ``status`` is 'active' | 'pending' (join-approval request awaiting an
    owner/admin decision — pending rows grant no access and are not
    counted as members). NULL status reads as 'active' for legacy rows.
    """

    __tablename__ = "community_members"

    id = Column(Integer, primary_key=True, index=True)
    community_id = Column(
        Integer,
        ForeignKey("communities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    role = Column(String(20), nullable=False, default="member")
    status = Column(String(20), nullable=True, default="active", index=True)
    joined_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("community_id", "user_id", name="uq_community_member"),
    )


class CommunityMute(Base):
    """Per-user community notification mute (Phase 21).

    Separate from CommunityMember because the owner and linked-group
    members have no member row but can still mute announcements.
    Presence of a row = muted; unmute deletes it. Syncs across devices.
    """

    __tablename__ = "community_mutes"

    id = Column(Integer, primary_key=True, index=True)
    community_id = Column(
        Integer,
        ForeignKey("communities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("community_id", "user_id", name="uq_community_mute"),
    )


class CommunityAnnouncement(Base):
    """A community announcement (Phase 21).

    Before Phase 21 announcements existed only as fanned-out 📢 messages
    in linked groups, so they could not be pinned/edited/reacted to.
    Since Phase 22.2 an announcement lives only as a row here and is
    never forwarded to linked groups; the thread endpoint merges rows
    with legacy 📢 messages read-only. Editing or deleting a row never
    touches group messages.
    """

    __tablename__ = "community_announcements"

    id = Column(Integer, primary_key=True, index=True)
    community_id = Column(
        Integer,
        ForeignKey("communities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sender_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    content = Column(Text, nullable=False)
    media_url = Column(String(500), nullable=True)
    media_type = Column(String(20), nullable=True)  # image | video | file
    media_name = Column(String(255), nullable=True)  # original filename (Phase 22.1)
    media_size = Column(Integer, nullable=True)  # bytes, for file cards
    is_pinned = Column(Boolean, default=False, nullable=True)
    is_deleted = Column(Boolean, default=False, nullable=True)
    edited_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class CommunityAnnouncementReaction(Base):
    """One emoji reaction per user per announcement (toggle)."""

    __tablename__ = "community_announcement_reactions"

    id = Column(Integer, primary_key=True, index=True)
    announcement_id = Column(
        Integer,
        ForeignKey("community_announcements.id", ondelete="CASCADE"),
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
            "announcement_id", "user_id", "emoji", name="uq_community_ann_reaction"
        ),
    )
