from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy import desc, asc, or_, func
from typing import Optional
from app.database.connection import get_db
from app.database.search import text_search_condition
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import ConversationMember
from app.models.message import Message, MessageReaction, Attachment
from app.schemas.message import MessageCreate, MessageUpdate, ReactionCreate
from app.schemas.common import success_response
from app.websocket.manager import manager
from app.utils.receipts import (
    receipt_map,
    receipt_maps,
    compute_status,
    broadcast_status_upgrades,
)

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy import desc, asc, or_, func
from typing import Optional
import re
import threading
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import ConversationMember
from app.models.message import Message, MessageReaction, Attachment
from app.schemas.common import success_response
from app.websocket.manager import manager
from app.utils.receipts import (
    receipt_map,
    receipt_maps,
    compute_status,
    broadcast_status_upgrades,
)

router = APIRouter(prefix="/api", tags=["messages"])

# Group @AI mentions: "@ai ...", "@kryzen ...", "@kb ..." (case-insensitive).
MENTION_RE = re.compile(r"^@(ai|kronizen|kryzen|kb)\b[\s,:-]*", re.IGNORECASE)
AI_SENDER_NAME = "Kronizen AI"
AI_CONTEXT_MESSAGES = 12
AI_MAX_QUESTION = 1000
AI_MAX_REPLY = 2000


def _maybe_answer_group_mention(
    conv_id: int, content: str, asker_name: str, is_group: bool
) -> None:
    """Fire-and-forget: answer a group @AI mention in the background."""
    if not is_group:
        return
    text = (content or "").strip()
    if not MENTION_RE.match(text):
        return
    question = MENTION_RE.sub("", text).strip()
    if not question:
        return
    t = threading.Thread(
        target=_answer_group_mention,
        args=(conv_id, question[:AI_MAX_QUESTION], asker_name),
        daemon=True,
    )
    t.start()


def _answer_group_mention(conv_id: int, question: str, asker_name: str) -> None:
    """Background worker: group context -> provider -> AI reply message."""
    import asyncio

    from app.database.connection import SessionLocal
    from app.models.conversation import Conversation

    db = SessionLocal()
    try:
        conv = db.query(Conversation).filter_by(id=conv_id, is_group=True).first()
        if not conv:
            return
        rows = (
            db.query(Message)
            .filter(
                Message.conversation_id == conv_id,
                Message.is_deleted == False,  # noqa: E712
                Message.message_type.in_(("text", "ai")),
                Message.is_encrypted == False,  # noqa: E712
            )
            .order_by(desc(Message.id))
            .limit(AI_CONTEXT_MESSAGES)
            .all()
        )
        history = []
        for m in reversed(rows):
            if m.message_type == "ai":
                history.append({"role": "assistant", "content": m.content or ""})
                continue
            who = None
            if m.sender_id:
                u = db.query(User).filter_by(id=m.sender_id).first()
                who = (u.display_name or u.username) if u else "Someone"
            history.append(
                {"role": "user", "content": f"{who or 'Someone'}: {m.content or ''}"}
            )
        prompt = [
            {
                "role": "system",
                "content": (
                    "You are Kronizen AI, a helpful assistant answering inside a "
                    "group chat. Address the asker by name when natural. Keep "
                    "replies under 120 words, plain text, no markdown headers."
                ),
            },
            *history,
            {"role": "user", "content": f"{asker_name}: {question}"},
        ]
        try:
            from app.ai.provider import get_ai_provider

            provider = get_ai_provider()
            reply = asyncio.run(provider.chat(prompt))
        except Exception as e:
            print(f"[ai-mention] provider failed: {e}")
            reply = "Sorry, I couldn't answer that right now. Try again in a bit."
        reply = (reply or "").strip()[
            :AI_MAX_REPLY
        ] or "Sorry, I came up empty — try rephrasing."
        ans = Message(
            conversation_id=conv_id,
            sender_id=None,
            content=reply,
            message_type="ai",
        )
        db.add(ans)
        db.commit()
        db.refresh(ans)
        from app.models.conversation import Conversation as _Conv

        _c = db.query(_Conv).filter_by(id=conv_id).first()
        if _c:
            from datetime import datetime, timezone as _tz

            _c.updated_at = datetime.now(_tz.utc)
            db.commit()
        payload = {
            "id": ans.id,
            "conversation_id": conv_id,
            "sender_id": None,
            "sender_username": "kryzen-ai",
            "sender_display_name": AI_SENDER_NAME,
            "sender_avatar": None,
            "content": reply,
            "message_type": "ai",
            "is_deleted": False,
            "is_edited": False,
            "created_at": ans.created_at.isoformat() if ans.created_at else None,
            "attachments": [],
            "reactions": [],
            "status": "sent",
        }

        # Member list is plain data: resolve it here (this thread owns `db`).
        try:
            _mids = _member_ids(db, conv_id)
        except Exception:
            _mids = []

        async def _run():
            try:
                await manager.broadcast_to_conversation(
                    conv_id,
                    {"type": "message.new", "payload": payload},
                    member_ids=_mids,
                )
            except Exception as e:
                print(f"[ai-mention] fan-out failed: {e}")
            try:
                from app.database.connection import SessionLocal as _SL
                from app.utils.fcm import notify_new_message

                _pdb = _SL()
                try:
                    await notify_new_message(_pdb, conv_id, payload, None)
                finally:
                    _pdb.close()
            except Exception as e:
                print(f"[ai-mention] push failed: {e}")

        manager.spawn(_run())
    finally:
        db.close()


