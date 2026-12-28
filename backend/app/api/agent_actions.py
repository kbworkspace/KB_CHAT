"""Phase 39/40: Kron Agent actions.

Turns a natural-language request into either a confirmable action card,
a read-only answer, a clarification, or ``kind: chat`` (normal Kronizen
AI chat handles it). Deterministic regex intent parsing runs first; the
configured AI provider is only a fallback intent extractor (JSON-only,
validated against the action allowlist, targets re-resolved server-side
by name — ids from the model are never trusted).

Safety contract:
- Every write action is planned with ``requires_confirmation=True`` and
  only runs via POST /actions/execute after the user confirms in the UI.
- Execute re-validates membership / role / block / slow-mode /
  only-admins server-side from the params it is given; plan params are
  treated as untrusted input, exactly like any other client payload.
- Read-only work (search, summarize, draft/rewrite/translate) answers
  directly in plan and never writes. Summaries/search exclude deleted,
  view-once and encrypted messages.
- Every execute/undo attempt is audit-logged (agent_action_logs),
  readable back own-rows-only via GET /actions/log. Log rows carry
  ``status`` ("ok"/"failed"), an ``ok`` boolean and ``created_at`` /
  ``timestamp`` (same instant, ISO-8601 UTC) for the frontend timeline.
- Phase 40 quick actions (summarize_today, unread_digest, find_media,
  draft_reply) are read-only answers: deterministic intents, no
  confirmation, membership-gated, capped, and audit-logged from plan
  so they appear in the timeline. Drafts are never sent.
"""

import json
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import and_, desc, func
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.database.connection import get_db
from app.models.agent import AgentActionLog
from app.models.channel import Channel, ChannelAdmin, ChannelPost
from app.models.conversation import Conversation, ConversationMember
from app.models.event import GroupEvent
from app.models.message import Attachment, Message
from app.models.poll import Poll, PollOption
from app.models.reminder import MessageReminder
from app.models.scheduled import ScheduledMessage
from app.models.settings import UserSettings
from app.models.status import Status, StatusCloseFriend
from app.models.user import BlockedUser, User
from app.schemas.common import success_response
from app.websocket.manager import manager

router = APIRouter(prefix="/api/ai/agent/actions", tags=["ai-agent-actions"])

WRITE_ACTIONS = {
    "send_message", "create_group", "create_poll", "create_event",
    "create_reminder", "schedule_message", "post_status", "post_channel",
    "mute_chat", "archive_chat", "pin_chat", "add_member",
    "set_theme", "set_wallpaper",
}
# Phase 40 read-only quick actions (answer kind, never confirm/send).
QUICK_ACTIONS = {
    "summarize_today", "unread_digest", "find_media", "draft_reply",
}
READ_ACTIONS = {
    "search_messages", "search_people", "summarize_chat",
    "draft", "rewrite", "translate",
} | QUICK_ACTIONS
ALL_ACTIONS = WRITE_ACTIONS | READ_ACTIONS

UNDO_ACTIONS = {
    "mute_chat", "archive_chat", "pin_chat", "set_theme", "set_wallpaper",
    "delete_message", "delete_group", "delete_poll", "delete_event",
    "delete_reminder", "delete_scheduled_message", "delete_status",
    "delete_channel_post", "remove_member",
}

THEMES = ("light", "dark", "system")


class ActionError(Exception):
    """Expected, user-facing failure (execute/undo report ok=False)."""


# --------------------------------------------------------------------------
# Request shapes
# --------------------------------------------------------------------------


class PlanRequest(BaseModel):
    text: str = ""
    current_conversation_id: Optional[int] = None


class ActionBody(BaseModel):
    type: str = ""
    params: dict = {}


class ExecuteRequest(BaseModel):
    action: ActionBody = ActionBody()


class UndoRequest(BaseModel):
    undo: ActionBody = ActionBody()


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------


def _now():
    return datetime.now(timezone.utc)


def _clip(text, limit=120):
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _clean_name(raw) -> str:
    name = str(raw or "").strip().strip("\"'“”‘’")
    name = re.sub(r"^(the|my)\s+", "", name, flags=re.I)
    name = re.sub(r"\s+(chat|group|conversation)$", "", name, flags=re.I)
    return name.strip(" .!?").lstrip("@").strip()


def _norm(s) -> str:
    return " ".join(str(s or "").strip().lower().split())


def _membership(db, conv_id, user_id):
    if not conv_id:
        return None
    return (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
    )


def _member_ids(db, conv_id):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]


def _other_user(db, conv, user_id):
    row = (
        db.query(ConversationMember)
        .filter(
            ConversationMember.conversation_id == conv.id,
            ConversationMember.user_id != user_id,
        )
        .first()
    )
    return db.query(User).filter_by(id=row.user_id).first() if row else None


def _conv_label(db, conv, user_id) -> str:
    if conv.is_group:
        return conv.title or "Untitled group"
    other = _other_user(db, conv, user_id)
    if other:
        return other.display_name or other.username
    return "Saved messages"


def _blocked_pair(db, a, b) -> bool:
    return (
        db.query(BlockedUser)
        .filter(
            ((BlockedUser.blocker_id == a) & (BlockedUser.blocked_id == b))
            | ((BlockedUser.blocker_id == b) & (BlockedUser.blocked_id == a))
        )
        .first()
        is not None
    )


def _match_pool(name, entries):
    """entries: [(keys_tuple, payload)]. Exact-key matches win over
    substring matches; returns the winning pool (possibly >1 = ambiguous)."""
    n = _norm(name)
    if not n:
        return []
    exact = [p for keys, p in entries if n in [_norm(k) for k in keys if k]]
    if exact:
        return exact
    partial = [
        p
        for keys, p in entries
        if any(k and (n in _norm(k) or _norm(k) in n) for k in keys)
    ]
    return partial


def _resolve_chat(db, user, name, current_conversation_id=None, group_only=False):
    """Resolve a chat/group/person name to one of the user's conversations.

    Returns dict(status=ok|ambiguous|notfound, conv, label, candidates).
    Candidates carry conversation_id so the caller can build complete,
    executable params for each choice.
    """
    name = _clean_name(name)
    if _norm(name) in ("", "here", "this", "this chat", "current", "current chat"):
        if current_conversation_id:
            conv = db.query(Conversation).filter_by(id=current_conversation_id).first()
            if conv and _membership(db, conv.id, user.id):
                if group_only and not conv.is_group:
                    return {"status": "notfound", "name": name}
                return {
                    "status": "ok",
                    "conv": conv,
                    "label": _conv_label(db, conv, user.id),
                }
        return {"status": "notfound", "name": name}
    rows = (
        db.query(Conversation)
        .join(
            ConversationMember,
            ConversationMember.conversation_id == Conversation.id,
        )
        .filter(ConversationMember.user_id == user.id)
        .all()
    )
    entries = []
    for conv in rows:
        if group_only and not conv.is_group:
            continue
        if conv.is_group:
            keys = (conv.title,)
            label = f"{conv.title or 'Untitled group'} (group)"
        else:
            other = _other_user(db, conv, user.id)
            if not other:
                continue
            keys = (other.display_name, other.username)
            label = f"{other.display_name or other.username} (@{other.username})"
        entries.append(
            (keys, {"conv": conv, "label": _conv_label(db, conv, user.id),
                    "candidate_label": label})
        )
    pool = _match_pool(name, entries)
    # De-dupe repeated conversations (join can repeat a row).
    seen, uniq = set(), []
    for p in pool:
        if p["conv"].id not in seen:
            seen.add(p["conv"].id)
            uniq.append(p)
    if len(uniq) == 1:
        return {"status": "ok", "conv": uniq[0]["conv"], "label": uniq[0]["label"]}
    if len(uniq) > 1:
        return {
            "status": "ambiguous",
            "name": name,
            "candidates": [
                {"label": p["candidate_label"], "conversation_id": p["conv"].id,
                 "target_label": p["label"]}
                for p in uniq[:6]
            ],
        }
    return {"status": "notfound", "name": name}


def _resolve_person(db, user, name):
    """Resolve a person by display name / username (any registered user)."""
    name = _clean_name(name)
    if not name:
        return {"status": "notfound", "name": name}
    users = db.query(User).filter(User.id != user.id).limit(500).all()
    entries = [
        ((u.display_name, u.username),
         {"user": u, "label": u.display_name or u.username,
          "candidate_label": f"{u.display_name or u.username} (@{u.username})"})
        for u in users
    ]
    pool = _match_pool(name, entries)
    if len(pool) == 1:
        return {"status": "ok", "user": pool[0]["user"], "label": pool[0]["label"]}
    if len(pool) > 1:
        return {
            "status": "ambiguous",
            "name": name,
            "candidates": [
                {"label": p["candidate_label"], "user_id": p["user"].id,
                 "target_label": p["label"]}
                for p in pool[:6]
            ],
        }
    return {"status": "notfound", "name": name}


def _resolve_channel(db, user, name):
    """Resolve a channel the user can post to (owner/admin). A name that
    only matches channels they cannot post to is reported separately so
    the answer can be honest about permission, not 'not found'."""
    name = _clean_name(name)
    channels = db.query(Channel).limit(500).all()
    entries = [((c.name,), {"channel": c, "label": c.name}) for c in channels]
    pool = _match_pool(name, entries)
    if not pool:
        return {"status": "notfound", "name": name}
    from app.services.channels import can_post

    postable = [p for p in pool if can_post(db, p["channel"], user.id)]
    if len(postable) == 1:
        return {"status": "ok", "channel": postable[0]["channel"],
                "label": postable[0]["label"]}
    if len(postable) > 1:
        return {
            "status": "ambiguous",
            "name": name,
            "candidates": [
                {"label": f"{p['label']} (channel)", "channel_id": p["channel"].id,
                 "target_label": p["label"]}
                for p in postable[:6]
            ],
        }
    return {"status": "forbidden", "name": name, "label": pool[0]["label"]}


# --------------------------------------------------------------------------
# Relative / loose time parsing
# --------------------------------------------------------------------------

_UNIT_SECONDS = {
    "minute": 60, "minutes": 60, "min": 60, "mins": 60,
    "hour": 3600, "hours": 3600, "hr": 3600, "hrs": 3600,
    "day": 86400, "days": 86400,
    "week": 604800, "weeks": 604800,
}


def parse_relative_time(text):
    """'in 30 minutes' / 'in 2 hours' / 'tomorrow' / ISO -> aware datetime
    in the future, else None. Used for reminders, scheduled messages and
    events; the exact instant is shown back in the action summary."""
    t = _norm(text)
    if not t:
        return None
    m = re.search(r"\bin\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)\b", t)
    if m:
        secs = int(m.group(1)) * _UNIT_SECONDS[m.group(2)]
        if secs > 0:
            return _now() + timedelta(seconds=secs)
    if "tomorrow" in t:
        base = _now() + timedelta(days=1)
        clock = re.search(r"\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", t)
        if clock:
            hour = int(clock.group(1)) % 12
            if clock.group(3) == "pm":
                hour += 12
            base = base.replace(hour=hour, minute=int(clock.group(2) or 0),
                                second=0, microsecond=0)
        return base
    if "tonight" in t:
        base = _now().replace(hour=20, minute=0, second=0, microsecond=0)
        return base if base > _now() else _now() + timedelta(hours=2)
    # Bare ISO date/datetime.
    m = re.search(r"\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2})?)?", t)
    if m:
        try:
            dt = datetime.fromisoformat(m.group(0).replace(" ", "T"))
        except ValueError:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt if dt > _now() else None
    return None


