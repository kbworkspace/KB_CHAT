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
    """A user who explicitly joined a (public) community.

    The owner is implicitly a member and never gets a row here; people who
    reach a community only through a linked group also get no row (their
    access follows the group). ``role`` is 'member' today; it exists so a
    future moderator role does not need another table.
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
    joined_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("community_id", "user_id", name="uq_community_member"),
    )
