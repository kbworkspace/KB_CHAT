"""Full account backup & restore (v1).

Closes the README limitation "No message backup/export beyond
per-conversation text export":

- GET /api/backup/export -> one JSON document with profile + settings +
  every conversation the user belongs to (members + messages + attachment
  metadata), plus own-data sections (my statuses incl. archived, channels,
  communities, call history). File blobs themselves are NOT embedded (only
  metadata + Cloudinary URLs when present) - the export notes this honestly.
  Phase 26.1 security: deleted messages and other people's view-once
  messages export with content withheld (null) and no attachments, so an
  export can never resurrect content the sender deleted or burned.
- POST /api/backup/restore -> merge a previously exported document back:
  restores profile + settings, recreates missing 1-1 shells / owned groups,
  and re-inserts messages that are not already present (dedupe by
  sender + content + timestamp). Never deletes anything - it only adds
  what is missing, so it is safe to run twice.
"""

import re
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import desc, func, or_
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.database.connection import get_db
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Attachment, Message
from app.models.settings import UserSettings
from app.models.user import BlockedUser, User
from app.schemas.common import success_response
from app.api.settings import DEFAULT_DISAPPEARING_VALUES, ENUM_FIELD_ALLOWLISTS

router = APIRouter(prefix="/api/backup", tags=["backup"])

BACKUP_VERSION = 1
# Safety caps: a single account export stays one HTTP response.
MAX_CONVS = 500
MAX_MSGS_PER_CONV = 5000

# Phase 26.1: ALL current server settings fields (Phase 26 categories,
# quiet hours, typing, status audience, split visibility, data saver,
# media upload quality included) so export/restore round-trips the whole
# Settings section, not a stale subset.
SETTINGS_FIELDS = [
    "theme",
    "accent_color",
    "chat_wallpaper",
    "message_notifications",
    "sound_enabled",
    "desktop_notifications",
    "is_muted",
    "notification_previews",
    "online_status_visible",
    "read_receipts",
    "last_seen_visible",
    "profile_visibility",
    "status_visibility",
    "who_can_contact",
    "enter_to_send",
    "media_auto_download",
    "default_disappearing",
    "silence_unknown_callers",
    "group_add_privacy",
    "notif_groups",
    "notif_channels",
    "notif_communities",
    "notif_status",
    "notif_calls",
    "notif_mentions",
    "quiet_hours_enabled",
    "quiet_start",
    "quiet_end",
    "quiet_utc_offset",
    "typing_indicators",
    "status_default_audience",
    "profile_photo_visibility",
    "about_visibility",
    "data_saver",
    "media_upload_quality",
]

# Restore validation: booleans must really be booleans (a tampered "false"
# string must not become truthy), free strings are length-capped, quiet
# hours are strict HH:MM, the UTC offset is a bounded int. Enums reuse
# ENUM_FIELD_ALLOWLISTS from settings.py. Invalid fields are skipped,
# never the whole restore.
BOOL_SETTINGS_FIELDS = {
    "message_notifications",
    "sound_enabled",
    "desktop_notifications",
    "is_muted",
    "notification_previews",
    "read_receipts",
    "enter_to_send",
    "media_auto_download",
    "silence_unknown_callers",
    "notif_groups",
    "notif_channels",
    "notif_communities",
    "notif_status",
    "notif_calls",
    "notif_mentions",
    "quiet_hours_enabled",
    "typing_indicators",
    "data_saver",
}
STRING_SETTINGS_FIELDS = {"accent_color": 20, "chat_wallpaper": 50}
QUIET_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

# Phase 26.1 own-data section caps (bounded, own data only).
MAX_OWN_SECTION = 500

# Phase 26.1 export rate guard: at most one export per user per 60s.
# In-memory and therefore PER-PROCESS (each worker keeps its own map);
# that is enough to stop accidental double-taps / hammering on the free
# single-instance deploy without a new table. Tests reset it via
# _reset_export_rate_guard() or monkeypatch EXPORT_MIN_INTERVAL_SECONDS.
EXPORT_MIN_INTERVAL_SECONDS = 60
_last_export_at: dict[int, float] = {}


def _reset_export_rate_guard() -> None:
    _last_export_at.clear()