def _fmt_when(dt) -> str:
    if not dt:
        return ""
    delta = dt - _now()
    mins = int(delta.total_seconds() // 60)
    if mins < 60:
        rel = f"in {max(mins, 1)} min"
    elif mins < 60 * 24:
        rel = f"in {mins // 60}h {mins % 60}m" if mins % 60 else f"in {mins // 60}h"
    else:
        rel = f"in {mins // (60 * 24)} day(s)"
    return f"{rel} ({dt.strftime('%d %b %Y, %H:%M')} UTC)"


def _parse_iso_future(raw):
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt if dt > _now() else None


# --------------------------------------------------------------------------
# Deterministic intent parsing (regex first, AI only as fallback)
# --------------------------------------------------------------------------


def _split_names(raw):
    parts = re.split(r",|\band\b|&", str(raw or ""))
    return [_clean_name(p) for p in parts if _clean_name(p)]


def parse_intent(text):
    """Return an intent dict or None (None -> AI fallback -> kind chat)."""
    t = " ".join(str(text or "").split()).strip()
    if not t:
        return None
    low = t.lower()

    # --- Phase 40 quick actions (read-only answers, checked first so ---
    # --- e.g. "summarize today" is not a chat named "today") ------------
    _tamil_today = r"(?:inniki|iniki|innaikku|indru|indha\s+naal)"
    if (
        re.match(r"(?:summari[sz]e|summary of)\s+(?:my\s+)?today(?:'s)?"
                 r"(?:\s+(?:messages?|chats?|day))?[?.!]*$", t, re.I)
        or re.match(r"today(?:'s)?\s+(?:summary|summari[sz]e)[?.!]*$",
                    t, re.I)
        or re.match(rf"summari[sz]e\s+{_tamil_today}"
                    r"(?:\s+(?:messages?|chats?))?(?:\s+pannu)?[?.!]*$",
                    t, re.I)
        or re.match(rf"{_tamil_today}(?:\s+(?:messages?|chats?))?\s+"
                    r"(?:summari[sz]e|summary)(?:\s+pannu)?[?.!]*$",
                    t, re.I)
    ):
        return {"type": "summarize_today"}
    if (
        re.match(r"(?:show\s+|give\s+me\s+|get\s+)?(?:my\s+)?unread"
                 r"(?:\s+(?:digest|summary|messages?|chats?))?[?.!]*$",
                 t, re.I)
        or re.match(r"what(?:'s| is)\s+unread(?:\s+.*)?[?.!]*$", t, re.I)
        or re.match(r"any\s+unread(?:\s+(?:messages?|chats?))?[?.!]*$",
                    t, re.I)
    ):
        return {"type": "unread_digest"}
    m = re.match(
        r"(?:find|show|list|get|search(?:\s+for)?)\s+"
        r"(?:recent\s+|latest\s+)?(media|photos?|images?|videos?|files?)"
        r"(?:\s+in\s+(.+?))?[?.!]*$", t, re.I)
    if m:
        target = _clean_name(m.group(2)) if m.group(2) else ""
        if _norm(target) in ("chats", "all chats", "all", "messages",
                             "my chats", "my messages"):
            target = ""
        return {"type": "find_media", "target_name": target,
                "media_kind": m.group(1).lower()}
    m = re.match(
        r"(?:draft|write)\s+(?:a\s+)?reply"
        r"(?:\s+to\s+(.+?))?"
        r"(?:\s+for\s*[:\-]\s*(.+))?"
        r"(?:\s+(?:saying|about)\s+(.+))?[?.!]*$", t, re.I)
    if m:
        return {"type": "draft_reply",
                "target_name": _clean_name(m.group(1)) if m.group(1) else "",
                "text": (m.group(2) or m.group(3) or "").strip()}

    # --- theme / wallpaper -------------------------------------------------
    m = re.search(r"\b(?:set|change|switch|turn on|enable)?\s*(dark|light|system)\s*(?:mode|theme)\b", low)
    if m and ("theme" in low or "mode" in low):
        return {"type": "set_theme", "value": m.group(1)}
    m = re.search(r"\btheme\s+(?:to\s+)?(dark|light|system)\b", low)
    if m:
        return {"type": "set_theme", "value": m.group(1)}
    m = re.search(r"\bwallpaper\s+(?:to\s+)?([a-z0-9][a-z0-9 \-]*)$", low)
    if m:
        return {"type": "set_wallpaper",
                "value": m.group(1).strip().replace(" ", "-")}
    m = re.search(r"\bset\s+(?:the\s+)?wallpaper\s+(?:to\s+)?([a-z0-9][a-z0-9 \-]*)$", low)
    if m:
        return {"type": "set_wallpaper",
                "value": m.group(1).strip().replace(" ", "-")}

    # --- translate / rewrite / draft (read-only answers) -------------------
    m = re.match(r"translate\s+(.+?)\s+(?:to|into|in)\s+([a-zA-Z ]+)$", t, re.I)
    if m:
        return {"type": "translate", "text": m.group(1).strip(" \"'"),
                "language": m.group(2).strip()}
    m = re.match(r"(?:rewrite|rephrase|polish)\s+(?:this\s*)?[:\-]?\s*(.+)$", t, re.I)
    if m and len(m.group(1)) > 2:
        return {"type": "rewrite", "text": m.group(1).strip(" \"'")}
    # Draft only with an explicit message noun, so "write a poem" stays
    # normal chat instead of being hijacked into an action.
    m = re.match(r"(?:draft|write)\s+(?:a\s+)?(?:message|reply|text|note)\s*(?:saying|about|for|to)?\s*[:\-]?\s*(.+)$", t, re.I)
    if m:
        return {"type": "draft", "text": m.group(1).strip()}

    # --- summarize ----------------------------------------------------------
    m = re.match(r"(?:summari[sz]e|summary of|catch me up on)\s+(?:the\s+)?(.+?)(?:\s+chat|\s+group)?$", t, re.I)
    if m:
        return {"type": "summarize_chat", "target_name": _clean_name(m.group(1))}

    # --- search -------------------------------------------------------------
    m = re.match(r"(?:search|find)\s+(?:for\s+)?(?:people|users|contacts|person)\s+(?:named\s+|called\s+)?(.+)$", t, re.I)
    if m:
        return {"type": "search_people", "query": m.group(1).strip()}
    # Bare "find ..." is normal chat ("find a restaurant"); only an
    # explicit search verb or message context means message search.
    m = re.match(r"(?:search\s+(?:messages?\s+)?(?:for\s+)?|find\s+messages?\s+(?:for\s+)?)(.+)$", t, re.I)
    if m:
        q = m.group(1).strip()
        q = re.sub(r"\s+in\s+(?:my\s+)?(?:chats?|messages?)$", "", q, flags=re.I)
        if q:
            return {"type": "search_messages", "query": q.strip(" \"'")}

    # --- reminder -----------------------------------------------------------
    m = re.match(r"remind me\s+(.+)$", t, re.I)
    if m:
        rest = m.group(1).strip()
        when = parse_relative_time(rest)
        body = re.sub(r"\bin\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?)\b",
                      "", rest, flags=re.I)
        body = re.sub(r"\b(tomorrow|tonight)\b", "", body, flags=re.I)
        body = re.sub(r"^(?:to\s+|that\s+)", "", body.strip(" ,"), flags=re.I)
        return {"type": "create_reminder", "text": body.strip(" ,") or "Reminder",
                "when_text": rest,
                "fire_at": when.isoformat() if when else None}

    # --- schedule message ---------------------------------------------------
    m = re.match(
        r"schedule\s+(?:a\s+)?message\s+(?:to\s+)?(.+?)\s+"
        r"(in\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|tomorrow|tonight)"
        r"\s*[:\-]\s*(.+)$", t, re.I)
    if m:
        when = parse_relative_time(m.group(2))
        return {"type": "schedule_message", "target_name": _clean_name(m.group(1)),
                "content": m.group(3).strip(),
                "scheduled_at": when.isoformat() if when else None,
                "when_text": m.group(2)}
    m = re.match(
        r"schedule\s+[\"'](.+?)[\"']\s+to\s+(.+?)\s+"
        r"(in\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|tomorrow|tonight)$",
        t, re.I)
    if m:
        when = parse_relative_time(m.group(3))
        return {"type": "schedule_message", "target_name": _clean_name(m.group(2)),
                "content": m.group(1).strip(),
                "scheduled_at": when.isoformat() if when else None,
                "when_text": m.group(3)}

    # --- poll ---------------------------------------------------------------
    m = re.match(
        r"(?:create\s+|start\s+|post\s+)?poll\s*(?:in\s+(.+?)\s*)?[:\-]\s*(.+)$",
        t, re.I)
    if m:
        target = _clean_name(m.group(1)) if m.group(1) else ""
        rest = m.group(2).strip()
        # "Question? option1 / option2" or "Question? options: a, b"
        qm = re.match(r"(.+?\?)\s*(?:options?\s*[:\-]\s*)?(.+)$", rest)
        if qm:
            options = [o.strip() for o in re.split(r"/|,|\bor\b", qm.group(2))
                       if o.strip()]
            return {"type": "create_poll", "target_name": target,
                    "question": qm.group(1).strip(), "options": options}
        return {"type": "create_poll", "target_name": target,
                "question": rest, "options": []}

    # --- event --------------------------------------------------------------
    m = re.match(
        r"(?:create\s+|add\s+|schedule\s+)?event\s*(?:in\s+(.+?)\s*)?[:\-]\s*(.+)$",
        t, re.I)
    if m:
        target = _clean_name(m.group(1)) if m.group(1) else ""
        title = m.group(2).strip()
        when = parse_relative_time(title)
        title = re.sub(
            r"\s+(in\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?)|tomorrow|tonight)\b.*$",
            "", title, flags=re.I).strip(" ,")
        return {"type": "create_event", "target_name": target,
                "title": title or "Event",
                "event_date": when.isoformat() if when else None,
                "when_text": m.group(2)}

    # --- create group ---------------------------------------------------------
    m = re.match(
        r"(?:create|make|start)\s+(?:a\s+)?group\s+(?:named\s+|called\s+)?"
        r"[\"']?(.+?)[\"']?(?:\s+with\s+(.+))?$", t, re.I)
    if m:
        return {"type": "create_group", "title": m.group(1).strip(" \"'"),
                "member_names": _split_names(m.group(2)) if m.group(2) else []}

    # --- add member -----------------------------------------------------------
    m = re.match(r"add\s+(.+?)\s+to\s+(?:the\s+)?(?:group\s+)?(.+)$", t, re.I)
    if m:
        return {"type": "add_member", "member_name": _clean_name(m.group(1)),
                "target_name": _clean_name(m.group(2))}

    # --- post status / channel ------------------------------------------------
    m = re.match(r"(?:post|set|put)\s+(?:a\s+)?status\s*[:\-]?\s*(.+)$", t, re.I)
    if m:
        return {"type": "post_status", "content": m.group(1).strip(" \"'")}
    m = re.match(
        r"(?:post|send)\s+(?:to\s+)?(?:the\s+)?channel\s+(.+?)\s*[:\-]\s*(.+)$",
        t, re.I)
    if m:
        return {"type": "post_channel", "target_name": _clean_name(m.group(1)),
                "content": m.group(2).strip()}
    m = re.match(r"post\s+[\"'](.+?)[\"']\s+(?:to|in)\s+(?:the\s+)?channel\s+(.+)$",
                 t, re.I)
    if m:
        return {"type": "post_channel", "target_name": _clean_name(m.group(2)),
                "content": m.group(1).strip()}

    # --- mute / archive / pin ---------------------------------------------------
    m = re.match(r"(unmute|mute|unarchive|archive|unpin|pin)\s+(?:the\s+)?(.+?)(?:\s+chat|\s+group)?$",
                 t, re.I)
    if m:
        verb = m.group(1).lower()
        kind = {"mute": "mute_chat", "unmute": "mute_chat",
                "archive": "archive_chat", "unarchive": "archive_chat",
                "pin": "pin_chat", "unpin": "pin_chat"}[verb]
        return {"type": kind, "target_name": _clean_name(m.group(2)),
                "value": not verb.startswith("un")}

    # --- send message -----------------------------------------------------------
    m = re.match(r"send\s+[\"'](.+?)[\"']\s+to\s+(.+)$", t, re.I)
    if m:
        return {"type": "send_message", "target_name": _clean_name(m.group(2)),
                "content": m.group(1).strip()}
    m = re.match(r"(?:send|message|text|tell)\s+(?:a\s+message\s+to\s+|to\s+)?(.+?)\s*[:\-]\s*(.+)$",
                 t, re.I)
    if m:
        return {"type": "send_message", "target_name": _clean_name(m.group(1)),
                "content": m.group(2).strip()}
    m = re.match(r"(?:message|text|tell)\s+(.+?)\s+(?:saying|that)\s+(.+)$", t, re.I)
    if m:
        return {"type": "send_message", "target_name": _clean_name(m.group(1)),
                "content": m.group(2).strip()}
    m = re.match(r"send\s+(.+?)\s+to\s+(.+)$", t, re.I)
    if m:
        return {"type": "send_message", "target_name": _clean_name(m.group(2)),
                "content": m.group(1).strip()}
    return None


# --------------------------------------------------------------------------
# Plan building: intent -> action card / answer / clarify
# --------------------------------------------------------------------------


def _action(type_, title, summary, params):
    return {
        "kind": "action",
        "action": {
            "type": type_,
            "title": title,
            "summary": summary,
            "params": params,
            "requires_confirmation": type_ in WRITE_ACTIONS,
            "destructive": False,
        },
    }


def _answer(text):
    return {"kind": "answer", "answer": text}


def _clarify(question, action_type, title, candidates):
    """candidates: [{label, params}] with complete executable params.
    The action shell carries the type so the UI can execute
    {type: action.type, params: chosen_candidate.params}."""
    return {
        "kind": "clarify",
        "answer": question,
        "action": {
            "type": action_type,
            "title": title,
            "summary": question,
            "params": {},
            "requires_confirmation": action_type in WRITE_ACTIONS,
            "destructive": False,
        },
        "candidates": candidates,
    }


def _chat_target(db, user, intent, current_id, group_only=False,
                 allow_person=False):
    """Resolve intent target. Returns (extra_params, label) on success or
    a ready-made clarify/answer plan dict."""
    name = intent.get("target_name") or ""
    res = _resolve_chat(db, user, name, current_id, group_only=group_only)
    if res["status"] == "ok":
        return ({"conversation_id": res["conv"].id,
                 "target_label": res["label"]}, res["label"])
    if res["status"] == "ambiguous":
        return ("__clarify__", res)
    if allow_person:
        pres = _resolve_person(db, user, name)
        if pres["status"] == "ok":
            return ({"user_id": pres["user"].id,
                     "target_label": pres["label"]}, pres["label"])
        if pres["status"] == "ambiguous":
            return ("__clarify__", pres)
    return ("__notfound__", name)


def _target_plan(db, user, intent, current_id, *, action_type, title,
                 base_params, summary_fn, group_only=False,
                 allow_person=False):
    """Shared plan path for actions aimed at one chat/person."""
    got = _chat_target(db, user, intent, current_id, group_only=group_only,
                       allow_person=allow_person)
    if got[0] == "__clarify__":
        res = got[1]
        candidates = []
        for cand in res["candidates"]:
            params = dict(base_params)
            if cand.get("conversation_id"):
                params["conversation_id"] = cand["conversation_id"]
            if cand.get("user_id"):
                params["user_id"] = cand["user_id"]
            params["target_label"] = cand.get("target_label") or cand["label"]
            candidates.append({"label": cand["label"], "params": params})
        return _clarify(
            f"Which one do you mean by “{res.get('name')}”?",
            action_type, title, candidates)
    if got[0] == "__notfound__":
        name = got[1]
        if not name:
            return _answer(
                "Which chat should I use? Open the chat first, or name it — "
                "for example “mute Family”.")
        return _answer(
            f"I couldn't find a chat or person matching “{name}” in your "
            "Kronizen chats. Check the name and try again.")
    extra, label = got
    params = {**base_params, **extra}
    return _action(action_type, title, summary_fn(label), params)


async def _ai_text(prompt_messages):
    """Live-provider text or None (help-guide/offline/failure = None so
    callers can answer honestly instead of inventing output)."""
    try:
        from app.ai.provider import ai_status_info, get_ai_provider

        if not ai_status_info().get("live"):
            return None
        provider = get_ai_provider()
        # OpenAICompatibleProvider.chat() silently falls back to the
        # canned help-guide on provider errors; call the completion
        # directly so a failure is honest (None) instead of fake output.
        if getattr(provider, "api_key", None) and hasattr(
                provider, "_chat_completion"):
            reply = await provider._chat_completion(
                prompt_messages, temperature=0.2, timeout_s=30)
        else:
            reply = await provider.chat(prompt_messages)
        reply = (reply or "").strip()
        return reply or None
    except Exception as e:
        print(f"[agent-actions] provider failed: {e}")
        return None


# --------------------------------------------------------------------------
# Phase 40 quick actions (read-only answers)
# --------------------------------------------------------------------------

_MEDIA_TYPES = {
    "media": ("image", "video", "file"),
    "photo": ("image",), "photos": ("image",),
    "image": ("image",), "images": ("image",),
    "video": ("video",), "videos": ("video",),
    "file": ("file",), "files": ("file",),
}
_TYPE_LABEL = {"image": "Photo", "video": "Video", "file": "File",
               "voice": "Voice message", "text": "Message", "ai": "Message"}


def _visible(query):
    """Exclude deleted / view-once / encrypted (NULL reads as False)."""
    return query.filter(
        Message.is_deleted.isnot(True),
        Message.view_once.isnot(True),
        Message.is_encrypted.isnot(True),
    )


def _my_chats(db, user):
    """[(membership, conversation, label)] for chats the user is in."""
    memberships = (
        db.query(ConversationMember).filter_by(user_id=user.id).all()
    )
    out = []
    for mem in memberships:
        conv = db.query(Conversation).filter_by(
            id=mem.conversation_id).first()
        if conv:
            out.append((mem, conv, _conv_label(db, conv, user.id)))
    return out


def _sender_name(db, cache, sender_id):
    if not sender_id:
        return "Kronizen AI"
    if sender_id not in cache:
        sender = db.query(User).filter_by(id=sender_id).first()
        cache[sender_id] = (
            (sender.display_name or sender.username) if sender else "Someone"
        )
    return cache[sender_id]


def _fmt_dt(dt) -> str:
    if not dt:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%d %b %Y, %H:%M UTC")


def _preview(msg) -> str:
    """One-line preview that never leaks view-once/encrypted content."""
    if getattr(msg, "view_once", None):
        return "[View-once message]"
    if getattr(msg, "is_encrypted", None):
        return "[Encrypted message]"
    if msg.message_type in ("image", "video", "file", "voice"):
        label = f"[{_TYPE_LABEL.get(msg.message_type, 'Media')}]"
        caption = (msg.content or "").strip()
        if caption and not caption.lower().startswith(
                ("http://", "https://", "data:")):
            return f"{label} {_clip(caption, 80)}"
        return label
    return _clip(msg.content, 100) or "[Message]"


def _quick_chat(db, user, intent, current_id):
    """Resolve an optional quick-action chat target.

    Returns (conv, label, membership) on success, (None, None, None)
    when no chat was named, or an answer dict when a named chat is
    ambiguous / not one of the user's chats (membership gate: chats
    the user is not in are simply not found, nothing leaks).
    """
    name = (intent.get("target_name") or "").strip()
    if name:
        res = _resolve_chat(db, user, name, current_id)
        if res["status"] == "ok":
            return (res["conv"], res["label"],
                    _membership(db, res["conv"].id, user.id))
        if res["status"] == "ambiguous":
            labels = ", ".join(c["label"] for c in res["candidates"])
            return _answer(
                f"“{name}” matches more than one of your chats: {labels}. "
                "Please use the full chat name.")
        return _answer(
            f"I couldn't find a chat matching “{name}” in your Kronizen "
            "chats. Check the name and try again.")
    if current_id and intent.get("scoped_to_current"):
        conv = db.query(Conversation).filter_by(id=current_id).first()
        mem = _membership(db, current_id, user.id) if conv else None
        if conv and mem:
            return conv, _conv_label(db, conv, user.id), mem
        return _answer("You're not a member of that chat.")
    return None, None, None


async def _summarize_today(db, user):
    chats = _my_chats(db, user)
    if not chats:
        return _answer("You have no chats yet, so there's nothing to "
                       "summarize today.")
    cleared = {mem.conversation_id: (mem.cleared_before_id or 0)
               for mem, _c, _l in chats}
    labels = {conv.id: label for _m, conv, label in chats}
    now = _now()
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    # Coarse SQL window, exact day check in Python (naive/aware safe).
    rows = _visible(
        db.query(Message).filter(
            Message.conversation_id.in_(list(labels)),
            Message.created_at >= start - timedelta(days=2),
            Message.message_type != "system",
        )
    ).order_by(desc(Message.id)).limit(1000).all()
    msgs = []
    for msg in rows:
        if msg.id <= cleared.get(msg.conversation_id, 0):
            continue
        created = msg.created_at
        if created is None:
            continue
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        if start <= created < start + timedelta(days=1):
            msgs.append(msg)
    msgs.reverse()  # oldest first
    if not msgs:
        return _answer("No messages today yet in your chats.")
    counts = {}
    for msg in msgs:
        counts[msg.conversation_id] = counts.get(msg.conversation_id, 0) + 1
    ranked = sorted(counts.items(), key=lambda kv: -kv[1])
    header = (f"Today so far ({start.strftime('%d %b %Y')}, UTC): "
              f"{len(msgs)} message(s) across {len(ranked)} chat(s).")
    count_lines = [f"• {labels[cid]}: {n}" for cid, n in ranked[:10]]
    if len(ranked) > 10:
        count_lines.append(f"• …and {len(ranked) - 10} more chat(s)")
    cache = {}
    text_lines = [
        f"[{labels[m.conversation_id]}] "
        f"{_sender_name(db, cache, m.sender_id)}: {_clip(m.content, 200)}"
        for m in msgs
        if m.message_type in ("text", "ai") and (m.content or "").strip()
    ]
    head = header + "\n" + "\n".join(count_lines)
    if text_lines:
        ai = await _ai_text([
            {"role": "system", "content":
             "Summarize today's chat messages in under 120 words: main "
             "topics, decisions, and anything someone still needs to do. "
             "Plain text."},
            {"role": "user", "content": "\n".join(text_lines[-80:])},
        ])
        if ai:
            return _answer(f"{head}\n\n{ai}")
        recent = "\n".join(f"• {_clip(line, 140)}"
                           for line in text_lines[-6:])
        return _answer(
            f"{head}\n\nAI summary unavailable right now — "
            f"here are the latest messages:\n{recent}")
    return _answer(f"{head}\n\nNo text messages today to summarize — "
                   "only media or other message types.")


def _unread_digest(db, user):
    chats = _my_chats(db, user)
    if not chats:
        return _answer("You have no chats yet, so nothing is unread.")
    labels = {conv.id: label for _m, conv, label in chats}
    # Same unread definition as the chat list: after the read cursor
    # and clear watermark, not sent by me, not deleted.
    unread_join = and_(
        Message.conversation_id == ConversationMember.conversation_id,
        Message.id > func.coalesce(
            ConversationMember.last_read_message_id, 0),
        Message.id > func.coalesce(ConversationMember.cleared_before_id, 0),
        Message.sender_id != user.id,
        Message.is_deleted.isnot(True),
    )
    rows = (
        db.query(ConversationMember.conversation_id,
                 func.count(Message.id))
        .join(Message, unread_join)
        .filter(ConversationMember.user_id == user.id)
        .group_by(ConversationMember.conversation_id)
        .all()
    )
    rows = [(cid, n) for cid, n in rows if n > 0 and cid in labels]
    if not rows:
        return _answer("You're all caught up — no unread messages.")
    rows.sort(key=lambda kv: -kv[1])
    total = sum(n for _cid, n in rows)
    memberships = {mem.conversation_id: mem for mem, _c, _l in chats}
    cache = {}
    lines = [f"You have {total} unread message(s) in {len(rows)} chat(s):"]
    for cid, n in rows[:10]:
        mem = memberships[cid]
        latest = (
            db.query(Message)
            .filter(
                Message.conversation_id == cid,
                Message.id > (mem.last_read_message_id or 0),
                Message.id > (mem.cleared_before_id or 0),
                Message.sender_id != user.id,
                Message.is_deleted.isnot(True),
            )
            .order_by(desc(Message.id))
            .first()
        )
        line = f"• {labels[cid]}: {n} unread"
        if latest is not None:
            line += (f" — latest from "
                     f"{_sender_name(db, cache, latest.sender_id)}: "
                     f"{_preview(latest)}")
        lines.append(line)
    if len(rows) > 10:
        lines.append(f"• …and {len(rows) - 10} more chat(s) with unread "
                     "messages")
    return _answer("\n".join(lines))


def _find_media(db, user, intent, current_id):
    got = _quick_chat(db, user, intent, current_id)
    if isinstance(got, dict):
        return got
    conv, label, _mem = got
    chats = _my_chats(db, user)
    if conv is not None:
        chats = [c for c in chats if c[1].id == conv.id]
    if not chats:
        return _answer("You have no chats to look for media in yet.")
    cleared = {mem.conversation_id: (mem.cleared_before_id or 0)
               for mem, _c, _l in chats}
    labels = {c.id: lbl for _m, c, lbl in chats}
    kind = _norm(intent.get("media_kind")) or "media"
    types = _MEDIA_TYPES.get(kind, _MEDIA_TYPES["media"])
    rows = _visible(
        db.query(Message).filter(
            Message.conversation_id.in_(list(labels)),
            Message.message_type.in_(types),
        )
    ).order_by(desc(Message.id)).limit(100).all()
    msgs = [m for m in rows
            if m.id > cleared.get(m.conversation_id, 0)][:10]
    scope = f" in {label}" if label else ""
    if not msgs:
        return _answer(f"No recent media found{scope}.")
    filenames = {}
    for att in (db.query(Attachment)
                .filter(Attachment.message_id.in_([m.id for m in msgs]))
                .all()):
        filenames.setdefault(att.message_id, att.original_filename)
    cache = {}
    lines = [f"Recent media{scope}:"]
    for msg in msgs:
        name = filenames.get(msg.id)
        caption = (msg.content or "").strip()
        detail = ""
        if name:
            detail = f" — {_clip(name, 80)}"
        elif caption and not caption.lower().startswith(
                ("http://", "https://", "data:")):
            detail = f" — {_clip(caption, 80)}"
        lines.append(
            f"• [{labels[msg.conversation_id]}] "
            f"{_sender_name(db, cache, msg.sender_id)} — "
            f"{_TYPE_LABEL.get(msg.message_type, 'Media')}, "
            f"{_fmt_dt(msg.created_at)}{detail}")
    return _answer("\n".join(lines))


async def _draft_reply(db, user, intent, current_id):
    got = _quick_chat(db, user, intent, current_id)
    if isinstance(got, dict):
        return got
    conv, label, mem = got
    # Bare "draft a reply" inside an open chat drafts for that chat.
    if conv is None and current_id:
        open_conv = db.query(Conversation).filter_by(id=current_id).first()
        open_mem = (_membership(db, current_id, user.id)
                    if open_conv else None)
        if open_conv and open_mem:
            conv, mem = open_conv, open_mem
            label = _conv_label(db, conv, user.id)
    context = (intent.get("text") or "").strip()
    if conv is not None and not context:
        latest = _visible(
            db.query(Message).filter(
                Message.conversation_id == conv.id,
                Message.id > ((mem.cleared_before_id or 0) if mem else 0),
                Message.sender_id.isnot(None),
                Message.sender_id != user.id,
                Message.message_type.in_(("text", "ai")),
            )
        ).order_by(desc(Message.id)).first()
        if latest is not None and (latest.content or "").strip():
            context = latest.content.strip()
        else:
            return _answer(
                f"I couldn't find a recent message in {label} to reply "
                "to. Paste the message like “draft a reply for: …” and "
                "I'll draft one.")
    to_bit = f" to {label}" if label else ""
    if context:
        ai = await _ai_text([{"role": "user", "content":
            "Draft a short, natural reply to the following message. "
            "Reply with only the draft text, nothing else.\n\n"
            + context[:2000]}])
        if ai:
            return _answer(f"Draft reply{to_bit} (not sent):\n{ai}")
        low = context.lower()
        if "thank" in low:
            draft = "You're welcome! Happy to help."
        elif "?" in context:
            draft = ("Thanks for asking — let me check and I'll get "
                     "back to you soon.")
        elif re.search(r"\b(hi|hello|hey)\b", low):
            draft = "Hi! How are you?"
        else:
            draft = ("Thanks for your message. I got it — I'll reply "
                     "properly soon.")
        return _answer(
            f"Here's a draft reply{to_bit} — not sent. (AI is "
            f"unavailable right now, so this is a simple template.)"
            f"\n\n{draft}")
    return _answer(
        "Here's a draft reply — not sent. (Simple template; say "
        "“draft a reply to <chat>” or “draft a reply for: <message>” "
        "for a closer draft.)\n\n"
        "Hi, thanks for your message. I'll check and get back to you "
        "soon.")


async def _read_only_answer(db, user, intent, current_id):
    type_ = intent["type"]
    if type_ == "summarize_today":
        return await _summarize_today(db, user)
    if type_ == "unread_digest":
        return _unread_digest(db, user)
    if type_ == "find_media":
        return _find_media(db, user, intent, current_id)
    if type_ == "draft_reply":
        return await _draft_reply(db, user, intent, current_id)
    if type_ == "search_people":
        q = (intent.get("query") or "").strip()
        if not q:
            return _answer("Who should I search for?")
        res = _resolve_person(db, user, q)
        users = (
            db.query(User)
            .filter(User.id != user.id)
            .filter(
                (User.display_name.ilike(f"%{q}%"))
                | (User.username.ilike(f"%{q}%"))
            )
            .limit(10)
            .all()
        )
        if not users:
            return _answer(f"No people found matching “{q}”.")
        lines = [f"People matching “{q}”:"]
        lines += [f"• {u.display_name or u.username} (@{u.username})"
                  for u in users]
        return _answer("\n".join(lines))
    if type_ == "search_messages":
        q = (intent.get("query") or "").strip()
        if not q:
            return _answer("What should I search for in your messages?")
        my_conv_ids = [
            r[0]
            for r in db.query(ConversationMember.conversation_id)
            .filter_by(user_id=user.id)
            .all()
        ]
        if not my_conv_ids:
            return _answer("You have no chats to search yet.")
        msgs = (
            db.query(Message)
            .filter(
                Message.conversation_id.in_(my_conv_ids),
                Message.is_deleted == False,  # noqa: E712
                Message.view_once == False,  # noqa: E712
                Message.is_encrypted == False,  # noqa: E712
                Message.content.ilike(f"%{q}%"),
            )
            .order_by(desc(Message.id))
            .limit(10)
            .all()
        )
        if not msgs:
            return _answer(f"No messages found matching “{q}”.")
        lines = [f"Messages matching “{q}”:"]
        for msg in msgs:
            conv = db.query(Conversation).filter_by(id=msg.conversation_id).first()
            label = _conv_label(db, conv, user.id) if conv else "Chat"
            sender = (
                db.query(User).filter_by(id=msg.sender_id).first()
                if msg.sender_id else None
            )
            who = (sender.display_name or sender.username) if sender else "Kronizen AI"
            lines.append(f"• [{label}] {who}: {_clip(msg.content, 140)}")
        return _answer("\n".join(lines))
    if type_ == "summarize_chat":
        got = _chat_target(db, user, intent, current_id)
        if got[0] == "__clarify__":
            res = got[1]
            return _clarify(
                f"Which chat should I summarize — “{res.get('name')}” matches "
                "more than one?",
                "summarize_chat", "Summarize chat",
                [{"label": c["label"],
                  "params": {"conversation_id": c["conversation_id"],
                             "target_label": c.get("target_label")}}
                 for c in res["candidates"]])
        if got[0] == "__notfound__":
            return _answer(
                f"I couldn't find a chat matching “{got[1]}” to summarize.")
        extra, label = got
        msgs = (
            db.query(Message)
            .filter(
                Message.conversation_id == extra["conversation_id"],
                Message.is_deleted == False,  # noqa: E712
                Message.view_once == False,  # noqa: E712
                Message.is_encrypted == False,  # noqa: E712
                Message.message_type.in_(("text", "ai")),
            )
            .order_by(desc(Message.id))
            .limit(50)
            .all()
        )
        msgs = [m for m in reversed(msgs) if (m.content or "").strip()]
        if not msgs:
            return _answer(f"There's nothing to summarize in {label} yet.")
        transcript_lines = []
        senders = {}
        for msg in msgs:
            sender = (
                db.query(User).filter_by(id=msg.sender_id).first()
                if msg.sender_id else None
            )
            who = (sender.display_name or sender.username) if sender else "Kronizen AI"
            senders[who] = senders.get(who, 0) + 1
            transcript_lines.append(f"{who}: {_clip(msg.content, 300)}")
        ai = await _ai_text([
            {"role": "system", "content":
             "Summarize this chat transcript in under 120 words: main topics, "
             "decisions, and anything someone still needs to do. Plain text."},
            {"role": "user", "content": "\n".join(transcript_lines)},
        ])
        if ai:
            return _answer(f"Summary of {label}:\n{ai}")
        # Honest extractive fallback — no invented summary.
        who_list = ", ".join(
            f"{name} ({n})" for name, n in
            sorted(senders.items(), key=lambda kv: -kv[1]))
        recent = "\n".join(f"• {_clip(line, 140)}"
                           for line in transcript_lines[-5:])
        return _answer(
            f"Quick look at {label} (AI summary unavailable right now): "
            f"{len(msgs)} recent messages from {who_list}.\n"
            f"Latest messages:\n{recent}")
    if type_ in ("draft", "rewrite", "translate"):
        text = (intent.get("text") or "").strip()
        if not text:
            return _answer("Give me the text and I'll work on it.")
        if type_ == "translate":
            lang = (intent.get("language") or "English").strip()
            prompt = (f"Translate the following text to {lang}. "
                      "Reply with only the translation.\n\n" + text)
            unavailable = (
                f"I can't translate to {lang} right now — the AI provider "
                "isn't available on this server. Try again later.")
        elif type_ == "rewrite":
            prompt = ("Rewrite the following message clearly and politely, "
                      "keeping its meaning. Reply with only the rewritten "
                      "text.\n\n" + text)
            unavailable = ("I can't rewrite that right now — the AI provider "
                           "isn't available on this server. Try again later.")
        else:
            prompt = ("Draft a short, natural message based on this request. "
                      "Reply with only the message text.\n\n" + text)
            unavailable = ("I can't draft that right now — the AI provider "
                           "isn't available on this server. Try again later.")
        ai = await _ai_text([{"role": "user", "content": prompt}])
        return _answer(ai if ai else unavailable)
    return {"kind": "chat"}


async def build_plan(db, user, intent, current_id):
    type_ = intent.get("type")
    if type_ in READ_ACTIONS:
        return await _read_only_answer(db, user, intent, current_id)
    if type_ == "send_message":
        content = (intent.get("content") or "").strip()
        if not content:
            return _answer("What message should I send?")
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title="Send message",
            base_params={"content": content[:5000]},
            summary_fn=lambda label: f"Send to {label}: “{_clip(content)}”",
            allow_person=True)
    if type_ == "schedule_message":
        content = (intent.get("content") or "").strip()
        when = _parse_iso_future(intent.get("scheduled_at")) or \
            parse_relative_time(intent.get("when_text") or "")
        if not content:
            return _answer("What message should I schedule?")
        if not when:
            return _answer(
                "When should I send it? Try “schedule message to Ravi "
                "in 2 hours: hello”.")
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title="Schedule message",
            base_params={"content": content[:5000],
                         "scheduled_at": when.isoformat()},
            summary_fn=lambda label: (
                f"Schedule to {label} {_fmt_when(when)}: “{_clip(content)}”"),
            allow_person=False)
    if type_ == "create_poll":
        question = (intent.get("question") or "").strip()
        options = [str(o).strip() for o in (intent.get("options") or [])
                   if str(o).strip()][:10]
        if not question:
            return _answer("What should the poll ask?")
        if len(options) < 2:
            return _answer(
                "A poll needs at least 2 options — try “poll in Family: "
                "Pizza tonight? Yes / No”.")
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title="Create poll",
            base_params={"question": question[:500], "options": options},
            summary_fn=lambda label: (
                f"Poll in {label}: “{_clip(question)}” "
                f"({', '.join(options)})"))
    if type_ == "create_event":
        title = (intent.get("title") or "").strip() or "Event"
        when = _parse_iso_future(intent.get("event_date")) or \
            parse_relative_time(intent.get("when_text") or "") or \
            (_now() + timedelta(days=1))
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title="Create event",
            base_params={"title": title[:200],
                         "event_date": when.isoformat(),
                         "description": intent.get("description"),
                         "location": intent.get("location")},
            summary_fn=lambda label: (
                f"Event in {label}: “{_clip(title)}” {_fmt_when(when)}"))
    if type_ == "create_group":
        title = (intent.get("title") or "").strip()
        if not title:
            return _answer("What should the group be called?")
        member_ids, member_names, labels = [], [], []
        for name in intent.get("member_names") or []:
            res = _resolve_person(db, user, name)
            if res["status"] == "ok":
                member_ids.append(res["user"].id)
                labels.append(res["label"])
            elif res["status"] == "ambiguous":
                remaining = [n for n in intent["member_names"]
                             if n != name]
                candidates = []
                for cand in res["candidates"]:
                    candidates.append({
                        "label": cand["label"],
                        "params": {
                            "title": title,
                            "member_ids": member_ids + [cand["user_id"]],
                            "member_names": remaining,
                        },
                    })
                return _clarify(
                    f"Which “{name}” should I add to {title}?",
                    type_, "Create group", candidates)
            else:
                member_names.append(name)
        params = {"title": title[:100], "member_ids": member_ids,
                  "member_names": member_names}
        summary = f"Create group “{_clip(title)}”"
        if labels:
            summary += f" with {', '.join(labels)}"
        if member_names:
            summary += f" (couldn't find: {', '.join(member_names)})"
        return _action(type_, "Create group", summary, params)
    if type_ == "create_reminder":
        text = (intent.get("text") or "").strip() or "Reminder"
        when = _parse_iso_future(intent.get("fire_at")) or \
            parse_relative_time(intent.get("when_text") or "")
        if not when:
            return _answer(
                "When should I remind you? Try “remind me in 30 minutes "
                "to call mom”.")
        params = {"text": text[:500], "fire_at": when.isoformat()}
        if current_id and _membership(db, current_id, user.id):
            params["conversation_id"] = current_id
        return _action(
            type_, "Create reminder",
            f"Remind you {_fmt_when(when)}: “{_clip(text)}”", params)
    if type_ == "post_status":
        content = (intent.get("content") or "").strip()
        if not content:
            return _answer("What should your status say?")
        return _action(type_, "Post status",
                       f"Post status: “{_clip(content)}”",
                       {"content": content[:1000]})
    if type_ == "post_channel":
        content = (intent.get("content") or "").strip()
        if not content:
            return _answer("What should the channel post say?")
        res = _resolve_channel(db, user, intent.get("target_name") or "")
        if res["status"] == "ok":
            return _action(
                type_, "Post to channel",
                f"Post to {res['label']}: “{_clip(content)}”",
                {"channel_id": res["channel"].id,
                 "target_label": res["label"], "content": content[:2000]})
        if res["status"] == "ambiguous":
            return _clarify(
                f"Which channel do you mean by “{res.get('name')}”?",
                type_, "Post to channel",
                [{"label": c["label"],
                  "params": {"channel_id": c["channel_id"],
                             "target_label": c.get("target_label"),
                             "content": content[:2000]}}
                 for c in res["candidates"]])
        if res["status"] == "forbidden":
            return _answer(
                f"You can't post to {res['label']} — only its owner or an "
                "admin can post there.")
        return _answer(
            f"I couldn't find a channel matching "
            f"“{intent.get('target_name')}”.")
    if type_ in ("mute_chat", "archive_chat", "pin_chat"):
        value = bool(intent.get("value", True))
        verb = {"mute_chat": "Mute" if value else "Unmute",
                "archive_chat": "Archive" if value else "Unarchive",
                "pin_chat": "Pin" if value else "Unpin"}[type_]
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title=f"{verb} chat", base_params={"value": value},
            summary_fn=lambda label: f"{verb} {label}")
    if type_ == "add_member":
        member_name = intent.get("member_name") or ""
        pres = _resolve_person(db, user, member_name)
        if pres["status"] == "notfound":
            return _answer(f"I couldn't find a person matching “{member_name}”.")
        if pres["status"] == "ambiguous":
            # Resolve the group first so candidate params are complete.
            gres = _resolve_chat(db, user, intent.get("target_name") or "",
                                 current_id, group_only=True)
            if gres["status"] != "ok":
                return _answer(
                    "Which group? Name the group, for example “add Ravi "
                    "to group Family”.")
            return _clarify(
                f"Which “{member_name}” should I add to {gres['label']}?",
                type_, "Add member",
                [{"label": c["label"],
                  "params": {"conversation_id": gres["conv"].id,
                             "target_label": gres["label"],
                             "user_id": c["user_id"],
                             "member_label": c.get("target_label")}}
                 for c in pres["candidates"]])
        return _target_plan(
            db, user, intent, current_id, action_type=type_,
            title="Add member",
            base_params={"user_id": pres["user"].id,
                         "member_label": pres["label"]},
            summary_fn=lambda label: f"Add {pres['label']} to {label}",
            group_only=True)
    if type_ == "set_theme":
        value = _norm(intent.get("value"))
        if value not in THEMES:
            return _answer("Theme must be light, dark or system.")
        return _action(type_, "Set theme", f"Set theme to {value}",
                       {"value": value})
    if type_ == "set_wallpaper":
        from app.api.settings import CHAT_WALLPAPER_VALUES

        value = _norm(intent.get("value")).replace(" ", "-")
        if value not in CHAT_WALLPAPER_VALUES:
            return _answer(
                f"“{intent.get('value')}” isn't a Kronizen wallpaper. "
                "Try default, ocean, sunset, galaxy, aurora or mono.")
        return _action(type_, "Set wallpaper", f"Set wallpaper to {value}",
                       {"value": value})
    return {"kind": "chat"}


