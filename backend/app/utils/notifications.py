"""Phase 26 notification gating: per-category switches, DND, quiet hours.

Single source of truth for "may we alert this user about X right now?".
Applied to offline push in utils/fcm.py; the web client mirrors the same
rules for in-app sound/popup (frontend/src/utils/quietHours.ts).

Categories: message (1-1), group, mention, channel, community, status, call.
Rules:
- is_muted (Do not disturb) silences everything, calls included.
- message_notifications is the master for message/group/mention.
- Each category has its own switch; a mention in a group still alerts
  when groups are off but mentions are on (that is the point of mentions).
- Quiet hours silence everything except calls (a ringing phone is the
  one alert people schedule around); DND still silences calls.
- Unknown category / missing settings row => allowed (historic default).
"""

from datetime import datetime, timedelta, timezone

CATEGORY_FIELDS = {
    "group": "notif_groups",
    "channel": "notif_channels",
    "community": "notif_communities",
    "status": "notif_status",
    "call": "notif_calls",
    "mention": "notif_mentions",
}


def _minutes(hhmm, fallback):
    try:
        h, m = str(hhmm).split(":")
        h, m = int(h), int(m)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h * 60 + m
    except (TypeError, ValueError):
        pass
    return fallback


def in_quiet_hours(settings, now_utc=None) -> bool:
    """True when the user's local time is inside their quiet window."""
    if not getattr(settings, "quiet_hours_enabled", False):
        return False
    start = _minutes(getattr(settings, "quiet_start", None), 22 * 60)
    end = _minutes(getattr(settings, "quiet_end", None), 7 * 60)
    if start == end:
        return False  # zero-length window = never quiet, not always
    now = now_utc or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    offset = getattr(settings, "quiet_utc_offset", 0) or 0
    local = now + timedelta(minutes=int(offset))
    cur = local.hour * 60 + local.minute
    if start < end:
        return start <= cur < end
    return cur >= start or cur < end  # window wraps midnight


def category_allowed(settings, category, now_utc=None) -> bool:
    if settings is None:
        return True
    if getattr(settings, "is_muted", False):
        return False
    if category in ("message", "group", "mention"):
        if getattr(settings, "message_notifications", True) is False:
            return False
    field = CATEGORY_FIELDS.get(category)
    if field and getattr(settings, field, True) is False:
        return False
    if category != "call" and in_quiet_hours(settings, now_utc):
        return False
    return True


def push_allowed(db, user_id, category, now_utc=None) -> bool:
    from app.models.settings import UserSettings

    s = db.query(UserSettings).filter_by(user_id=user_id).first()
    return category_allowed(s, category, now_utc)
