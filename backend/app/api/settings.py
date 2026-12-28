from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.settings import UserSettings
from app.schemas.common import success_response

router = APIRouter(prefix="/api/settings", tags=["settings"])

# Single source of truth for enum-valued settings. Privacy scopes fall back
# to "everyone" when unknown (utils/privacy.py _scope_allows), so unknown
# values must be rejected/skipped rather than stored. Reused by
# extended.py PATCH /privacy and backup.py restore (no circular imports:
# neither is imported by this module).
PRIVACY_SCOPES = ("everyone", "contacts", "nobody")
ENUM_FIELD_ALLOWLISTS = {
    "theme": ("light", "dark", "system"),
    "online_status_visible": PRIVACY_SCOPES,
    "last_seen_visible": PRIVACY_SCOPES,
    "group_add_privacy": PRIVACY_SCOPES,
    "profile_visibility": PRIVACY_SCOPES,
    "status_visibility": PRIVACY_SCOPES,
    "who_can_contact": PRIVACY_SCOPES,
    "profile_photo_visibility": PRIVACY_SCOPES,
    "about_visibility": PRIVACY_SCOPES,
    "status_default_audience": ("contacts", "close_friends", "selected", "nobody"),
    # Phase 26.1
    "media_upload_quality": ("standard", "original"),
}
DEFAULT_DISAPPEARING_VALUES = (86400, 604800, 7776000)
# Phase 39: chat wallpaper ids the client ships (frontend wallpapers.ts)
# plus "custom" (user-uploaded). Deliberately NOT in ENUM_FIELD_ALLOWLISTS:
# the settings PATCH keeps its legacy accept-any-string behaviour so a new
# client wallpaper id never breaks saving; the Kron Agent validates
# set_wallpaper against this list before writing.
CHAT_WALLPAPER_VALUES = (
    "default", "dots", "gradient", "waves", "grid", "sunset", "ocean",
    "mono", "cinema", "aurora", "synthwave", "galaxy", "bokeh", "noir",
    "royal", "tide", "ember", "prism", "monsoon", "diwali", "neon-party",
    "midnight-cinema", "neon-horizon", "aurora-veil", "golden-reel",
    "deep-galaxy", "porcelain-glow", "tidal-drift", "ember-rise",
    "prism-flow", "noir-premiere", "royal-velvet", "mint-fresh",
    "diwali-glow", "monsoon-night", "neon-carnival", "custom",
)


class SettingsUpdate(BaseModel):
    theme: Optional[str] = None
    accent_color: Optional[str] = None
    chat_wallpaper: Optional[str] = None
    message_notifications: Optional[bool] = None
    sound_enabled: Optional[bool] = None
    desktop_notifications: Optional[bool] = None
    is_muted: Optional[bool] = None
    notification_previews: Optional[bool] = None
    online_status_visible: Optional[str] = None
    read_receipts: Optional[bool] = None
    last_seen_visible: Optional[str] = None
    # Phase 26.1: were only on /api/privacy; settings export/restore
    # round-trips them, so the settings API carries them too.
    profile_visibility: Optional[str] = None
    status_visibility: Optional[str] = None
    who_can_contact: Optional[str] = None
    enter_to_send: Optional[bool] = None
    media_auto_download: Optional[bool] = None
    default_disappearing: Optional[int] = None
    silence_unknown_callers: Optional[bool] = None
    group_add_privacy: Optional[str] = None
    # Phase 26
    notif_groups: Optional[bool] = None
    notif_channels: Optional[bool] = None
    notif_communities: Optional[bool] = None
    notif_status: Optional[bool] = None
    notif_calls: Optional[bool] = None
    notif_mentions: Optional[bool] = None
    quiet_hours_enabled: Optional[bool] = None
    quiet_start: Optional[str] = None
    quiet_end: Optional[str] = None
    quiet_utc_offset: Optional[int] = None
    typing_indicators: Optional[bool] = None
    status_default_audience: Optional[str] = None
    profile_photo_visibility: Optional[str] = None
    about_visibility: Optional[str] = None
    data_saver: Optional[bool] = None
    media_upload_quality: Optional[str] = None


def get_or_create_settings(db: Session, user_id: int):
    s = db.query(UserSettings).filter_by(user_id=user_id).first()
    if not s:
        s = UserSettings(user_id=user_id)
        db.add(s)
        db.commit()
        db.refresh(s)
    return s