def _check_export_rate(user_id: int, now: float | None = None) -> None:
    now = time.monotonic() if now is None else now
    last = _last_export_at.get(user_id)
    if last is not None and now - last < EXPORT_MIN_INTERVAL_SECONDS:
        wait = max(1, int(EXPORT_MIN_INTERVAL_SECONDS - (now - last) + 0.999))
        raise HTTPException(
            status_code=429,
            detail=f"Export already ran recently. Try again in {wait} seconds.",
        )
    _last_export_at[user_id] = now


def _settings_to_dict(s: UserSettings | None) -> dict:
    if not s:
        return {}
    return {k: getattr(s, k, None) for k in SETTINGS_FIELDS}


def _iso(dt) -> str | None:
    try:
        return dt.isoformat() if dt else None
    except Exception:
        return None



def _own_data_sections(db: Session, current_user: User) -> dict:
    """Phase 26.1: bounded own-data sections for export.

    Only the exporter's own rows; other people appear solely as
    usernames/display names already visible in shared contexts (call
    peers). Each list is capped at MAX_OWN_SECTION with a true total in
    ``counts``. Restore ignores these sections (export-only record).
    """
    from app.models.call import CallHistory
    from app.models.channel import Channel, ChannelAdmin, ChannelFollow
    from app.models.community import Community, CommunityMember
    from app.models.status import Status, StatusReaction, StatusViewer

    uid = current_user.id
    now = datetime.now(timezone.utc)

    # My statuses, archived (expired, not deleted) included.
    status_q = db.query(Status).filter_by(user_id=uid, is_deleted=False)
    statuses_total = status_q.count()
    status_rows = (
        status_q.order_by(desc(Status.created_at), desc(Status.id))
        .limit(MAX_OWN_SECTION)
        .all()
    )
    sids = [st.id for st in status_rows]
    view_counts: dict[int, int] = {}
    reaction_counts: dict[int, int] = {}
    if sids:
        for sid, n in (
            db.query(StatusViewer.status_id, func.count(StatusViewer.id))
            .filter(StatusViewer.status_id.in_(sids))
            .group_by(StatusViewer.status_id)
            .all()
        ):
            view_counts[sid] = n
        for sid, n in (
            db.query(StatusReaction.status_id, func.count(StatusReaction.id))
            .filter(StatusReaction.status_id.in_(sids))
            .group_by(StatusReaction.status_id)
            .all()
        ):
            reaction_counts[sid] = n
    my_statuses = []
    for st in status_rows:
        expires = st.expires_at
        if expires is not None and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        my_statuses.append(
            {
                "content": st.content,
                "caption": st.caption,
                "media_url": st.media_url,
                "media_type": st.media_type,
                "background": st.background,
                "privacy": st.privacy,
                "link_url": st.link_url,
                "font_style": st.font_style,
                "created_at": _iso(st.created_at),
                "expires_at": _iso(st.expires_at),
                "archived": bool(expires is not None and expires <= now),
                "view_count": view_counts.get(st.id, 0),
                "reaction_count": reaction_counts.get(st.id, 0),
            }
        )

    # Channels: owned + admin + followed, strongest role wins.
    channel_roles: dict[int, str] = {}
    channel_meta: dict[int, dict] = {}
    for ch in db.query(Channel).filter_by(owner_id=uid).all():
        channel_roles[ch.id] = "owner"
    for adm in db.query(ChannelAdmin).filter_by(user_id=uid).all():
        channel_roles.setdefault(adm.channel_id, "admin")
    for fol in db.query(ChannelFollow).filter_by(user_id=uid).all():
        channel_roles.setdefault(fol.channel_id, "follower")
        channel_meta[fol.channel_id] = {
            "is_muted": bool(fol.is_muted),
            "followed_at": _iso(fol.created_at),
        }
    channels_total = len(channel_roles)
    channels = []
    if channel_roles:
        rows = (
            db.query(Channel)
            .filter(Channel.id.in_(list(channel_roles)[:MAX_OWN_SECTION]))
            .all()
        )
        for ch in rows:
            channels.append(
                {
                    "name": ch.name,
                    "description": ch.description,
                    "category": ch.category,
                    "role": channel_roles.get(ch.id),
                    "created_at": _iso(ch.created_at),
                    **channel_meta.get(ch.id, {}),
                }
            )

    # Communities: owned (implicit member, no member row) + member rows.
    community_roles: dict[int, dict] = {}
    for cm in db.query(Community).filter_by(owner_id=uid).all():
        community_roles[cm.id] = {"role": "owner", "status": "active", "joined_at": None}
    for mem in db.query(CommunityMember).filter_by(user_id=uid).all():
        community_roles.setdefault(
            mem.community_id,
            {
                "role": mem.role,
                "status": mem.status or "active",
                "joined_at": _iso(mem.joined_at),
            },
        )
    communities_total = len(community_roles)
    communities = []
    if community_roles:
        rows = (
            db.query(Community)
            .filter(Community.id.in_(list(community_roles)[:MAX_OWN_SECTION]))
            .all()
        )
        for cm in rows:
            communities.append(
                {
                    "name": cm.name,
                    "description": cm.description,
                    "category": cm.category,
                    "is_public": bool(cm.is_public),
                    "created_at": _iso(cm.created_at),
                    **community_roles.get(cm.id, {}),
                }
            )

    # Call history: own calls only, peer shown by username/display name.
    call_q = db.query(CallHistory).filter(
        or_(CallHistory.caller_id == uid, CallHistory.callee_id == uid)
    )
    calls_total = call_q.count()
    call_rows = (
        call_q.order_by(desc(CallHistory.started_at), desc(CallHistory.id))
        .limit(MAX_OWN_SECTION)
        .all()
    )
    peer_ids = {
        (c.callee_id if c.caller_id == uid else c.caller_id) for c in call_rows
    }
    peer_ids.discard(None)
    peers = (
        {u.id: u for u in db.query(User).filter(User.id.in_(list(peer_ids))).all()}
        if peer_ids
        else {}
    )
    call_history = []
    for c in call_rows:
        outgoing = c.caller_id == uid
        peer = peers.get(c.callee_id if outgoing else c.caller_id)
        call_history.append(
            {
                "peer_username": peer.username if peer else None,
                "peer_display_name": peer.display_name if peer else None,
                "direction": "outgoing" if outgoing else "incoming",
                "call_type": c.call_type,
                "status": c.status,
                "started_at": _iso(c.started_at),
                "ended_at": _iso(c.ended_at),
                "duration_seconds": c.duration_seconds,
            }
        )

    return {
        "my_statuses": my_statuses,
        "channels": channels,
        "communities": communities,
        "call_history": call_history,
        "counts": {
            "my_statuses": statuses_total,
            "channels": channels_total,
            "communities": communities_total,
            "call_history": calls_total,
        },
    }