# --------------------------------------------------------------------------
# Execute: re-validate everything server-side, then mutate
# --------------------------------------------------------------------------


def _params_int(params, key):
    try:
        value = params.get(key)
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _require_conv(db, user, params, group_only=False):
    """Conversation from params with membership re-checked. Ids in params
    are never trusted without the membership row."""
    conv_id = _params_int(params, "conversation_id")
    if conv_id:
        conv = db.query(Conversation).filter_by(id=conv_id).first()
        if not conv or not _membership(db, conv.id, user.id):
            raise ActionError("You're not a member of that chat.")
        if group_only and not conv.is_group:
            raise ActionError("That chat isn't a group.")
        return conv
    name = params.get("target_name") or params.get("target_label") or ""
    res = _resolve_chat(db, user, name, group_only=group_only)
    if res["status"] == "ok":
        return res["conv"]
    if res["status"] == "ambiguous":
        raise ActionError(f"“{name}” matches more than one chat — be specific.")
    raise ActionError(f"I couldn't find a chat matching “{name}”.")


def _check_send_gates(db, user, conv, check_slow=True):
    """Same gates as POST /conversations/{id}/messages (messages.py):
    only-admins, 1-1 block, group slow mode (admins exempt)."""
    mem = _membership(db, conv.id, user.id)
    if not mem:
        raise ActionError("You're not a member of that chat.")
    if bool(getattr(conv, "only_admins_can_send", False)) and \
            mem.role not in ("owner", "admin"):
        raise ActionError("Only admins can send messages in this group.")
    if not conv.is_group:
        other = _other_user(db, conv, user.id)
        if other and _blocked_pair(db, user.id, other.id):
            raise ActionError("You cannot message this user.")
    if check_slow and conv.is_group:
        slow = getattr(conv, "slow_mode_seconds", None) or 0
        if slow > 0 and mem.role not in ("owner", "admin"):
            last = (
                db.query(Message)
                .filter_by(conversation_id=conv.id, sender_id=user.id)
                .order_by(desc(Message.id))
                .first()
            )
            if last is not None and last.created_at is not None:
                created = last.created_at
                if created.tzinfo is None:
                    created = created.replace(tzinfo=timezone.utc)
                elapsed = (_now() - created).total_seconds()
                if elapsed < slow:
                    raise ActionError(
                        f"Slow mode: wait {int(slow - elapsed) + 1}s "
                        "before sending again.")


