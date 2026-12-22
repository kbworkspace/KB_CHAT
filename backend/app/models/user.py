from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    Text,
    Index,
    UniqueConstraint,
    ForeignKey,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from app.database.connection import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(50), unique=True, index=True, nullable=False)
    email = Column(String(255), unique=True, index=True, nullable=False)
    display_name = Column(String(100), nullable=False)
    hashed_password = Column(String(255), nullable=False)
    avatar_url = Column(String(500), nullable=True)
    about = Column(Text, nullable=True, default="Hey there! I'm using Kronizen.")
    status_message = Column(String(100), nullable=True)
    status_expires_at = Column(DateTime(timezone=True), nullable=True)
    is_online = Column(Boolean, default=False)
    last_seen = Column(DateTime(timezone=True), server_default=func.now())
    is_active = Column(Boolean, default=True)
    # Native-signup email verification (Resend codes). Nullable so the
    # auto-migration can add it to existing tables; NULL reads as False.
    email_verified = Column(Boolean, default=False)
    auth_provider = Column(String(20), nullable=True, default="local")  # local, google
    # Platform moderation: NULL reads as False (auto-migration safe).
    # Bootstrap via ADMIN_EMAILS env (see config); no admin exists by default.
    is_admin = Column(Boolean, default=False, nullable=True)
    # X25519 device identity public key (base64, 32 bytes) for E2EE v1.
    # The private half never leaves the device.
    identity_pubkey = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        Index("ix_users_username_lower", username),
        Index("ix_users_email_lower", email),
    )


class BlockedUser(Base):
    """One-way block: blocker_id will not receive from / send to blocked_id
    in 1-1 chats. Group chats are unaffected in v1."""

    __tablename__ = "blocked_users"

    id = Column(Integer, primary_key=True, index=True)
    blocker_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    blocked_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    blocker = relationship("User", foreign_keys=[blocker_id])
    blocked = relationship("User", foreign_keys=[blocked_id])

    __table_args__ = (
        UniqueConstraint("blocker_id", "blocked_id", name="uq_block_pair"),
        Index("ix_block_blocker", "blocker_id"),
    )