@router.get("/export")
def export_backup(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _check_export_rate(current_user.id)
    memberships = db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    conv_ids = [m.conversation_id for m in memberships[:MAX_CONVS]]
    convs = (
        db.query(Conversation).filter(Conversation.id.in_(conv_ids)).all()
        if conv_ids
        else []
    )

    # Batch users + members.
    all_members = (
        db.query(ConversationMember)
        .filter(ConversationMember.conversation_id.in_(conv_ids))
        .all()
        if conv_ids
        else []
    )
    user_ids = {m.user_id for m in all_members}
    user_ids.add(current_user.id)
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(list(user_ids))).all()}
        if user_ids
        else {}
    )

    members_by_conv: dict[int, list] = {}
    for m in all_members:
        members_by_conv.setdefault(m.conversation_id, []).append(m)

    out_convs = []
    total_messages = 0
    for c in convs:
        msgs = (
            db.query(Message)
            .filter_by(conversation_id=c.id)
            .order_by(desc(Message.id))
            .limit(MAX_MSGS_PER_CONV + 1)
            .all()
        )
        truncated = len(msgs) > MAX_MSGS_PER_CONV
        msgs = msgs[:MAX_MSGS_PER_CONV]
        msgs.reverse()
        total_messages += len(msgs)
        msg_ids = [m.id for m in msgs]
        atts_by_msg: dict[int, list] = {}
        if msg_ids:
            for a in (
                db.query(Attachment).filter(Attachment.message_id.in_(msg_ids)).all()
            ):
                atts_by_msg.setdefault(a.message_id, []).append(a)
        out_msgs = []
        for m in msgs:
            sender = users.get(m.sender_id) if m.sender_id else None
            # Phase 26.1 SECURITY: deleted content must not leak through
            # export (the row keeps it for moderation/audit), and another
            # sender's view-once message is withheld whether unviewed or
            # already burned. Own view-once keeps its content (it is the
            # exporter's own data). Attachments of withheld messages are
            # omitted too — a Cloudinary URL would defeat the withholding.
            withheld = None
            if m.is_deleted:
                withheld = "deleted"
            elif getattr(m, "view_once", False) and m.sender_id != current_user.id:
                withheld = "view_once"
            out_msgs.append(
                {
                    "sender_id": m.sender_id,
                    "sender_username": sender.username if sender else None,
                    "sender_display_name": sender.display_name if sender else None,
                    "content": None if withheld else m.content,
                    "content_withheld": withheld,
                    "message_type": m.message_type,
                    "is_edited": bool(m.is_edited),
                    "is_deleted": bool(m.is_deleted),
                    "is_pinned": bool(m.is_pinned),
                    "is_encrypted": bool(getattr(m, "is_encrypted", False)),
                    # Ciphertext nonce (not secret) so the device key could
                    # decrypt offline; without that key it stays unreadable.
                    "nonce": getattr(m, "nonce", None)
                    if getattr(m, "is_encrypted", False) and not withheld
                    else None,
                    "view_once": bool(getattr(m, "view_once", False)),
                    "created_at": _iso(m.created_at),
                    "attachments": []
                    if withheld
                    else [
                        {
                            "original_filename": a.original_filename,
                            "mime_type": a.mime_type,
                            "file_size": a.file_size,
                            "cloudinary_url": a.cloudinary_url,
                        }
                        for a in atts_by_msg.get(m.id, [])
                    ],
                }
            )
        mem_out = []
        for m in members_by_conv.get(c.id, []):
            u = users.get(m.user_id)
            if not u:
                continue
            mem_out.append(
                {
                    "user_id": u.id,
                    "username": u.username,
                    "display_name": u.display_name,
                    "role": m.role,
                }
            )
        my_mem = next(
            (m for m in members_by_conv.get(c.id, []) if m.user_id == current_user.id),
            None,
        )
        out_convs.append(
            {
                "is_group": bool(c.is_group),
                "title": c.title,
                "description": c.description,
                "avatar_url": c.avatar_url,
                "created_at": _iso(c.created_at),
                "my_role": my_mem.role if my_mem else None,
                "members": mem_out,
                "messages": out_msgs,
                "truncated": truncated,
            }
        )

    own = _own_data_sections(db, current_user)
    settings = db.query(UserSettings).filter_by(user_id=current_user.id).first()
    blocked = db.query(BlockedUser).filter_by(blocker_id=current_user.id).all()
    blocked_usernames = []
    for b in blocked:
        u = users.get(b.blocked_id) or db.query(User).filter_by(id=b.blocked_id).first()
        if u:
            blocked_usernames.append(u.username)

    return success_response(
        {
            "version": BACKUP_VERSION,
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "app": "kronizen",
            "user": {
                "username": current_user.username,
                "display_name": current_user.display_name,
                "email": current_user.email,
                "avatar_url": current_user.avatar_url,
                "about": current_user.about,
                "status_message": current_user.status_message,
            },
            "settings": _settings_to_dict(settings),
            "blocked_usernames": blocked_usernames,
            "conversations": out_convs,
            # Phase 26.1 own-data sections (export-only; restore ignores).
            "my_statuses": own["my_statuses"],
            "channels": own["channels"],
            "communities": own["communities"],
            "call_history": own["call_history"],
            "counts": {
                "conversations": len(out_convs),
                "messages": total_messages,
                **own["counts"],
            },
            "notes": [
                "File blobs are not embedded; attachments carry metadata + Cloudinary URL when present.",
                f"Capped at {MAX_CONVS} conversations / {MAX_MSGS_PER_CONV} messages per conversation; truncated flags mark cuts.",
                "Deleted messages and other people's view-once messages are exported with content withheld (null) and no attachments.",
                "Encrypted messages keep their ciphertext; they need the device key and are not readable in this export.",
                f"My statuses, channels, communities and call history are capped at {MAX_OWN_SECTION} each (counts show true totals) and are an export-only record - restore does not recreate them.",
            ],
        }
    )