def _message_payload(db, user, conv, msg):
    return {
        "id": msg.id,
        "conversation_id": conv.id,
        "sender_id": user.id,
        "sender_username": user.username,
        "sender_display_name": user.display_name,
        "sender_avatar": user.avatar_url,
        "content": msg.content,
        "message_type": msg.message_type or "text",
        "is_encrypted": False,
        "nonce": None,
        "view_once": False,
        "viewed_once": False,
        "voice_duration": None,
        "reply_to_id": None,
        "is_deleted": False,
        "is_edited": False,
        "is_pinned": False,
        "pinned_at": None,
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
        "updated_at": msg.updated_at.isoformat() if msg.updated_at else None,
        "attachments": [],
        "reactions": [],
        "status": "sent",
        "client_id": None,
    }


def _broadcast_new_message(db, user, conv, msg):
    """WS fan-out + offline push, mirroring messages.py create_message."""
    payload = _message_payload(db, user, conv, msg)
    member_ids = _member_ids(db, conv.id)
    conv_id, sender_id = conv.id, user.id

    async def _fanout():
        try:
            await manager.broadcast_to_conversation(
                conv_id, {"type": "message.new", "payload": payload},
                member_ids=member_ids)
        except Exception as e:
            print(f"[agent-actions] message.new fan-out failed: {e}")
        try:
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_new_message

            pdb = SessionLocal()
            try:
                await notify_new_message(pdb, conv_id, payload, sender_id)
            finally:
                pdb.close()
        except Exception as e:
            print(f"[agent-actions] push fan-out failed: {e}")

    manager.spawn(_fanout())