def _serialize(s):
    def b(name, default=True):
        v = getattr(s, name, default)
        return default if v is None else bool(v)

    return {
        "theme": s.theme,
        "accent_color": s.accent_color,
        "chat_wallpaper": s.chat_wallpaper,
        "message_notifications": s.message_notifications,
        "sound_enabled": s.sound_enabled,
        "desktop_notifications": s.desktop_notifications,
        "is_muted": s.is_muted,
        "notification_previews": s.notification_previews,
        "online_status_visible": s.online_status_visible,
        "read_receipts": s.read_receipts,
        "last_seen_visible": s.last_seen_visible,
        "profile_visibility": getattr(s, "profile_visibility", None) or "everyone",
        "status_visibility": getattr(s, "status_visibility", None) or "contacts",
        "who_can_contact": getattr(s, "who_can_contact", None) or "everyone",
        "enter_to_send": s.enter_to_send,
        "media_auto_download": s.media_auto_download,
        "default_disappearing": s.default_disappearing,
        "silence_unknown_callers": bool(getattr(s, "silence_unknown_callers", False) or False),
        "group_add_privacy": getattr(s, "group_add_privacy", "everyone") or "everyone",
        # Phase 26
        "notif_groups": b("notif_groups"),
        "notif_channels": b("notif_channels"),
        "notif_communities": b("notif_communities"),
        "notif_status": b("notif_status"),
        "notif_calls": b("notif_calls"),
        "notif_mentions": b("notif_mentions"),
        "quiet_hours_enabled": b("quiet_hours_enabled", False),
        "quiet_start": getattr(s, "quiet_start", None) or "22:00",
        "quiet_end": getattr(s, "quiet_end", None) or "07:00",
        "quiet_utc_offset": int(getattr(s, "quiet_utc_offset", 0) or 0),
        "typing_indicators": b("typing_indicators"),
        "status_default_audience": getattr(s, "status_default_audience", None) or "contacts",
        "profile_photo_visibility": getattr(s, "profile_photo_visibility", None),
        "about_visibility": getattr(s, "about_visibility", None),
        "data_saver": b("data_saver", False),
        # Phase 26.1: NULL (legacy row) or junk reads as the default.
        "media_upload_quality": (
            getattr(s, "media_upload_quality", None)
            if getattr(s, "media_upload_quality", None) in ("standard", "original")
            else "standard"
        ),
    }

@router.get("")
def get_settings(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    s = get_or_create_settings(db, current_user.id)
    return success_response(_serialize(s))


@router.patch("")
def update_settings(
    payload: SettingsUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = get_or_create_settings(db, current_user.id)
    vals = payload.model_dump(exclude_unset=True)
    if "default_disappearing" in vals and vals["default_disappearing"] is not None:
        try:
            dd = int(vals["default_disappearing"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Invalid timer value")
        if dd not in DEFAULT_DISAPPEARING_VALUES:
            raise HTTPException(
                status_code=400, detail="Timer must be 24 hours, 7 days or 90 days"
            )
        vals["default_disappearing"] = dd
    # Phase 26 quiet hours: strict HH:MM + sane UTC offset, reject junk
    # rather than storing a window that silently never applies.
    for field in ("quiet_start", "quiet_end"):
        if field in vals and vals[field] is not None:
            v = str(vals[field])
            parts = v.split(":")
            ok = len(parts) == 2 and all(p.isdigit() for p in parts) and 0 <= int(parts[0]) <= 23 and 0 <= int(parts[1]) <= 59
            if not ok:
                raise HTTPException(status_code=400, detail=f"{field} must be HH:MM")
            vals[field] = f"{int(parts[0]):02d}:{int(parts[1]):02d}"
    if vals.get("quiet_utc_offset") is not None:
        off = int(vals["quiet_utc_offset"])
        if not -720 <= off <= 840:
            raise HTTPException(status_code=400, detail="quiet_utc_offset out of range")
        vals["quiet_utc_offset"] = off
    # Enum fields: reject unknown values instead of storing them (see
    # ENUM_FIELD_ALLOWLISTS above).
    for field, allowed in ENUM_FIELD_ALLOWLISTS.items():
        if field in vals and vals[field] is not None:
            v = str(vals[field]).lower()
            if v not in allowed:
                raise HTTPException(
                    status_code=400,
                    detail=f"{field} must be one of: {', '.join(allowed)}",
                )
            vals[field] = v
    for k, v in vals.items():
        # default_disappearing is nullable (Off = NULL); everything else
        # keeps the legacy skip-nulls behavior.
        if v is not None or k == "default_disappearing":
            setattr(s, k, v)
    db.commit()
    db.refresh(s)
    return success_response(_serialize(s), "Settings updated")


@router.get("/sessions")
def get_sessions(current_user: User = Depends(get_current_user)):
    # For V1, single session - return current
    return success_response(
        [
            {
                "id": "current",
                "device": "Current Browser",
                "last_active": "now",
                "is_current": True,
            }
        ]
    )