def _is_member(db: Session, conv_id: int, user_id: int) -> bool:
    return (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
        is not None
    )


def _member_ids(db: Session, conv_id: int):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]


def _broadcast_soon(conv_id: int, event: dict, member_ids: list) -> None:
    """Fan out a WS event without delaying the HTTP response.

    All callers commit first and pass plain-data payloads, so backgrounding
    only changes timing, never content. Loop-safe: works from sync
    (threadpool) endpoints too.
    """

    async def _run():
        try:
            await manager.broadcast_to_conversation(
                conv_id, event, member_ids=member_ids
            )
        except Exception as e:
            print(f"[messages] fan-out failed ({event.get('type')}): {e}")

    manager.spawn(_run())


def _broadcast_status_soon(
    conv_id: int, reader_id: int, old_id, new_id, member_ids: list
) -> None:
    """Status-tick fan-out without delaying the HTTP response.

    broadcast_status_upgrades walks messages and pushes every member socket;
    awaiting it in read paths (history fetch, mark read/delivered) made those
    calls wait on everyone's connection health. Cursors are already committed
    by the caller, so backgrounding only delays tick events, never state.
    Uses a fresh session: the request's db is closed once we respond.
    Loop-safe: works from sync (threadpool) endpoints too.
    """

    async def _run():
        from app.database.connection import SessionLocal

        fdb = SessionLocal()
        try:
            await broadcast_status_upgrades(
                fdb, conv_id, reader_id, old_id, new_id, member_ids
            )
        except Exception as e:
            print(f"[messages] status fan-out failed: {e}")
        finally:
            fdb.close()

    manager.spawn(_run())