def _find_or_create_dm(db, user, target):
    if target.id == user.id:
        raise ActionError("You can't message yourself.")
    if _blocked_pair(db, user.id, target.id):
        raise ActionError("You cannot message this user.")
    rows = (
        db.query(Conversation)
        .join(ConversationMember,
              ConversationMember.conversation_id == Conversation.id)
        .filter(Conversation.is_group == False,  # noqa: E712
                ConversationMember.user_id == user.id)
        .all()
    )
    for conv in rows:
        if set(_member_ids(db, conv.id)) == {user.id, target.id}:
            return conv
    from app.utils.privacy import can_start_dm

    if not can_start_dm(db, sender_id=user.id, target=target):
        raise ActionError("This user is not accepting new chats.")
    conv = Conversation(is_group=False, created_by=user.id)
    db.add(conv)
    db.flush()
    db.add(ConversationMember(conversation_id=conv.id, user_id=user.id,
                              role="member"))
    db.add(ConversationMember(conversation_id=conv.id, user_id=target.id,
                              role="member"))
    settings_row = db.query(UserSettings).filter_by(user_id=user.id).first()
    if settings_row and settings_row.default_disappearing:
        conv.disappearing_seconds = settings_row.default_disappearing
    db.commit()
    db.refresh(conv)
    return conv


