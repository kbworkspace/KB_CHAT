from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey,
    Text,
    Index,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func, text
from app.database.connection import Base


class Message(Base):
    __tablename__ = "messages"

    id = Column(Integer, primary_key=True, index=True)
    conversation_id = Column(
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sender_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    content = Column(Text, nullable=True)
    message_type = Column(
        String(20), default="text", nullable=False
    )  # text, image, file, voice, system
    voice_duration = Column(Integer, nullable=True)
    # E2EE v1 envelope: content holds base64 NaCl box ciphertext for 1-1 text.
    # Nullable (not NOT NULL) so online ALTER TABLE works on tables that
    # already hold rows; NULL is treated as False everywhere.
    is_encrypted = Column(Boolean, default=False, nullable=True)
    nonce = Column(String(64), nullable=True)  # base64 24-byte nonce
    # View-once v1: 1-1 text only. The server withholds content from everyone
    # except the sender until an explicit tap-to-view call burns it.
    # Nullable for the same online-migration reason; NULL means False.
    view_once = Column(Boolean, default=False, nullable=True)
    viewed_once = Column(Boolean, default=False, nullable=True)
    reply_to_id = Column(
        Integer,
        ForeignKey("messages.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    is_deleted = Column(Boolean, default=False, nullable=False, index=True)
    is_edited = Column(Boolean, default=False, nullable=False)
    is_pinned = Column(Boolean, default=False, nullable=False, index=True)
    pinned_at = Column(DateTime(timezone=True), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    # Message passport: a forward-once chain with a visible journey.
    # is_passport marks chain members; passport_root_id points at the first
    # message of the chain. Nullable for online-migration safety.
    is_passport = Column(Boolean, default=False, nullable=True)
    passport_root_id = Column(Integer, nullable=True, index=True)
    # Phase 45: client-generated idempotency key, stored so a retry after
    # a lost response returns the original row instead of duplicating it.
    # Nullable for online-migration safety; NULL = no dedupe requested.
    client_id = Column(String(64), nullable=True)

    conversation = relationship("Conversation", back_populates="messages")
    sender = relationship("User", foreign_keys=[sender_id])
    reply_to = relationship("Message", remote_side=[id], foreign_keys=[reply_to_id])
    reactions = relationship(
        "MessageReaction", back_populates="message", cascade="all, delete-orphan"
    )
    attachments = relationship(
        "Attachment", back_populates="message", cascade="all, delete-orphan"
    )

    __table_args__ = (
        Index("ix_messages_conv_created", "conversation_id", "created_at"),
        Index("ix_messages_conv_id", "conversation_id", "id"),
        Index("ix_messages_sender", "sender_id"),
        Index("ix_messages_pinned_conv", "conversation_id", "is_pinned", "pinned_at"),
        # One row per (sender, conversation, client_id): the send retry
        # path relies on this to be duplicate-safe. Partial so legacy /
        # system rows with NULL client_id never collide. Existing tables
        # get the same index from polyglot.ensure_phase45 (create_all
        # never alters an existing table).
        Index(
            "uq_messages_sender_conv_client",
            "sender_id",
            "conversation_id",
            "client_id",
            unique=True,
            sqlite_where=text("client_id IS NOT NULL"),
            postgresql_where=text("client_id IS NOT NULL"),
        ),
    )


class MessageReaction(Base):
    __tablename__ = "message_reactions"

    id = Column(Integer, primary_key=True, index=True)
    message_id = Column(
        Integer,
        ForeignKey("messages.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    emoji = Column(String(20), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    message = relationship("Message", back_populates="reactions")
    user = relationship("User")

    __table_args__ = (
        UniqueConstraint(
            "message_id", "user_id", "emoji", name="uq_reaction_user_emoji"
        ),
        Index("ix_reaction_message", "message_id"),
    )


class Attachment(Base):
    __tablename__ = "attachments"

    id = Column(Integer, primary_key=True, index=True)
    message_id = Column(
        Integer,
        ForeignKey("messages.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    uploader_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    filename = Column(String(255), nullable=False)
    original_filename = Column(String(255), nullable=False)
    file_path = Column(String(500), nullable=False)
    file_size = Column(Integer, nullable=False)
    mime_type = Column(String(100), nullable=False)
    cloudinary_url = Column(String(500), nullable=True)  # Persistent Cloudinary URL
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    message = relationship("Message", back_populates="attachments")
    uploader = relationship("User")


class PassportHop(Base):
    """One stamp in a message passport's journey.

    Each row = one hand the passport passed through. A user may hold (and
    forward) a given passport chain only once, enforced in the forward
    endpoint via (root_message_id, user_id).
    """

    __tablename__ = "passport_hops"

    id = Column(Integer, primary_key=True, index=True)
    root_message_id = Column(Integer, nullable=False, index=True)
    message_id = Column(
        Integer,
        ForeignKey("messages.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (Index("ix_passport_root_user", "root_message_id", "user_id"),)