def _message_to_dict(msg: Message, receipts: dict = None, viewer_id: int = None):
    """Convert message to dict - relationships already loaded via eager loading.

    Pass a receipts map ({user_id: (delivered_id, read_id)}) to compute the
    real tick status; without it the status falls back to "sent".

    viewer_id gates view-once secrecy: everyone except the sender sees an
    empty body until (and only through) the explicit view-once call, which
    teams with the masked live broadcast so plaintext is never pushed.
    """
    sender = msg.sender
    atts = msg.attachments
    reacts = msg.reactions
    reply_content = None
    reply_sender = None
    reply_type = None
    if msg.reply_to_id:
        replied = msg.reply_to
        if replied:
            reply_type = replied.message_type
            rs = getattr(replied, "sender", None)
            reply_sender = (rs.display_name or rs.username) if rs else None
        if replied and not replied.is_deleted:
            if replied.view_once and viewer_id != replied.sender_id:
                reply_content = "👁 View-once message"
            else:
                # Never leak ciphertext into quoted previews.
                reply_content = (
                    "🔒 Encrypted message" if replied.is_encrypted else replied.content
                )
        elif replied and replied.is_deleted:
            reply_content = "Message deleted"
    content = msg.content
    nonce = msg.nonce
    if msg.is_deleted:
        content = "Message deleted"
    elif msg.view_once and viewer_id is not None and viewer_id != msg.sender_id:
        # Withheld until the explicit tap-to-view call burns it.
        content = ""
        nonce = None
    voice_dur = msg.voice_duration
    # Find voice attachment (first attachment with audio mime type)
    voice_att = None
    for a in atts:
        if a.mime_type and a.mime_type.startswith("audio/"):
            voice_att = a
            break
    voice_cloudinary_url = voice_att.cloudinary_url if voice_att else None
    return {
        "id": msg.id,
        "conversation_id": msg.conversation_id,
        "sender_id": msg.sender_id,
        "sender_username": sender.username
        if sender
        else ("kryzen-ai" if msg.message_type == "ai" else None),
        "sender_display_name": sender.display_name
        if sender
        else ("Kronizen AI" if msg.message_type == "ai" else None),
        "sender_avatar": sender.avatar_url if sender else None,
        "content": content,
        "message_type": msg.message_type,
        "is_encrypted": bool(msg.is_encrypted),
        "nonce": nonce,
        "view_once": bool(msg.view_once),
        "viewed_once": bool(msg.viewed_once),
        "voice_duration": voice_dur,
        "reply_to_id": msg.reply_to_id,
        "reply_to_content": reply_content,
        "reply_to_sender": reply_sender,
        "reply_to_type": reply_type,
        "is_deleted": msg.is_deleted,
        "is_edited": msg.is_edited,
        "is_pinned": msg.is_pinned,
        "pinned_at": msg.pinned_at.isoformat() if msg.pinned_at else None,
        "is_passport": bool(getattr(msg, "is_passport", False) or False),
        "passport_root_id": getattr(msg, "passport_root_id", None),
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
        "updated_at": msg.updated_at.isoformat() if msg.updated_at else None,
        "attachments": [
            {
                "id": a.id,
                "filename": a.filename,
                "original_filename": a.original_filename,
                "file_path": a.file_path,
                "file_size": a.file_size,
                "mime_type": a.mime_type,
                "cloudinary_url": a.cloudinary_url,
            }
            for a in atts
        ],
        "reactions": [
            {
                "id": r.id,
                "user_id": r.user_id,
                "username": r.user.username if r.user else None,
                "emoji": r.emoji,
            }
            for r in reacts
        ],
        "status": compute_status(msg.id, msg.sender_id, receipts)
        if receipts is not None
        else "sent",
        "voice_cloudinary_url": voice_cloudinary_url,
    }


def _get_messages_query(db: Session, conv_id: int = None):
    """Build query with eager loading to avoid N+1.

    Phase 42: collections (attachments, reactions) use selectinload —
    joinedload on two collections multiplies rows (attachments x
    reactions per message) and ships the duplicates from Postgres.
    Many-to-one sender/reply_to stay joinedload (no duplication).
    """
    q = db.query(Message).options(
        joinedload(Message.sender),
        selectinload(Message.attachments),
        selectinload(Message.reactions).joinedload(MessageReaction.user),
        joinedload(Message.reply_to).joinedload(Message.sender),
    )
    if conv_id is not None:
        q = q.filter(Message.conversation_id == conv_id)
    return q


