from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey,
    Text,
    JSON,
)
from sqlalchemy.sql import func
from app.database.connection import Base


class UserSettings(Base):
    __tablename__ = "user_settings"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    # Appearance
    theme = Column(String(20), default="system")  # light, dark, system
    accent_color = Column(String(20), default="violet")  # violet, blue, emerald, etc.
    chat_wallpaper = Column(String(50), default="default")
    # Notifications
    message_notifications = Column(Boolean, default=True)
    sound_enabled = Column(Boolean, default=True)
    desktop_notifications = Column(Boolean, default=False)
    # Privacy
    online_status_visible = Column(
        String(20), default="everyone"
    )  # everyone, contacts, nobody
    read_receipts = Column(Boolean, default=True)
    last_seen_visible = Column(String(20), default="everyone")
    profile_visibility = Column(String(20), default="everyone")
    status_visibility = Column(String(20), default="contacts")
    who_can_contact = Column(String(20), default="everyone")
    notification_previews = Column(Boolean, default=True)
    # Calls
    # Unknown callers (no shared conversation) are auto-declined server-side.
    silence_unknown_callers = Column(Boolean, default=False)
    # Groups: who may add you directly (everyone, contacts, nobody).
    # Invite-link joins are always allowed (your own choice).
    group_add_privacy = Column(String(20), default="everyone")
    # Chat
    enter_to_send = Column(Boolean, default=True)
    media_auto_download = Column(Boolean, default=True)
    # Default disappearing-message timer (seconds) applied to newly created
    # chats. NULL = off. Nullable so the online migration adds it safely.
    default_disappearing = Column(Integer, nullable=True)
    # Mute etc
    is_muted = Column(Boolean, default=False)
    # Phase 26 per-category notification switches (offline push + in-app).
    # message_notifications stays the master for 1-1/group/mention alerts.
    notif_groups = Column(Boolean, default=True)
    notif_channels = Column(Boolean, default=True)
    notif_communities = Column(Boolean, default=True)
    notif_status = Column(Boolean, default=True)
    notif_calls = Column(Boolean, default=True)
    notif_mentions = Column(Boolean, default=True)
    # Phase 26 quiet hours: local HH:MM window + the device's UTC offset
    # (minutes east of UTC) captured when the user sets it, so the server
    # can evaluate the window without guessing a timezone.
    quiet_hours_enabled = Column(Boolean, default=False)
    quiet_start = Column(String(5), default="22:00")
    quiet_end = Column(String(5), default="07:00")
    quiet_utc_offset = Column(Integer, default=0)
    # Phase 26 privacy: typing broadcast gate (server-enforced), default
    # status audience for the composer, split photo/about visibility
    # (NULL = inherit profile_visibility, the historic combined gate).
    typing_indicators = Column(Boolean, default=True)
    status_default_audience = Column(String(20), default="contacts")
    profile_photo_visibility = Column(String(20), nullable=True)
    about_visibility = Column(String(20), nullable=True)
    # Phase 26 data saver: media stays tap-to-load even if auto-download on.
    data_saver = Column(Boolean, default=False)
    # Phase 26.1 media upload quality: "standard" downscales photos on
    # the device before upload; "original" sends them untouched. Legacy
    # rows read NULL after the online migration -> treated as "standard".
    media_upload_quality = Column(String(20), default="standard")
    # Phase 32: leaderboard opt-out. True hides the user from every
    # leaderboard (they still see their own counts). Nullable so the
    # online migration adds it to existing rows; NULL reads as False.
    leaderboard_hidden = Column(Boolean, default=False, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