@router.post("/restore")
def restore_backup(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid backup file")
    data = payload.get("backup") if isinstance(payload.get("backup"), dict) else payload
    if not isinstance(data, dict) or "conversations" not in data:
        raise HTTPException(status_code=400, detail="Not a Kronizen backup file")
    if data.get("app") not in (None, "kronizen", "kryzen", "kb-chat", "KB-CHAT"):
        raise HTTPException(status_code=400, detail="Unknown backup format")

    restored_profile = False
    restored_settings = False
    convs_restored = 0
    msgs_restored = 0

    # 1. Profile (safe fields only - never username/email/password).
    uinfo = data.get("user") or {}
    if isinstance(uinfo, dict):
        changed = False
        for field in ("display_name", "about", "avatar_url", "status_message"):
            if field in uinfo and uinfo[field] is not None:
                val = (
                    str(uinfo[field])[:500]
                    if isinstance(uinfo[field], str)
                    else uinfo[field]
                )
                if getattr(current_user, field, None) != val:
                    setattr(current_user, field, val)
                    changed = True
        if changed:
            restored_profile = True

    # 2. Settings (whitelist).
    sinfo = data.get("settings") or {}
    if isinstance(sinfo, dict):
        s = db.query(UserSettings).filter_by(user_id=current_user.id).first()
        if not s:
            s = UserSettings(user_id=current_user.id)
            db.add(s)
            db.flush()
        # Phase 26.1: validate every field; skip invalid ones, keep the
        # rest. New export-only sections (my_statuses / channels /
        # communities / call_history) are simply not read here.
        for k in SETTINGS_FIELDS:
            if k not in sinfo or sinfo[k] is None:
                continue
            val = sinfo[k]
            # Enum fields: same allowlists as settings.py. A tampered /
            # hand-edited backup must not store an unknown scope (which
            # would silently widen visibility) - skip just that field
            # and keep restoring the rest instead of failing the restore.
            allowed = ENUM_FIELD_ALLOWLISTS.get(k)
            if allowed is not None:
                if not isinstance(val, str):
                    continue
                val = val.lower()
                if val not in allowed:
                    continue
            elif k in BOOL_SETTINGS_FIELDS:
                if not isinstance(val, bool):
                    continue
            elif k in STRING_SETTINGS_FIELDS:
                if not isinstance(val, str) or not val.strip():
                    continue
                val = val.strip()[: STRING_SETTINGS_FIELDS[k]]
            elif k in ("quiet_start", "quiet_end"):
                if not isinstance(val, str) or not QUIET_HHMM_RE.match(val):
                    continue
            elif k == "quiet_utc_offset":
                if isinstance(val, bool) or not isinstance(val, int):
                    continue
                if not -720 <= val <= 840:
                    continue
            elif k == "default_disappearing":
                if isinstance(val, bool):
                    continue
                try:
                    val = int(val)
                except (TypeError, ValueError):
                    continue
                if val not in DEFAULT_DISAPPEARING_VALUES:
                    continue
            try:
                setattr(s, k, val)
                restored_settings = True
            except Exception:
                continue

    # 3. Conversations + messages (merge-only, never delete).
    def _parse_dt(v: Any):
        if not v:
            return None
        try:
            dt = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except Exception:
            return None

    for bc in (data.get("conversations") or [])[:MAX_CONVS]:
        if not isinstance(bc, dict):
            continue
        is_group = bool(bc.get("is_group"))
        bmsgs = bc.get("messages") or []
        if not isinstance(bmsgs, list):
            bmsgs = []
        target_conv: Conversation | None = None

        if not is_group:
            # 1-1: find the other participant by username.
            other_name = None
            for m in bc.get("members") or []:
                un = (m.get("username") or "").lower()
                if un and un != (current_user.username or "").lower():
                    other_name = un
                    break
            if not other_name:
                # Fallback: sender of first non-own message.
                for m in bmsgs:
                    un = (m.get("sender_username") or "").lower()
                    if un and un != (current_user.username or "").lower():
                        other_name = un
                        break
            if not other_name:
                continue
            other = db.query(User).filter_by(username=other_name).first()
            if not other:
                continue
            # Existing 1-1 shell?
            my_cids = {
                r.conversation_id
                for r in db.query(ConversationMember)
                .filter_by(user_id=current_user.id)
                .all()
            }
            other_cids = {
                r.conversation_id
                for r in db.query(ConversationMember).filter_by(user_id=other.id).all()
            }
            for cid in my_cids & other_cids:
                c = db.query(Conversation).filter_by(id=cid, is_group=False).first()
                if c:
                    mems = (
                        db.query(ConversationMember)
                        .filter_by(conversation_id=cid)
                        .all()
                    )
                    if {m.user_id for m in mems} == {current_user.id, other.id}:
                        target_conv = c
                        break
            if target_conv is None:
                target_conv = Conversation(is_group=False, created_by=current_user.id)
                db.add(target_conv)
                db.flush()
                db.add(
                    ConversationMember(
                        conversation_id=target_conv.id,
                        user_id=current_user.id,
                        role="member",
                    )
                )
                db.add(
                    ConversationMember(
                        conversation_id=target_conv.id, user_id=other.id, role="member"
                    )
                )
                db.flush()
                convs_restored += 1
        else:
            # Group: only recreate groups the restorer owned (avoids forging
            # someone else's group). Join other groups via invite links.
            if (bc.get("my_role") or "") != "owner":
                # Still import messages into a same-titled owned group if one
                # exists (e.g. same device, group still there).
                title = (bc.get("title") or "").strip()
                if not title:
                    continue
                target_conv = (
                    db.query(Conversation)
                    .filter_by(title=title, is_group=True, created_by=current_user.id)
                    .first()
                )
                if target_conv is None:
                    continue
            else:
                title = (
                    bc.get("title") or "Restored group"
                ).strip() or "Restored group"
                target_conv = (
                    db.query(Conversation)
                    .filter_by(title=title, is_group=True, created_by=current_user.id)
                    .first()
                )
                if target_conv is None:
                    target_conv = Conversation(
                        is_group=True,
                        title=title[:100],
                        description=(bc.get("description") or None),
                        avatar_url=(bc.get("avatar_url") or None),
                        created_by=current_user.id,
                    )
                    db.add(target_conv)
                    db.flush()
                    db.add(
                        ConversationMember(
                            conversation_id=target_conv.id,
                            user_id=current_user.id,
                            role="owner",
                        )
                    )
                    # Re-add members that still exist.
                    for m in bc.get("members") or []:
                        un = (m.get("username") or "").lower()
                        if not un:
                            continue
                        u = db.query(User).filter_by(username=un).first()
                        if not u or u.id == current_user.id:
                            continue
                        if (
                            db.query(ConversationMember)
                            .filter_by(conversation_id=target_conv.id, user_id=u.id)
                            .first()
                        ):
                            continue
                        role = (
                            m.get("role")
                            if m.get("role") in ("admin", "member")
                            else "member"
                        )
                        db.add(
                            ConversationMember(
                                conversation_id=target_conv.id, user_id=u.id, role=role
                            )
                        )
                    db.flush()
                    convs_restored += 1

        if target_conv is None:
            continue
        # Insert missing messages (dedupe by sender + content + timestamp).
        existing = {
            (
                (m.sender_id or 0),
                (m.content or "")[:200],
                (m.created_at.isoformat() if m.created_at else ""),
            )
            for m in db.query(Message).filter_by(conversation_id=target_conv.id).all()
        }
        # Map backup sender username -> real user id (None stays None/system).
        sender_cache: dict[str, int | None] = {}
        for bm in bmsgs[:MAX_MSGS_PER_CONV]:
            if not isinstance(bm, dict):
                continue
            content = bm.get("content") or ""
            if not content and not (bm.get("attachments") or []):
                continue
            if len(content) > 5000:
                content = content[:5000]
            sun = (bm.get("sender_username") or "").lower()
            if sun not in sender_cache:
                if not sun or sun in ("unknown",):
                    sender_cache[sun] = None
                else:
                    su = db.query(User).filter_by(username=sun).first()
                    # Only keep senders that belong to this conversation.
                    if (
                        su
                        and db.query(ConversationMember)
                        .filter_by(conversation_id=target_conv.id, user_id=su.id)
                        .first()
                    ):
                        sender_cache[sun] = su.id
                    elif su and su.id == current_user.id:
                        sender_cache[sun] = su.id
                    else:
                        sender_cache[sun] = None if not is_group else current_user.id
            sid = sender_cache[sun]
            created = _parse_dt(bm.get("created_at")) or datetime.now(timezone.utc)
            key = ((sid or 0), content[:200], created.isoformat())
            if key in existing:
                continue
            nm = Message(
                conversation_id=target_conv.id,
                sender_id=sid,
                content=content,
                message_type=bm.get("message_type") or "text",
                is_edited=bool(bm.get("is_edited")),
                created_at=created,
            )
            # Preserve pinned state when present.
            if bm.get("is_pinned"):
                nm.is_pinned = True
            db.add(nm)
            existing.add(key)
            msgs_restored += 1
        target_conv.updated_at = datetime.now(timezone.utc)

    db.commit()
    return success_response(
        {
            "restored_profile": restored_profile,
            "restored_settings": restored_settings,
            "conversations_restored": convs_restored,
            "messages_restored": msgs_restored,
        },
        f"Restore complete: {msgs_restored} messages, {convs_restored} new chats",
    )
