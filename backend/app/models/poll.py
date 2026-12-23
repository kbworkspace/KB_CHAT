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


class Poll(Base):
    __tablename__ = "polls"

    id = Column(Integer, primary_key=True, index=True)
    conversation_id = Column(
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    creator_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    question = Column(Text, nullable=False)
    is_multiple_choice = Column(Boolean, default=False, nullable=False)
    closes_at = Column(DateTime(timezone=True), nullable=True)
    # Quiz mode: the winning option id. NULL = regular poll. Nullable so the
    # online migration adds it safely.
    correct_option_id = Column(Integer, nullable=True)
    # Phase 27.1: optional AI/uploaded cover image + anonymous voting.
    # Nullable for the online ALTER TABLE migration; NULL anonymous = False.
    cover_image_url = Column(String(1000), nullable=True)
    is_anonymous = Column(Boolean, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    conversation = relationship("Conversation")
    creator = relationship("User")
    options = relationship(
        "PollOption", back_populates="poll", cascade="all, delete-orphan"
    )


class PollOption(Base):
    __tablename__ = "poll_options"

    id = Column(Integer, primary_key=True, index=True)
    poll_id = Column(
        Integer, ForeignKey("polls.id", ondelete="CASCADE"), nullable=False, index=True
    )
    text = Column(String(500), nullable=False)
    position = Column(Integer, default=0)
    # Phase 27.1: proper option image (AI-generated or uploaded). Older
    # photo polls embedded the URL in `text`; those still render via the
    # frontend's legacy splitter. Nullable for online migration.
    image_url = Column(String(1000), nullable=True)

    poll = relationship("Poll", back_populates="options")
    votes = relationship(
        "PollVote", back_populates="option", cascade="all, delete-orphan"
    )


class PollVote(Base):
    __tablename__ = "poll_votes"

    id = Column(Integer, primary_key=True, index=True)
    poll_option_id = Column(
        Integer,
        ForeignKey("poll_options.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    option = relationship("PollOption", back_populates="votes")
    user = relationship("User")

    __table_args__ = (
        UniqueConstraint("poll_option_id", "user_id", name="uq_poll_vote_user_option"),
    )