def _result(message, link=None, undo=None):
    return {"ok": True, "message": message, "link": link, "undo": undo}


def _undo(type_, params, label):
    return {"type": type_, "params": params, "label": label}


def execute_action(db, user, type_, params):
    params = params or {}
    if type_ == "send_message":
        content = str(params.get("content") or "").strip()
        if not content:
            raise ActionError("Message content is empty.")
        if len(content) > 5000:
            raise ActionError("Message too long.")
        if _params_int(params, "conversation_id"):
            conv = _require_conv(db, user, params)
        elif _params_int(params, "user_id"):
            target = db.query(User).filter_by(
                id=_params_int(params, "user_id")).first()
            if not target:
                raise ActionError("That person no longer exists.")
            conv = _find_or_create_dm(db, user, target)
        else:
            # Name-only params: chat first, then person (new DM).
            try:
                conv = _require_conv(db, user, params)
            except ActionError:
                pres = _resolve_person(
                    db, user, params.get("target_name") or
                    params.get("target_label") or "")
                if pres["status"] != "ok":
                    raise
                conv = _find_or_create_dm(db, user, pres["user"])
        _check_send_gates(db, user, conv)
        label = _conv_label(db, conv, user.id)
        msg = Message(conversation_id=conv.id, sender_id=user.id,
                      content=content, message_type="text")
        db.add(msg)
        conv.updated_at = _now()
        if conv.is_group:
            conv.pet_xp = (conv.pet_xp or 0) + 1
        db.commit()
        db.refresh(msg)
        _broadcast_new_message(db, user, conv, msg)
        return _result(
            f"Message sent to {label}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo("delete_message", {"message_id": msg.id},
                       "Delete sent message"))
    if type_ == "create_group":
        title = str(params.get("title") or "").strip()
        if not title:
            raise ActionError("Group title is required.")
        member_ids = []
        for raw in params.get("member_ids") or []:
            try:
                uid = int(raw)
            except (TypeError, ValueError):
                continue
            if uid != user.id and db.query(User).filter_by(id=uid).first():
                member_ids.append(uid)
        unresolved = []
        for name in params.get("member_names") or []:
            res = _resolve_person(db, user, name)
            if res["status"] == "ok":
                if res["user"].id not in member_ids:
                    member_ids.append(res["user"].id)
            else:
                unresolved.append(str(name))
        from app.services import groups as group_service
        from app.services.errors import ServiceError

        try:
            conv, skipped = group_service.create_group(
                db, creator_id=user.id, title=title[:100],
                member_ids=member_ids)
        except ServiceError as e:
            raise ActionError(e.detail)
        notes = []
        if skipped:
            notes.append(f"couldn't add {', '.join(skipped[:3])} "
                         "(their group privacy)")
        if unresolved:
            notes.append(f"couldn't find {', '.join(unresolved[:3])}")
        message = f"Group “{conv.title}” created."
        if notes:
            message += " Note: " + "; ".join(notes) + "."
        other_msgs = (
            db.query(Message)
            .filter(Message.conversation_id == conv.id,
                    Message.sender_id.isnot(None),
                    Message.sender_id != user.id)
            .count()
        )
        undo = None
        if conv.created_by == user.id and other_msgs == 0:
            undo = _undo("delete_group", {"conversation_id": conv.id},
                         "Delete group")
        return _result(message,
                       link={"conversation_id": conv.id, "label": conv.title},
                       undo=undo)
    if type_ == "create_poll":
        conv = _require_conv(db, user, params)
        question = str(params.get("question") or "").strip()
        options = [str(o).strip() for o in (params.get("options") or [])
                   if str(o).strip()]
        if not question or len(question) > 500:
            raise ActionError("Poll question is required (max 500 chars).")
        if len(options) < 2 or len(options) > 10:
            raise ActionError("A poll needs 2–10 options.")
        if any(len(o) > 500 for o in options):
            raise ActionError("Poll option too long (max 500 chars).")
        poll = Poll(conversation_id=conv.id, creator_id=user.id,
                    question=question, is_multiple_choice=False)
        db.add(poll)
        db.flush()
        for i, text in enumerate(options):
            db.add(PollOption(poll_id=poll.id, text=text, position=i))
        db.commit()
        db.refresh(poll)
        try:
            from app.api.polls import _poll_to_dict

            manager.spawn(manager.broadcast_to_conversation(
                conv.id,
                {"type": "poll.created", "payload": _poll_to_dict(db, poll)},
                member_ids=_member_ids(db, conv.id)))
        except Exception as e:
            print(f"[agent-actions] poll fan-out failed: {e}")
        label = _conv_label(db, conv, user.id)
        return _result(
            f"Poll created in {label}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo("delete_poll", {"poll_id": poll.id}, "Delete poll"))
    if type_ == "create_event":
        conv = _require_conv(db, user, params)
        title = str(params.get("title") or "").strip()
        if not title:
            raise ActionError("Event title is required.")
        when = _parse_iso_future(params.get("event_date")) or \
            parse_relative_time(params.get("when_text") or "") or \
            (_now() + timedelta(days=1))
        ev = GroupEvent(
            conversation_id=conv.id, creator_id=user.id, title=title[:200],
            description=(str(params["description"])[:1000]
                         if params.get("description") else None),
            event_date=when,
            location=(str(params["location"])[:200]
                      if params.get("location") else None))
        db.add(ev)
        db.commit()
        db.refresh(ev)
        try:
            from app.api.events import _event_to_dict

            manager.spawn(manager.broadcast_to_conversation(
                conv.id,
                {"type": "event.created", "payload": _event_to_dict(db, ev)},
                member_ids=_member_ids(db, conv.id)))
        except Exception as e:
            print(f"[agent-actions] event fan-out failed: {e}")
        label = _conv_label(db, conv, user.id)
        return _result(
            f"Event “{ev.title}” created in {label} {_fmt_when(when)}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo("delete_event", {"event_id": ev.id}, "Delete event"))
    if type_ == "create_reminder":
        text = str(params.get("text") or "").strip() or "Reminder"
        when = _parse_iso_future(params.get("fire_at")) or \
            parse_relative_time(params.get("when_text") or "")
        if not when:
            raise ActionError("Reminder time must be in the future.")
        conv_id = _params_int(params, "conversation_id")
        conv_title = "Reminder"
        if conv_id:
            conv = _require_conv(db, user, params)
            conv_title = _conv_label(db, conv, user.id)
        pending = (db.query(MessageReminder)
                   .filter_by(user_id=user.id, fired=False).count())
        if pending >= 50:
            raise ActionError("Too many pending reminders (max 50).")
        r = MessageReminder(
            user_id=user.id, conversation_id=conv_id, message_id=None,
            conv_title=conv_title[:200], sender_name="Kronizen AI",
            snippet=text[:500], fire_at=when)
        db.add(r)
        db.commit()
        db.refresh(r)
        link = ({"conversation_id": conv_id, "label": conv_title}
                if conv_id else None)
        return _result(
            f"Reminder set {_fmt_when(when)}: “{_clip(text)}”.",
            link=link,
            undo=_undo("delete_reminder", {"reminder_id": r.id},
                       "Cancel reminder"))
    if type_ == "schedule_message":
        conv = _require_conv(db, user, params)
        content = str(params.get("content") or "").strip()
        if not content or len(content) > 5000:
            raise ActionError("Scheduled message content is required.")
        when = _parse_iso_future(params.get("scheduled_at")) or \
            parse_relative_time(params.get("when_text") or "")
        if not when:
            raise ActionError("Schedule time must be in the future.")
        _check_send_gates(db, user, conv, check_slow=False)
        sm = ScheduledMessage(conversation_id=conv.id, sender_id=user.id,
                              content=content, scheduled_at=when)
        db.add(sm)
        db.commit()
        db.refresh(sm)
        label = _conv_label(db, conv, user.id)
        return _result(
            f"Message to {label} scheduled {_fmt_when(when)}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo("delete_scheduled_message",
                       {"scheduled_id": sm.id}, "Cancel scheduled message"))
    if type_ == "post_status":
        content = str(params.get("content") or "").strip()
        if not content:
            raise ActionError("Status text is required.")
        settings_row = db.query(UserSettings).filter_by(user_id=user.id).first()
        privacy = (getattr(settings_row, "status_default_audience", None)
                   or "contacts")
        if privacy not in ("contacts", "close_friends", "selected", "nobody"):
            privacy = "contacts"
        allowed = []
        if privacy == "close_friends":
            allowed = [r[0] for r in db.query(StatusCloseFriend.friend_id)
                       .filter_by(user_id=user.id).all()]
        elif privacy == "selected":
            privacy = "contacts"  # no selection in agent flow; honest default
        s = Status(user_id=user.id, content=content[:1000],
                   media_type="text", privacy=privacy,
                   allowed_user_ids=allowed,
                   expires_at=_now() + timedelta(hours=24))
        db.add(s)
        db.commit()
        db.refresh(s)
        return _result(
            "Status posted (visible for 24 hours).",
            undo=_undo("delete_status", {"status_id": s.id},
                       "Delete status"))
    if type_ == "post_channel":
        content = str(params.get("content") or "").strip()
        if not content:
            raise ActionError("Channel post text is required.")
        channel_id = _params_int(params, "channel_id")
        if not channel_id:
            res = _resolve_channel(
                db, user, params.get("target_name") or
                params.get("target_label") or "")
            if res["status"] == "ok":
                channel_id = res["channel"].id
            elif res["status"] == "forbidden":
                raise ActionError(
                    "Only the channel owner or an admin can post there.")
            elif res["status"] == "ambiguous":
                raise ActionError("That channel name matches more than one "
                                  "channel — be specific.")
            else:
                raise ActionError("Channel not found.")
        from app.services import channels as channel_service
        from app.services.errors import ServiceError

        try:
            post = channel_service.create_post(
                db, channel_id=channel_id, sender_id=user.id,
                content=content)
        except ServiceError as e:
            raise ActionError(e.detail)
        channel = db.query(Channel).filter_by(id=channel_id).first()
        label = channel.name if channel else "Channel"
        return _result(
            f"Posted to {label}.",
            link={"channel_id": channel_id, "label": label},
            undo=_undo("delete_channel_post",
                       {"channel_id": channel_id, "post_id": post.id},
                       "Delete channel post"))
    if type_ in ("mute_chat", "archive_chat", "pin_chat"):
        conv = _require_conv(db, user, params)
        mem = _membership(db, conv.id, user.id)
        field = {"mute_chat": "is_muted", "archive_chat": "is_archived",
                 "pin_chat": "is_pinned"}[type_]
        previous = bool(getattr(mem, field, False))
        value = params.get("value")
        value = (not previous) if value is None else bool(value)
        setattr(mem, field, value)
        if type_ == "mute_chat":
            mem.muted_until = None
        db.commit()
        label = _conv_label(db, conv, user.id)
        verb = {"mute_chat": "Muted" if value else "Unmuted",
                "archive_chat": "Archived" if value else "Unarchived",
                "pin_chat": "Pinned" if value else "Unpinned"}[type_]
        return _result(
            f"{verb} {label}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo(type_, {"conversation_id": conv.id,
                               "value": previous},
                       f"Undo {verb.lower()}"))
    if type_ == "add_member":
        conv = _require_conv(db, user, params, group_only=True)
        mem = _membership(db, conv.id, user.id)
        if mem.role not in ("owner", "admin"):
            raise ActionError(
                "Only the group owner or an admin can add members.")
        target_id = _params_int(params, "user_id")
        if not target_id:
            pres = _resolve_person(
                db, user, params.get("member_name") or
                params.get("member_label") or "")
            if pres["status"] != "ok":
                raise ActionError("I couldn't find that person.")
            target_id = pres["user"].id
        target = db.query(User).filter_by(id=target_id).first()
        if not target:
            raise ActionError("That person no longer exists.")
        label = _conv_label(db, conv, user.id)
        if _membership(db, conv.id, target.id):
            return _result(
                f"{target.display_name or target.username} is already in "
                f"{label}.",
                link={"conversation_id": conv.id, "label": label})
        from app.services import groups as group_service
        from app.services.errors import ServiceError

        try:
            _conv, added, skipped = group_service.add_group_members(
                db, conv_id=conv.id, actor_id=user.id, user_ids=[target.id])
        except ServiceError as e:
            raise ActionError(e.detail)
        if not added:
            raise ActionError(
                f"Couldn't add {target.display_name or target.username} — "
                "their group-add privacy doesn't allow it.")
        return _result(
            f"Added {target.display_name or target.username} to {label}.",
            link={"conversation_id": conv.id, "label": label},
            undo=_undo("remove_member",
                       {"conversation_id": conv.id, "user_id": target.id},
                       "Remove member"))
    if type_ in ("set_theme", "set_wallpaper"):
        from app.api.settings import CHAT_WALLPAPER_VALUES, get_or_create_settings

        value = _norm(params.get("value")).replace(" ", "-")
        if type_ == "set_theme" and value not in THEMES:
            raise ActionError("Theme must be light, dark or system.")
        if type_ == "set_wallpaper" and value not in CHAT_WALLPAPER_VALUES:
            raise ActionError("That isn't a Kronizen wallpaper.")
        settings_row = get_or_create_settings(db, user.id)
        field = "theme" if type_ == "set_theme" else "chat_wallpaper"
        previous = getattr(settings_row, field, None) or (
            "system" if type_ == "set_theme" else "default")
        setattr(settings_row, field, value)
        db.commit()
        noun = "Theme" if type_ == "set_theme" else "Wallpaper"
        return _result(
            f"{noun} set to {value}.",
            undo=_undo(type_, {"value": previous},
                       f"Restore {noun.lower()}"))
    raise ActionError(f"Unknown action: {type_}")