@router.get("/conversations/{conv_id}/messages")
def list_messages(
    conv_id: int,
    limit: int = Query(50, ge=1, le=100),
    before: Optional[int] = Query(
        None, description="cursor: message id before which to fetch"
    ),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a member")
    # Per-user clear-chat marker: hide everything at/below it for this member.
    cleared = membership.cleared_before_id or 0

    q = _get_messages_query(db, conv_id).filter(Message.id > cleared)
    if search:
        q = q.filter(text_search_condition(db, [Message.content], search))
    if before:
        q = q.filter(Message.id < before)

    msgs = q.order_by(desc(Message.id)).limit(limit).all()
    msgs.reverse()  # oldest first

    member_ids = _member_ids(db, conv_id)

    # Fetching = arrival on this device: advance our delivered cursor so the
    # sender's ticks upgrade from single to double even after offline gaps.
    # Phase 42: flush (not commit) before serializing. The old commit
    # expired every loaded message (expire_on_commit), so _message_to_dict
    # re-fetched each row + relationships one by one — 56 queries for a
    # 50-message page. Flush makes the cursor visible to receipt_map in
    # this transaction; the commit below persists it before responding,
    # so tick values and durability are unchanged.
    upgraded_from = None
    newest_id = msgs[-1].id if msgs else None
    if newest_id is not None:
        if (membership.last_delivered_message_id or 0) < newest_id:
            upgraded_from = membership.last_delivered_message_id or 0
            membership.last_delivered_message_id = newest_id
            db.flush()

    receipts = receipt_map(db, conv_id)
    result = [_message_to_dict(m, receipts, current_user.id) for m in msgs]

    # has_more? Existence probe (LIMIT 1) instead of COUNT(*) over the
    # whole remaining history; same filters as the page query.
    has_more = False
    if len(msgs) == limit and msgs:
        probe = db.query(Message.id).filter(
            Message.conversation_id == conv_id,
            Message.id < msgs[0].id,
            Message.id > cleared,
        )
        if search:
            probe = probe.filter(text_search_condition(db, [Message.content], search))
        has_more = probe.first() is not None

    if upgraded_from is not None:
        db.commit()
        _broadcast_status_soon(
            conv_id, current_user.id, upgraded_from, newest_id, member_ids
        )
    return success_response({"messages": result, "has_more": has_more})


@router.post("/conversations/{conv_id}/messages")
def create_message(
    conv_id: int,
    payload: MessageCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    # Blocked users cannot exchange 1-1 messages in either direction.
    from app.models.conversation import Conversation as _Conv
    from app.api.extended import _blocked_pair as _is_blocked

    _conv = db.query(_Conv).filter_by(id=conv_id).first()
    if _conv is not None and bool(getattr(_conv, "only_admins_can_send", False)):
        _my_role = (
            db.query(ConversationMember)
            .filter_by(conversation_id=conv_id, user_id=current_user.id)
            .first()
        )
        if not _my_role or (_my_role.role not in ("owner", "admin")):
            raise HTTPException(
                status_code=403,
                detail="Only admins can send messages in this group",
            )
    if _conv is not None and not _conv.is_group:
        _other = (
            db.query(ConversationMember.user_id)
            .filter(
                ConversationMember.conversation_id == conv_id,
                ConversationMember.user_id != current_user.id,
            )
            .first()
        )
        if _other and _is_blocked(db, current_user.id, _other[0]):
            raise HTTPException(status_code=403, detail="You cannot message this user")
    if (
        _conv is not None
        and _conv.is_group
        and bool(getattr(_conv, "only_admins_can_send", False))
    ):
        _role = (
            db.query(ConversationMember.role)
            .filter(
                ConversationMember.conversation_id == conv_id,
                ConversationMember.user_id == current_user.id,
            )
            .scalar()
        )
        if _role not in ("owner", "admin"):
            raise HTTPException(
                status_code=403, detail="Only admins can send in this group"
            )
    # Slow mode (Telegram-style): members must wait X seconds between sends.
    # Owners/admins are exempt, like Telegram.
    if _conv is not None and _conv.is_group:
        _slow = getattr(_conv, "slow_mode_seconds", None) or 0
        if _slow and _slow > 0:
            _my_role = (
                db.query(ConversationMember.role)
                .filter(
                    ConversationMember.conversation_id == conv_id,
                    ConversationMember.user_id == current_user.id,
                )
                .scalar()
            )
            if _my_role not in ("owner", "admin"):
                from datetime import datetime, timezone as _tz

                _last = (
                    db.query(Message)
                    .filter(
                        Message.conversation_id == conv_id,
                        Message.sender_id == current_user.id,
                    )
                    .order_by(desc(Message.id))
                    .first()
                )
                if _last is not None and _last.created_at is not None:
                    _created = _last.created_at
                    if _created.tzinfo is None:
                        _created = _created.replace(tzinfo=_tz.utc)
                    _elapsed = (datetime.now(_tz.utc) - _created).total_seconds()
                    if _elapsed < _slow:
                        _retry = int(_slow - _elapsed) + 1
                        raise HTTPException(
                            status_code=429,
                            detail=f"Slow mode: wait {_retry}s before sending again",
                            headers={"Retry-After": str(_retry)},
                        )
    if not payload.content and not payload.attachment_ids:
        raise HTTPException(
            status_code=400, detail="Message content or attachment required"
        )
    if payload.reply_to_id:
        replied = (
            db.query(Message)
            .filter_by(id=payload.reply_to_id, conversation_id=conv_id)
            .first()
        )
        if not replied:
            raise HTTPException(status_code=404, detail="Replied message not found")

    content = payload.content or ""
    if len(content) > 5000:
        raise HTTPException(status_code=400, detail="Message too long")

    msg_type = payload.message_type or "text"
    if msg_type not in (
        "text",
        "image",
        "file",
        "voice",
        "video_note",
        "system",
        "live_location",
        "location",
        "contact",
        "ai",
    ):
        msg_type = "text"

    voice_duration = payload.voice_duration

    # Client dedupe key: echoed in the HTTP response and the WS broadcast
    # so the sender reconciles its optimistic row. Never stored (no schema).
    client_id = (payload.client_id or "").strip() or None

    # View-once v1: plain 1-1 text only. Groups stay out because a single
    # global burn flag cannot express per-recipient viewing.
    view_once = bool(payload.view_once)
    if view_once:
        if msg_type != "text" or payload.attachment_ids or payload.voice_file_id:
            raise HTTPException(
                status_code=400, detail="View-once supports plain text only (v1)"
            )
        _vo_conv = db.query(_Conv).filter_by(id=conv_id).first()
        if _vo_conv is not None and _vo_conv.is_group:
            raise HTTPException(status_code=400, detail="View-once is 1-1 only in v1")

    # E2EE removed: clients send plaintext. Flags still stored verbatim so
    # legacy sealed rows keep their shape (previews mask them, see below).
    is_encrypted = bool(payload.is_encrypted)
    nonce = payload.nonce

    # Message passport v1: plain text only (no view-once/ciphertext chains).
    want_passport = bool(getattr(payload, "passport", False) or False)
    if want_passport and (view_once or is_encrypted or msg_type != "text"):
        raise HTTPException(status_code=400, detail="Passports support plain text only")

    msg = Message(
        conversation_id=conv_id,
        sender_id=current_user.id,
        content=content,
        message_type=msg_type,
        reply_to_id=payload.reply_to_id,
        voice_duration=voice_duration,
        is_encrypted=is_encrypted,
        nonce=nonce,
        view_once=view_once,
    )
    db.add(msg)
    db.flush()
    if want_passport:
        from app.models.message import PassportHop as _Hop

        msg.is_passport = True
        msg.passport_root_id = msg.id
        db.add(_Hop(root_message_id=msg.id, message_id=msg.id, user_id=current_user.id))

    # attach attachments if any (collect them for the echo below)
    linked_atts = []
    if payload.attachment_ids:
        for aid in payload.attachment_ids:
            att = (
                db.query(Attachment)
                .filter_by(id=aid, uploader_id=current_user.id)
                .first()
            )
            if att:
                att.message_id = msg.id
                linked_atts.append(att)

    # Voice messages may reference the audio attachment via voice_file_id
    # instead of (or in addition to) attachment_ids — link it if not already.
    if msg_type == "voice" and payload.voice_file_id:
        if not payload.attachment_ids or payload.voice_file_id not in (
            payload.attachment_ids or []
        ):
            voice_att = (
                db.query(Attachment)
                .filter_by(id=payload.voice_file_id, uploader_id=current_user.id)
                .first()
            )
            if voice_att:
                voice_att.message_id = msg.id
                linked_atts.append(voice_att)

    # Single commit for message + attachments + conversation updated_at
    from app.models.conversation import Conversation
    from datetime import datetime, timezone

    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if conv:
        conv.updated_at = datetime.now(timezone.utc)
        # Group Pet grows as the group chats (+1 XP per message).
        if conv.is_group:
            try:
                conv.pet_xp = (conv.pet_xp or 0) + 1
            except Exception:
                pass

    db.commit()
    # Columns only (id, server timestamps) — no joined reload. The echo is
    # built from in-memory state below: a brand-new id is above every read
    # cursor by construction, so its sender-side status is always "sent"
    # and reactions are always empty. Saves 3 round trips per send.
    db.refresh(msg)
    reply_content = None
    reply_sender = None
    reply_type = None
    if msg.reply_to_id:
        replied = db.query(Message).filter_by(id=msg.reply_to_id).first()
        if replied:
            reply_type = replied.message_type
            rs = getattr(replied, "sender", None)
            reply_sender = (rs.display_name or rs.username) if rs else None
        if replied and not replied.is_deleted:
            if replied.view_once and current_user.id != replied.sender_id:
                reply_content = "👁 View-once message"
            else:
                reply_content = (
                    "🔒 Encrypted message" if replied.is_encrypted else replied.content
                )
        elif replied and replied.is_deleted:
            reply_content = "Message deleted"
    voice_cloudinary_url = None
    for a in linked_atts:
        if a.mime_type and a.mime_type.startswith("audio/"):
            voice_cloudinary_url = a.cloudinary_url
            break
    msg_dict = {
        "id": msg.id,
        "conversation_id": conv_id,
        "sender_id": current_user.id,
        "sender_username": current_user.username,
        "sender_display_name": current_user.display_name,
        "sender_avatar": current_user.avatar_url,
        "content": content,
        "message_type": msg_type,
        "is_encrypted": is_encrypted,
        "nonce": nonce,
        "view_once": view_once,
        "viewed_once": False,
        "voice_duration": voice_duration,
        "reply_to_id": msg.reply_to_id,
        "reply_to_content": reply_content,
        "reply_to_sender": reply_sender,
        "reply_to_type": reply_type,
        "is_deleted": False,
        "is_edited": False,
        "is_pinned": False,
        "pinned_at": None,
        "is_passport": want_passport,
        "passport_root_id": msg.id if want_passport else None,
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
        "updated_at": msg.updated_at.isoformat() if msg.updated_at else None,
        "attachments": [
            {
                "id": a.id,
                "filename": a.filename,
                "original_filename": a.original_filename,
                "file_path": a.file_path,
                "file_size": a.file_size,
                "mime_type": a.mime_type,
                "cloudinary_url": a.cloudinary_url,
            }
            for a in linked_atts
        ],
        "reactions": [],
        "status": "sent",
        "voice_cloudinary_url": voice_cloudinary_url,
        "client_id": client_id,
    }
    is_view_once = view_once

    # Fan-out AFTER responding: slow/offline recipients must not delay the
    # sender's HTTP round-trip (this was adding seconds on production).
    # Uses only plain-data locals: the request session may be closed.
    _fanout_sender_id = current_user.id
    _fanout_view_once = is_view_once

    async def _fanout():
        from app.database.connection import SessionLocal

        pdb = SessionLocal()
        try:
            member_ids = _member_ids(pdb, conv_id)
        finally:
            pdb.close()
        try:
            if _fanout_view_once:
                # Never push view-once plaintext: the sender gets the full
                # echo, everyone else an empty shell. Content is served only
                # by the explicit view-once call, which burns it.
                masked = {**msg_dict, "content": "", "nonce": None}
                await manager.send_to_user(
                    _fanout_sender_id,
                    {"type": "message.new", "payload": msg_dict},
                )
                await manager.broadcast_to_conversation(
                    conv_id,
                    {"type": "message.new", "payload": masked},
                    member_ids=[m for m in member_ids if m != _fanout_sender_id],
                )
            else:
                await manager.broadcast_to_conversation(
                    conv_id,
                    {"type": "message.new", "payload": msg_dict},
                    member_ids=member_ids,
                )
        except Exception as e:
            print(f"[messages] message.new fan-out failed: {e}")
        # Push members with no live socket.
        try:
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_new_message

            pdb = SessionLocal()
            try:
                await notify_new_message(pdb, conv_id, msg_dict, _fanout_sender_id)
            finally:
                pdb.close()
        except Exception as e:
            print(f"[messages] push fan-out failed: {e}")

    manager.spawn(_fanout())
    # Group @AI mention: answered in the background (never delays the send).
    try:
        _maybe_answer_group_mention(
            conv_id,
            content,
            current_user.display_name or current_user.username or "Someone",
            bool(conv and conv.is_group),
        )
    except Exception as e:
        print(f"[ai-mention] trigger failed: {e}")
    return success_response(msg_dict, "Message sent")


@router.patch("/messages/{message_id}")
def edit_message(
    message_id: int,
    payload: MessageUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if msg.sender_id != current_user.id:
        raise HTTPException(status_code=403, detail="Can only edit own messages")
    if msg.is_deleted:
        raise HTTPException(status_code=400, detail="Cannot edit deleted message")
    if msg.view_once:
        raise HTTPException(
            status_code=400, detail="View-once messages cannot be edited"
        )
    if payload.content is not None:
        if not payload.content.strip():
            raise HTTPException(status_code=400, detail="Message content required")
        if len(payload.content) > 5000:
            raise HTTPException(status_code=400, detail="Message too long")
        msg.content = payload.content
    if payload.voice_duration is not None:
        if msg.message_type != "voice":
            raise HTTPException(
                status_code=400, detail="voice_duration only applies to voice messages"
            )
        msg.voice_duration = payload.voice_duration
    if payload.content is None and payload.voice_duration is None:
        raise HTTPException(status_code=400, detail="Nothing to update")
    msg.is_edited = True
    db.commit()
    db.refresh(msg)
    msg_dict = _message_to_dict(
        msg, receipt_map(db, msg.conversation_id), current_user.id
    )
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {"type": "message.updated", "payload": msg_dict},
        member_ids=member_ids,
    )
    return success_response(msg_dict, "Message updated")


@router.delete("/messages/{message_id}")
def delete_message(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if msg.sender_id != current_user.id:
        raise HTTPException(status_code=403, detail="Can only delete own messages")
    msg.is_deleted = True
    msg.content = "Message deleted"
    from datetime import datetime, timezone

    msg.deleted_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(msg)
    msg_dict = _message_to_dict(
        msg, receipt_map(db, msg.conversation_id), current_user.id
    )
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {
            "type": "message.deleted",
            "payload": {
                "id": msg.id,
                "conversation_id": msg.conversation_id,
                "is_deleted": True,
                "content": "Message deleted",
            },
        },
        member_ids=member_ids,
    )
    return success_response(msg_dict, "Message deleted")


@router.post("/messages/{message_id}/reactions")
def add_reaction(
    message_id: int,
    payload: ReactionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    existing = (
        db.query(MessageReaction)
        .filter_by(message_id=message_id, user_id=current_user.id, emoji=payload.emoji)
        .first()
    )
    if existing:
        return success_response(
            {"message_id": message_id, "emoji": payload.emoji}, "Already reacted"
        )
    react = MessageReaction(
        message_id=message_id, user_id=current_user.id, emoji=payload.emoji
    )
    db.add(react)
    db.commit()
    db.refresh(react)
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {
            "type": "reaction.added",
            "payload": {
                "message_id": message_id,
                "user_id": current_user.id,
                "emoji": payload.emoji,
                "id": react.id,
            },
        },
        member_ids=member_ids,
    )
    return success_response(
        {"id": react.id, "message_id": message_id, "emoji": payload.emoji},
        "Reaction added",
    )


@router.delete("/messages/{message_id}/reactions")
def remove_reaction(
    message_id: int,
    emoji: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    react = (
        db.query(MessageReaction)
        .filter_by(message_id=message_id, user_id=current_user.id, emoji=emoji)
        .first()
    )
    if not react:
        raise HTTPException(status_code=404, detail="Reaction not found")
    db.delete(react)
    db.commit()
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {
            "type": "reaction.removed",
            "payload": {
                "message_id": message_id,
                "user_id": current_user.id,
                "emoji": emoji,
            },
        },
        member_ids=member_ids,
    )
    return success_response(None, "Reaction removed")


@router.post("/messages/{message_id}/read")
def mark_message_read(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    from app.models.conversation import ConversationMember
    from app.utils.privacy import receipts_allowed

    if not receipts_allowed(db, current_user.id):
        # Opted out: acknowledge locally only, never store or broadcast.
        # Delivery acks still flow via /delivered, so senders keep grey ticks.
        return success_response(None, "Read receipts disabled")

    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id, user_id=current_user.id)
        .first()
    )
    old_read = None
    if membership:
        old_read = membership.last_read_message_id
        if old_read is None or message_id > old_read:
            membership.last_read_message_id = message_id
        # Seeing a message implies it reached this device.
        if (membership.last_delivered_message_id or 0) < message_id:
            membership.last_delivered_message_id = message_id
        db.commit()
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {
            "type": "message.read",
            "payload": {
                "message_id": message_id,
                "conversation_id": msg.conversation_id,
                "user_id": current_user.id,
            },
        },
        member_ids=member_ids,
    )
    _broadcast_status_soon(
        msg.conversation_id, current_user.id, old_read, message_id, member_ids
    )
    return success_response(None, "Marked read")