# --------------------------------------------------------------------------
# Undo
# --------------------------------------------------------------------------


def undo_action(db, user, type_, params):
    params = params or {}
    if type_ in ("mute_chat", "archive_chat", "pin_chat",
                 "set_theme", "set_wallpaper"):
        # Toggle/restore undos are the same validated write with the
        # previous value; membership/settings checks run again inside.
        result = execute_action(db, user, type_, params)
        return {"ok": True, "message": result["message"]}
    if type_ == "delete_message":
        msg = db.query(Message).filter_by(
            id=_params_int(params, "message_id")).first()
        if not msg or msg.sender_id != user.id:
            raise ActionError("That message isn't yours to delete.")
        if msg.view_once:
            raise ActionError("View-once messages can't be undone this way.")
        msg.is_deleted = True
        msg.content = "Message deleted"
        msg.deleted_at = _now()
        db.commit()
        manager.spawn(manager.broadcast_to_conversation(
            msg.conversation_id,
            {"type": "message.deleted",
             "payload": {"id": msg.id,
                         "conversation_id": msg.conversation_id,
                         "is_deleted": True, "content": "Message deleted"}},
            member_ids=_member_ids(db, msg.conversation_id)))
        return {"ok": True, "message": "Sent message deleted."}
    if type_ == "delete_group":
        conv = db.query(Conversation).filter_by(
            id=_params_int(params, "conversation_id"), is_group=True).first()
        if not conv or conv.created_by != user.id:
            raise ActionError("Only the group creator can undo its creation.")
        if not _membership(db, conv.id, user.id):
            raise ActionError("You're not a member of that group.")
        other_msgs = (
            db.query(Message)
            .filter(Message.conversation_id == conv.id,
                    Message.sender_id.isnot(None),
                    Message.sender_id != user.id,
                    Message.is_deleted == False)  # noqa: E712
            .count()
        )
        other_polls = (
            db.query(Poll)
            .filter(Poll.conversation_id == conv.id,
                    Poll.creator_id != user.id)
            .count()
        )
        if other_msgs or other_polls:
            raise ActionError(
                "Others have already used this group, so it can't be "
                "deleted by undo.")
        # Manual cleanup: SQLite ignores ON DELETE CASCADE.
        from app.models.event import EventResponse
        from app.models.message import Attachment, MessageReaction
        from app.models.poll import PollVote

        poll_ids = [p.id for p in
                    db.query(Poll).filter_by(conversation_id=conv.id).all()]
        if poll_ids:
            opt_ids = [o.id for o in db.query(PollOption)
                       .filter(PollOption.poll_id.in_(poll_ids)).all()]
            if opt_ids:
                db.query(PollVote).filter(
                    PollVote.poll_option_id.in_(opt_ids)).delete(
                    synchronize_session=False)
            db.query(PollOption).filter(
                PollOption.poll_id.in_(poll_ids)).delete(
                synchronize_session=False)
            db.query(Poll).filter_by(conversation_id=conv.id).delete(
                synchronize_session=False)
        event_ids = [e.id for e in db.query(GroupEvent)
                     .filter_by(conversation_id=conv.id).all()]
        if event_ids:
            db.query(EventResponse).filter(
                EventResponse.event_id.in_(event_ids)).delete(
                synchronize_session=False)
            db.query(GroupEvent).filter_by(conversation_id=conv.id).delete(
                synchronize_session=False)
        msg_ids = [m.id for m in db.query(Message)
                   .filter_by(conversation_id=conv.id).all()]
        if msg_ids:
            db.query(MessageReaction).filter(
                MessageReaction.message_id.in_(msg_ids)).delete(
                synchronize_session=False)
            db.query(Attachment).filter(
                Attachment.message_id.in_(msg_ids)).delete(
                synchronize_session=False)
        db.query(Message).filter_by(conversation_id=conv.id).delete(
            synchronize_session=False)
        db.query(ScheduledMessage).filter_by(conversation_id=conv.id).delete(
            synchronize_session=False)
        db.query(MessageReminder).filter_by(
            conversation_id=conv.id).update(
            {"conversation_id": None}, synchronize_session=False)
        db.query(ConversationMember).filter_by(
            conversation_id=conv.id).delete(synchronize_session=False)
        title = conv.title
        db.delete(conv)
        db.commit()
        return {"ok": True, "message": f"Group “{title}” deleted."}
    if type_ == "delete_poll":
        poll = db.query(Poll).filter_by(
            id=_params_int(params, "poll_id")).first()
        if not poll or poll.creator_id != user.id:
            raise ActionError("That poll isn't yours to delete.")
        if not _membership(db, poll.conversation_id, user.id):
            raise ActionError("You're not a member of that chat.")
        from app.models.poll import PollVote

        opt_ids = [o.id for o in
                   db.query(PollOption).filter_by(poll_id=poll.id).all()]
        if opt_ids:
            db.query(PollVote).filter(
                PollVote.poll_option_id.in_(opt_ids)).delete(
                synchronize_session=False)
        db.query(PollOption).filter_by(poll_id=poll.id).delete(
            synchronize_session=False)
        conv_id = poll.conversation_id
        db.delete(poll)
        db.commit()
        manager.spawn(manager.broadcast_to_conversation(
            conv_id, {"type": "poll.deleted", "payload": {"id": params.get("poll_id")}},
            member_ids=_member_ids(db, conv_id)))
        return {"ok": True, "message": "Poll deleted."}
    if type_ == "delete_event":
        ev = db.query(GroupEvent).filter_by(
            id=_params_int(params, "event_id")).first()
        if not ev or ev.creator_id != user.id:
            raise ActionError("That event isn't yours to delete.")
        if not _membership(db, ev.conversation_id, user.id):
            raise ActionError("You're not a member of that chat.")
        from app.models.event import EventResponse

        db.query(EventResponse).filter_by(event_id=ev.id).delete(
            synchronize_session=False)
        conv_id, title = ev.conversation_id, ev.title
        db.delete(ev)
        db.commit()
        manager.spawn(manager.broadcast_to_conversation(
            conv_id,
            {"type": "event.deleted", "payload": {"id": params.get("event_id")}},
            member_ids=_member_ids(db, conv_id)))
        return {"ok": True, "message": f"Event “{title}” deleted."}
    if type_ == "delete_reminder":
        r = db.query(MessageReminder).filter_by(
            id=_params_int(params, "reminder_id"), user_id=user.id).first()
        if not r:
            raise ActionError("That reminder isn't yours.")
        db.delete(r)
        db.commit()
        return {"ok": True, "message": "Reminder cancelled."}
    if type_ == "delete_scheduled_message":
        sm = db.query(ScheduledMessage).filter_by(
            id=_params_int(params, "scheduled_id"),
            sender_id=user.id).first()
        if not sm:
            raise ActionError("That scheduled message isn't yours.")
        if sm.sent:
            raise ActionError("That message was already sent.")
        db.delete(sm)
        db.commit()
        return {"ok": True, "message": "Scheduled message cancelled."}
    if type_ == "delete_status":
        s = db.query(Status).filter_by(
            id=_params_int(params, "status_id"), user_id=user.id).first()
        if not s:
            raise ActionError("That status isn't yours.")
        s.is_deleted = True
        db.commit()
        return {"ok": True, "message": "Status deleted."}
    if type_ == "delete_channel_post":
        channel_id = _params_int(params, "channel_id")
        post_id = _params_int(params, "post_id")
        post = db.query(ChannelPost).filter_by(id=post_id).first()
        if not post or post.sender_id != user.id:
            raise ActionError("That channel post isn't yours to delete.")
        from app.services import channels as channel_service
        from app.services.errors import ServiceError

        try:
            channel_service.delete_post(
                db, channel_id=channel_id or post.channel_id,
                post_id=post_id, actor_id=user.id)
        except ServiceError as e:
            raise ActionError(e.detail)
        return {"ok": True, "message": "Channel post deleted."}
    if type_ == "remove_member":
        conv = _require_conv(db, user, params, group_only=True)
        mem = _membership(db, conv.id, user.id)
        if mem.role not in ("owner", "admin"):
            raise ActionError(
                "Only the group owner or an admin can remove members.")
        target_id = _params_int(params, "user_id")
        target_mem = _membership(db, conv.id, target_id) if target_id else None
        if not target_mem:
            raise ActionError("That person isn't in the group.")
        if target_mem.role == "owner":
            raise ActionError("The group owner can't be removed.")
        target = db.query(User).filter_by(id=target_id).first()
        db.delete(target_mem)
        db.commit()
        name = (target.display_name or target.username) if target else "Member"
        return {"ok": True,
                "message": f"Removed {name} from "
                           f"{_conv_label(db, conv, user.id)}."}
    raise ActionError(f"Unknown undo action: {type_}")


# --------------------------------------------------------------------------
# Audit log
# --------------------------------------------------------------------------


def _sanitize_params(params):
    clean = {}
    for key, value in (params or {}).items():
        if isinstance(value, str):
            clean[key] = value[:500]
        elif isinstance(value, (int, float, bool)) or value is None:
            clean[key] = value
        elif isinstance(value, list):
            clean[key] = [str(v)[:200] if isinstance(v, str) else v
                          for v in value[:20]
                          if isinstance(v, (str, int, float, bool))]
    return clean


def _summary_for(type_, params, fallback=""):
    params = params or {}
    label = params.get("target_label") or params.get("target_name") or ""
    bits = {
        "send_message": f"Send message to {label}: "
                        f"“{_clip(params.get('content'))}”",
        "create_group": f"Create group “{_clip(params.get('title'))}”",
        "create_poll": f"Create poll in {label}: "
                       f"“{_clip(params.get('question'))}”",
        "create_event": f"Create event in {label}: "
                        f"“{_clip(params.get('title'))}”",
        "create_reminder": f"Reminder: “{_clip(params.get('text'))}”",
        "schedule_message": f"Schedule message to {label}: "
                            f"“{_clip(params.get('content'))}”",
        "post_status": f"Post status: “{_clip(params.get('content'))}”",
        "post_channel": f"Post to channel {label}: "
                        f"“{_clip(params.get('content'))}”",
        "mute_chat": f"{'Mute' if params.get('value', True) else 'Unmute'} {label}",
        "archive_chat": f"{'Archive' if params.get('value', True) else 'Unarchive'} {label}",
        "pin_chat": f"{'Pin' if params.get('value', True) else 'Unpin'} {label}",
        "add_member": f"Add {params.get('member_label') or 'member'} to {label}",
        "set_theme": f"Set theme to {params.get('value')}",
        "set_wallpaper": f"Set wallpaper to {params.get('value')}",
        "summarize_today": "Summarize today",
        "unread_digest": "Unread digest",
        "find_media": f"Find media{f' in {label}' if label else ''}",
        "draft_reply": f"Draft reply{f' to {label}' if label else ''}",
    }
    return (bits.get(type_) or fallback or type_.replace("_", " "))[:500]


def _audit(db, user, type_, params, status, summary=None):
    # Timeline status is "ok"/"failed"; legacy callers passing
    # "success" are normalized so new rows never carry the old value.
    status = "ok" if status in ("ok", "success") else "failed"
    row = AgentActionLog(
        user_id=user.id, action_type=str(type_)[:60],
        summary=(summary or _summary_for(type_, params))[:500],
        status=status, params=_sanitize_params(params))
    db.add(row)
    db.commit()
    db.refresh(row)
    return row.id


# --------------------------------------------------------------------------
# AI fallback intent extraction (JSON-only, allowlist-validated)
# --------------------------------------------------------------------------

_AI_INTENT_FIELDS = {
    "target_name", "content", "title", "member_names", "member_name",
    "question", "options", "text", "query", "language", "value",
    "when_text", "description", "location", "media_kind",
}


async def _ai_intent(text):
    """Ask the live provider for a JSON intent; any failure -> None so the
    caller falls back to normal chat. Ids are stripped: targets are
    re-resolved server-side by name in build_plan."""
    prompt = (
        "You extract one app action from a user request for a chat app. "
        "Reply with ONLY a JSON object, no markdown. "
        f'"type" must be one of: {sorted(ALL_ACTIONS)} or "chat" if none fit. '
        "Other allowed fields: target_name (chat/group/person/channel name), "
        "content, title, member_names (list), member_name, question, "
        "options (list), text, query, language, value, when_text "
        "(e.g. 'in 2 hours', 'tomorrow'). Never include ids.\n\n"
        f"Request: {text}"
    )
    reply = await _ai_text([{"role": "user", "content": prompt}])
    if not reply:
        return None
    try:
        start, end = reply.index("{"), reply.rindex("}") + 1
        data = json.loads(reply[start:end])
    except (ValueError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    type_ = str(data.get("type") or "").strip()
    if type_ not in ALL_ACTIONS:
        return None
    intent = {"type": type_}
    for field in _AI_INTENT_FIELDS:
        if field in data and data[field] not in (None, ""):
            value = data[field]
            if field in ("member_names", "options"):
                if not isinstance(value, list):
                    continue
                value = [str(v)[:200] for v in value[:10]]
            else:
                value = str(value)[:1000]
            intent[field] = value
    # Relative-time fields the deterministic path would have produced.
    when = parse_relative_time(intent.get("when_text") or "")
    if when:
        if type_ == "create_reminder":
            intent["fire_at"] = when.isoformat()
        elif type_ == "schedule_message":
            intent["scheduled_at"] = when.isoformat()
        elif type_ == "create_event":
            intent["event_date"] = when.isoformat()
    if type_ in ("mute_chat", "archive_chat", "pin_chat"):
        intent.setdefault("value", True)
    return intent


# --------------------------------------------------------------------------
# Endpoints
# --------------------------------------------------------------------------


@router.post("/plan")
async def plan_action(
    body: PlanRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    text = (body.text or "").strip()
    if not text:
        return success_response({"kind": "chat"})
    intent = parse_intent(text)
    if intent is None:
        intent = await _ai_intent(text)
    if intent is None:
        return success_response({"kind": "chat"})
    try:
        plan = await build_plan(db, current_user, intent,
                                body.current_conversation_id)
    except Exception as e:
        print(f"[agent-actions] plan failed: {e}")
        db.rollback()
        if intent.get("type") in QUICK_ACTIONS:
            log_id = _audit(db, current_user, intent["type"], intent,
                            "failed")
            return success_response({
                "kind": "answer",
                "answer": "Sorry, I couldn't do that just now. "
                          "Please try again.",
                "action_type": intent["type"], "log_id": log_id,
            })
        return success_response({"kind": "chat"})
    if intent.get("type") in QUICK_ACTIONS and plan.get("kind") == "answer":
        # Quick actions answer in plan (no execute step), so log them
        # here or they would never reach the action timeline.
        plan["action_type"] = intent["type"]
        try:
            plan["log_id"] = _audit(db, current_user, intent["type"],
                                    intent, "ok")
        except Exception as e:  # logging must not break the answer
            db.rollback()
            print(f"[agent-actions] quick-action audit failed: {e}")
    return success_response(plan)


@router.post("/execute")
async def execute_endpoint(
    body: ExecuteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    type_ = (body.action.type or "").strip()
    params = body.action.params or {}
    # Read-only actions may be executed from a clarify candidate; answer
    # them here instead of writing anything.
    if type_ in READ_ACTIONS:
        intent = {"type": type_, **{k: v for k, v in params.items()
                                    if k in _AI_INTENT_FIELDS}}
        if params.get("conversation_id"):
            intent["target_name"] = ""
            intent["scoped_to_current"] = True
            current_id = _params_int(params, "conversation_id")
        else:
            current_id = None
        plan = await _read_only_answer(db, current_user, intent, current_id)
        log_id = _audit(db, current_user, type_, params, "ok",
                        summary=_summary_for(type_, params,
                                             f"{type_.replace('_', ' ')}"))
        return success_response({
            "ok": True,
            "message": plan.get("answer") or "Done.",
            "link": None, "undo": None, "log_id": log_id,
        })
    if type_ not in WRITE_ACTIONS:
        log_id = _audit(db, current_user, type_ or "unknown", params,
                        "failed", summary=f"Unknown action {type_}")
        return success_response({
            "ok": False, "message": f"Unknown action: {type_}",
            "link": None, "undo": None, "log_id": log_id,
        })
    try:
        result = execute_action(db, current_user, type_, params)
    except ActionError as e:
        db.rollback()
        log_id = _audit(db, current_user, type_, params, "failed")
        return success_response({
            "ok": False, "message": str(e),
            "link": None, "undo": None, "log_id": log_id,
        })
    except Exception as e:
        db.rollback()
        print(f"[agent-actions] execute {type_} failed: {e}")
        log_id = _audit(db, current_user, type_, params, "failed")
        return success_response({
            "ok": False,
            "message": "That action couldn't be completed. Try again.",
            "link": None, "undo": None, "log_id": log_id,
        })
    log_id = _audit(db, current_user, type_, params, "ok")
    return success_response({**result, "log_id": log_id})


@router.post("/undo")
def undo_endpoint(
    body: UndoRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    type_ = (body.undo.type or "").strip()
    params = body.undo.params or {}
    if type_ not in UNDO_ACTIONS:
        _audit(db, current_user, f"undo:{type_ or 'unknown'}", params,
               "failed", summary=f"Undo unknown action {type_}")
        return success_response(
            {"ok": False, "message": f"Unknown undo action: {type_}"})
    try:
        result = undo_action(db, current_user, type_, params)
    except ActionError as e:
        db.rollback()
        _audit(db, current_user, f"undo:{type_}", params, "failed",
               summary=f"Undo {type_.replace('_', ' ')}")
        return success_response({"ok": False, "message": str(e)})
    except Exception as e:
        db.rollback()
        print(f"[agent-actions] undo {type_} failed: {e}")
        _audit(db, current_user, f"undo:{type_}", params, "failed",
               summary=f"Undo {type_.replace('_', ' ')}")
        return success_response(
            {"ok": False, "message": "Undo couldn't be completed."})
    _audit(db, current_user, f"undo:{type_}", params, "ok",
           summary=f"Undo {type_.replace('_', ' ')}")
    return success_response(result)


@router.get("/log")
def action_log(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    rows = (
        db.query(AgentActionLog)
        .filter_by(user_id=current_user.id)
        .order_by(desc(AgentActionLog.id))
        .limit(50)
        .all()
    )
    def _row(r):
        # "ok"/"failed" for the timeline (legacy rows stored "success");
        # created_at and timestamp are the same ISO-8601 UTC instant.
        ok = r.status in ("ok", "success")
        stamp = None
        if r.created_at:
            created = r.created_at
            if created.tzinfo is None:
                created = created.replace(tzinfo=timezone.utc)
            stamp = created.astimezone(timezone.utc).isoformat()
        return {
            "id": r.id,
            "action_type": r.action_type,
            "summary": r.summary,
            "status": "ok" if ok else "failed",
            "ok": ok,
            "created_at": stamp,
            "timestamp": stamp,
        }

    return success_response([_row(r) for r in rows])