@router.post("/messages/{message_id}/delivered")
def mark_message_delivered(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Device-arrival ack: message reached the recipient's device (2nd tick)."""
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    from app.models.conversation import ConversationMember

    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id, user_id=current_user.id)
        .first()
    )
    old_delivered = None
    if membership:
        old_delivered = membership.last_delivered_message_id
        if (old_delivered or 0) < message_id:
            membership.last_delivered_message_id = message_id
            db.commit()
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_status_soon(
        msg.conversation_id,
        current_user.id,
        old_delivered,
        message_id,
        member_ids,
    )
    return success_response(None, "Marked delivered")


@router.get("/messages/{message_id}/receipts")
def message_receipts(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """WhatsApp-style message info: who read / received / hasn't yet.

    Derived from per-member read/delivery cursors (no per-message rows to
    store). Only the sender may view.
    """
    from app.models.conversation import ConversationMember
    from app.models.user import User as UserModel

    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if msg.sender_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the sender can view receipts")
    members = (
        db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id)
        .all()
    )
    other_ids = [m.user_id for m in members if m.user_id != current_user.id]
    users = (
        {u.id: u for u in db.query(UserModel).filter(UserModel.id.in_(other_ids)).all()}
        if other_ids
        else {}
    )
    read, delivered, sent = [], [], []
    for m in members:
        if m.user_id == current_user.id:
            continue
        u = users.get(m.user_id)
        entry = {
            "user_id": m.user_id,
            "display_name": u.display_name if u else None,
            "username": u.username if u else None,
            "avatar_url": u.avatar_url if u else None,
        }
        if (m.last_read_message_id or 0) >= message_id:
            read.append(entry)
        elif (m.last_delivered_message_id or 0) >= message_id:
            delivered.append(entry)
        else:
            sent.append(entry)
    return success_response({"read": read, "delivered": delivered, "sent": sent})


@router.post("/messages/{message_id}/view-once")
def view_once_message(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Explicit tap-to-view for a view-once message. Burns on first read by
    anyone except the sender: content/nonce are returned exactly once, then
    wiped. History, search, previews, and the live broadcast never carry the
    plaintext for non-senders, so this call is the only way to see it."""
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg or msg.is_deleted:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if not msg.view_once:
        raise HTTPException(status_code=400, detail="Not a view-once message")
    if msg.sender_id == current_user.id:
        return success_response(
            {"viewed": bool(msg.viewed_once), "content": None},
            "Own message",
        )
    if msg.viewed_once:
        raise HTTPException(status_code=410, detail="Already viewed")
    content, nonce, is_encrypted = msg.content, msg.nonce, bool(msg.is_encrypted)
    msg.content = ""
    msg.nonce = None
    msg.viewed_once = True
    db.commit()
    return success_response(
        {"content": content, "nonce": nonce, "is_encrypted": is_encrypted},
        "Viewed once",
    )


@router.get("/messages/search")
def search_messages(
    q: str = Query(..., min_length=1),
    conversation_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    my_memberships = (
        db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    )
    member_convs = [m.conversation_id for m in my_memberships]
    if not member_convs:
        return success_response([])
    cleared_by_conv = {
        m.conversation_id: (m.cleared_before_id or 0) for m in my_memberships
    }
    query = _get_messages_query(db).filter(
        Message.conversation_id.in_(member_convs),
        Message.is_deleted == False,
        text_search_condition(db, [Message.content], q),
    )
    if conversation_id:
        if conversation_id not in member_convs:
            raise HTTPException(status_code=403, detail="Not a member")
        query = query.filter(Message.conversation_id == conversation_id)
    # Over-fetch: cleared messages are dropped after the query.
    msgs = [
        m
        for m in query.order_by(desc(Message.created_at)).limit(100).all()
        if m.id > cleared_by_conv.get(m.conversation_id, 0)
    ][:50]
    # Phase 42: receipts for every represented conversation in one query
    # (was one receipt_map query per conversation in the results).
    receipts_by_conv = receipt_maps(db, [m.conversation_id for m in msgs])
    result = [
        _message_to_dict(m, receipts_by_conv.get(m.conversation_id, {}), current_user.id)
        for m in msgs
    ]
    return success_response(result)


@router.post("/messages/{message_id}/pin")
def pin_message(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if msg.view_once:
        raise HTTPException(
            status_code=400, detail="View-once messages cannot be pinned"
        )
    from datetime import datetime, timezone

    msg.is_pinned = True
    msg.pinned_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(msg)
    msg_dict = _message_to_dict(
        msg, receipt_map(db, msg.conversation_id), current_user.id
    )
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {"type": "message.pinned", "payload": msg_dict},
        member_ids=member_ids,
    )
    return success_response(msg_dict, "Message pinned")


@router.post("/messages/{message_id}/unpin")
def unpin_message(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if not _is_member(db, msg.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    msg.is_pinned = False
    msg.pinned_at = None
    db.commit()
    db.refresh(msg)
    msg_dict = _message_to_dict(
        msg, receipt_map(db, msg.conversation_id), current_user.id
    )
    member_ids = _member_ids(db, msg.conversation_id)
    _broadcast_soon(
        msg.conversation_id,
        {"type": "message.unpinned", "payload": msg_dict},
        member_ids=member_ids,
    )
    return success_response(msg_dict, "Message unpinned")


@router.get("/conversations/{conv_id}/pinned")
def list_pinned_messages(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a member")
    # Phase 33: pins at/below the viewer's clear watermark (and deleted
    # pins) stay hidden for the clearer; the pin itself is untouched, so
    # other members still see it. Scope=all clear unpins for everyone.
    cleared = membership.cleared_before_id or 0
    msgs = (
        _get_messages_query(db, conv_id)
        .filter(Message.is_pinned == True)  # noqa: E712
        .filter(Message.id > cleared)
        .filter(Message.is_deleted == False)  # noqa: E712
        .order_by(desc(Message.pinned_at))
        .limit(50)
        .all()
    )
    receipts = receipt_map(db, conv_id)
    return success_response(
        [_message_to_dict(m, receipts, current_user.id) for m in msgs]
    )
