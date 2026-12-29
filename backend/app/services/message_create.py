"""Phase 46: shared message-create service (HTTP + WebSocket).

One implementation of every send gate, reused by:
- ``POST /api/conversations/{id}/messages`` (app.api.messages), and
- the ``message.send`` WebSocket frame (app.websocket.chat).

The WS path exists because per-message HTTP costs a full request round
trip (TLS/headers/auth JOIN) on top of the DB work; over the already
authenticated socket a send is one frame + one ack. Gates, idempotency
and fan-out are identical on both paths by construction.

Round-trip budget (sequential DB statements; each is a network RTT when
the DB is not co-located with the web service):
- Warm caches, plain text: INSERT + conversation UPDATE + COMMIT = 3.
  Membership/role/flags, DM block, slow-mode stamp and client_id replay
  come from app.services.send_cache (30s TTL + ORM-event invalidation;
  see that module for the exact correctness bounds).
- Cold caches: + membership/idempotency merged query, + block or
  slow-mode probe. Reply/attachment sends add their one probe each.
- HTTP adds the auth JOIN (1 query, Phase 42); WS adds none per message
  (socket authenticated at connect, session liveness re-checked at most
  every 30s — see app.websocket.chat).

Fan-out (message.new to members, push to offline members, group @AI) is
backgrounded exactly as in Phase 45 and never delays the ack/response.
``origin_socket`` excludes only the sending socket from the echo (the ack
replaces it); the sender's other devices still receive message.new.
"""

import re
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import desc, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models.conversation import Conversation, ConversationMember
from app.models.message import Attachment, Message, MessageReaction
from app.models.user import BlockedUser, User
from app.schemas.message import MessageCreate
from app.services import send_cache
from app.services.errors import ServiceError
from app.utils.receipts import compute_status, receipt_map
from app.websocket.manager import manager

send_cache.register_invalidation_listeners()

# Group @AI mentions: "@ai ...", "@kryzen ...", "@kb ..." (case-insensitive).
MENTION_RE = re.compile(r"^@(ai|kronizen|kryzen|kb)\b[\s,:-]*", re.IGNORECASE)
AI_SENDER_NAME = "Kronizen AI"
AI_CONTEXT_MESSAGES = 12
AI_MAX_QUESTION = 1000
AI_MAX_REPLY = 2000


class MessageSendError(ServiceError):
    """A send-gate rejection with a stable machine code for WS clients.

    ``retryable`` tells the client whether re-sending the same client_id
    later can succeed (slow mode / rate limit / server error) versus a
    permanent rejection (not a member, blocked, bad payload).
    """

    def __init__(
        self,
        status_code: int,
        detail: str,
        code: str,
        retryable: bool = False,
        retry_after: Optional[int] = None,
    ):
        super().__init__(status_code, detail)
        self.code = code
        self.retryable = retryable
        self.retry_after = retry_after


@dataclass
class SenderIdentity:
    """Plain-data sender snapshot (no ORM object crosses threads/sessions)."""

    id: int
    username: Optional[str] = None
    display_name: Optional[str] = None
    avatar_url: Optional[str] = None

    @classmethod
    def from_user(cls, user) -> "SenderIdentity":
        return cls(
            id=user.id,
            username=user.username,
            display_name=user.display_name,
            avatar_url=user.avatar_url,
        )


@dataclass
class SendResult:
    message: dict
    replayed: bool = False
    # Fan-out kwargs for _schedule_fanout when the caller deferred it
    # (WS path: the DB work runs in a threadpool with no event loop, so
    # the handler schedules fan-out on its own loop after the ack path).
    fanout: Optional[dict] = None


def member_ids(db: Session, conv_id: int):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]


def message_to_dict(msg: Message, receipts: dict = None, viewer_id: int = None):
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
        # Phase 45: lets a history refetch reconcile (drop) the matching
        # optimistic temp row instead of showing both copies.
        "client_id": getattr(msg, "client_id", None),
    }


def get_messages_query(db: Session, conv_id: int = None):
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


def maybe_answer_group_mention(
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
        _c = db.query(Conversation).filter_by(id=conv_id).first()
        if _c:
            _c.updated_at = datetime.now(timezone.utc)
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
            _mids = member_ids(db, conv_id)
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


def _existing_message_dict(db: Session, conv_id: int, sender_id: int, client_id: str):
    """Idempotent replay from DB: the already-accepted original row."""
    existing = (
        get_messages_query(db, conv_id)
        .filter(Message.sender_id == sender_id, Message.client_id == client_id)
        .first()
    )
    if existing is None:
        return None
    return message_to_dict(existing, receipt_map(db, conv_id), sender_id)


def create_message(
    db: Session,
    sender: SenderIdentity,
    conv_id: int,
    payload: MessageCreate,
    origin_socket=None,
    defer_fanout: bool = False,
) -> SendResult:
    """Create a message with every gate; shared by HTTP and WS.

    Raises MessageSendError for gate rejections (HTTP maps it back to the
    exact status/detail/Retry-After Phase 45 produced). On success the
    message is committed and fan-out is scheduled in the background.
    Idempotent replay (same client_id) returns the original message with
    ``replayed=True`` and schedules NO second fan-out.
    """
    me_id = sender.id
    client_id = (payload.client_id or "").strip() or None

    # --- membership + conversation flags (cached 30s, event-invalidated) ---
    entry = send_cache.get_membership(conv_id, me_id)
    existing_id = None
    if entry is None:
        # Cold path: membership+conversation+role AND the idempotency probe
        # in ONE query (LEFT JOIN the unique client_id row). Phase 45 paid
        # these as two sequential round trips.
        q = db.query(
            Conversation.is_group,
            Conversation.title,
            Conversation.only_admins_can_send,
            Conversation.slow_mode_seconds,
            ConversationMember.role,
        ).join(
            ConversationMember,
            ConversationMember.conversation_id == Conversation.id,
        )
        if client_id:
            q = q.add_columns(Message.id).outerjoin(
                Message,
                (Message.sender_id == me_id)
                & (Message.conversation_id == conv_id)
                & (Message.client_id == client_id),
            )
        row = q.filter(
            Conversation.id == conv_id, ConversationMember.user_id == me_id
        ).first()
        if row is None:
            raise MessageSendError(403, "Not a member", "not_a_member")
        entry = {
            "is_group": bool(row[0]),
            "conv_title": row[1],
            "only_admins": bool(row[2]),
            "slow_seconds": row[3] or 0,
            "role": row[4],
        }
        if client_id:
            existing_id = row[5]
        send_cache.put_membership(conv_id, me_id, entry)

    is_group = entry["is_group"]
    conv_title = entry["conv_title"]
    only_admins = entry["only_admins"]
    slow_seconds = entry["slow_seconds"]
    my_role = entry["role"]

    # --- idempotent replay: original row, no gates re-run, no fan-out ---
    # (Membership above still applies, exactly as Phase 45: a removed
    # member's retry is a 403, not a replay.)
    # Warm path deliberately does NOT probe the DB for client_id: every
    # send this process accepted is in the replay cache (10 min), and a
    # restart clears membership+replay caches together, so the cold
    # merged probe above covers post-restart retries. A retry arriving
    # after the replay TTL falls through to the gates and then the
    # unique index: INSERT raises IntegrityError and the original is
    # returned (handled below) — never a duplicate, never a second
    # fan-out. Only a >10-min-late retry after a block/demote/slow-mode
    # change can see that gate's error instead of the original; the
    # message itself is already delivered either way.
    if client_id:
        cached = send_cache.get_replay(me_id, conv_id, client_id)
        if cached is not None:
            return SendResult(message=cached, replayed=True)
        if existing_id is not None:
            replay = _existing_message_dict(db, conv_id, me_id, client_id)
            if replay is not None:
                send_cache.put_replay(me_id, conv_id, client_id, replay)
                return SendResult(message=replay, replayed=True)
    if only_admins and my_role not in ("owner", "admin"):
        raise MessageSendError(
            403, "Only admins can send messages in this group", "only_admins"
        )
    if not is_group:
        blocked = send_cache.get_blocked(conv_id, me_id)
        if blocked is None:
            # Other member + either-direction block in one outer join.
            other = (
                db.query(ConversationMember.user_id, BlockedUser.id)
                .outerjoin(
                    BlockedUser,
                    or_(
                        (BlockedUser.blocker_id == me_id)
                        & (BlockedUser.blocked_id == ConversationMember.user_id),
                        (BlockedUser.blocker_id == ConversationMember.user_id)
                        & (BlockedUser.blocked_id == me_id),
                    ),
                )
                .filter(
                    ConversationMember.conversation_id == conv_id,
                    ConversationMember.user_id != me_id,
                )
                .first()
            )
            blocked = bool(other and other[1] is not None)
            send_cache.put_blocked(conv_id, me_id, blocked)
        if blocked:
            raise MessageSendError(403, "You cannot message this user", "blocked")
    # Slow mode (Telegram-style): members wait X seconds between sends.
    # Owners/admins are exempt, like Telegram.
    if is_group and slow_seconds > 0 and my_role not in ("owner", "admin"):
        last_epoch = send_cache.get_last_send(conv_id, me_id)
        if last_epoch is None:
            last_created = (
                db.query(Message.created_at)
                .filter(
                    Message.conversation_id == conv_id,
                    Message.sender_id == me_id,
                )
                .order_by(desc(Message.id))
                .limit(1)
                .scalar()
            )
            if last_created is not None:
                created = last_created
                if created.tzinfo is None:
                    created = created.replace(tzinfo=timezone.utc)
                last_epoch = created.timestamp()
                send_cache.put_last_send(conv_id, me_id, last_epoch)
        if last_epoch is not None:
            elapsed = datetime.now(timezone.utc).timestamp() - last_epoch
            if elapsed < slow_seconds:
                retry = int(slow_seconds - elapsed) + 1
                raise MessageSendError(
                    429,
                    f"Slow mode: wait {retry}s before sending again",
                    "slow_mode",
                    retryable=True,
                    retry_after=retry,
                )
    if not payload.content and not payload.attachment_ids:
        raise MessageSendError(
            400, "Message content or attachment required", "empty_message"
        )
    # Reply preview captured once, column-only.
    reply_content = None
    reply_sender = None
    reply_type = None
    if payload.reply_to_id:
        replied = (
            db.query(
                Message.content,
                Message.message_type,
                Message.is_deleted,
                Message.view_once,
                Message.is_encrypted,
                Message.sender_id,
                User.display_name,
                User.username,
            )
            .outerjoin(User, User.id == Message.sender_id)
            .filter(Message.id == payload.reply_to_id)
            .filter(Message.conversation_id == conv_id)
            .first()
        )
        if not replied:
            raise MessageSendError(404, "Replied message not found", "reply_not_found")
        reply_type = replied[1]
        reply_sender = replied[6] or replied[7]
        if not replied[2]:
            if replied[3] and me_id != replied[5]:
                reply_content = "👁 View-once message"
            else:
                # Never leak ciphertext into quoted previews.
                reply_content = "🔒 Encrypted message" if replied[4] else replied[0]
        else:
            reply_content = "Message deleted"

    content = payload.content or ""
    if len(content) > 5000:
        raise MessageSendError(400, "Message too long", "message_too_long")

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

    # View-once v1: plain 1-1 text only. Groups stay out because a single
    # global burn flag cannot express per-recipient viewing.
    view_once = bool(payload.view_once)
    if view_once:
        if msg_type != "text" or payload.attachment_ids or payload.voice_file_id:
            raise MessageSendError(
                400, "View-once supports plain text only (v1)", "view_once_text_only"
            )
        if is_group:
            raise MessageSendError(
                400, "View-once is 1-1 only in v1", "view_once_dm_only"
            )

    # E2EE removed: clients send plaintext. Flags still stored verbatim so
    # legacy sealed rows keep their shape (previews mask them, see above).
    is_encrypted = bool(payload.is_encrypted)
    nonce = payload.nonce

    # Message passport v1: plain text only (no view-once/ciphertext chains).
    want_passport = bool(getattr(payload, "passport", False) or False)
    if want_passport and (view_once or is_encrypted or msg_type != "text"):
        raise MessageSendError(
            400, "Passports support plain text only", "passport_text_only"
        )

    # Attachments: one IN query for attachment_ids + voice_file_id,
    # ownership enforced by the uploader filter (others' ids are dropped,
    # exactly as Phase 45).
    wanted_att_ids = list(payload.attachment_ids or [])
    if (
        msg_type == "voice"
        and payload.voice_file_id
        and payload.voice_file_id not in wanted_att_ids
    ):
        wanted_att_ids.append(payload.voice_file_id)
    linked_atts = []
    if wanted_att_ids:
        found = (
            db.query(Attachment)
            .filter(
                Attachment.id.in_(wanted_att_ids),
                Attachment.uploader_id == me_id,
            )
            .all()
        )
        by_id = {a.id: a for a in found}
        # Preserve the client's attachment order in the echo.
        linked_atts = [by_id[i] for i in wanted_att_ids if i in by_id]
    att_dicts = [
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
    ]
    voice_cloudinary_url = next(
        (
            a["cloudinary_url"]
            for a in att_dicts
            if a["mime_type"] and a["mime_type"].startswith("audio/")
        ),
        None,
    )

    now = datetime.now(timezone.utc)
    msg = Message(
        conversation_id=conv_id,
        sender_id=me_id,
        content=content,
        message_type=msg_type,
        reply_to_id=payload.reply_to_id,
        voice_duration=voice_duration,
        is_encrypted=is_encrypted,
        nonce=nonce,
        view_once=view_once,
        client_id=client_id,
        # Explicit timestamps: no post-commit refresh to learn them.
        created_at=now,
        updated_at=now,
    )
    db.add(msg)
    try:
        db.flush()
        msg_id = msg.id
        if want_passport:
            from app.models.message import PassportHop as _Hop

            msg.is_passport = True
            msg.passport_root_id = msg_id
            db.add(_Hop(root_message_id=msg_id, message_id=msg_id, user_id=me_id))
        for att in linked_atts:
            att.message_id = msg_id
        # Conversation bump in the same transaction. Bulk UPDATE (not ORM
        # attribute set): works whether or not the conversation row was
        # loaded, increments pet_xp atomically, and does not fire the
        # Conversation ORM event that would invalidate the send cache.
        bump = {Conversation.updated_at: now}
        if is_group:
            # Group Pet grows as the group chats (+1 XP per message).
            bump[Conversation.pet_xp] = func.coalesce(Conversation.pet_xp, 0) + 1
        db.query(Conversation).filter(Conversation.id == conv_id).update(
            bump, synchronize_session=False
        )
        # Single commit: message + attachments + conversation + passport.
        db.commit()
    except IntegrityError:
        # Concurrent duplicate (same client_id raced us): the unique index
        # kept exactly one row — return it, never a second copy/fan-out.
        db.rollback()
        if client_id:
            replay = _existing_message_dict(db, conv_id, me_id, client_id)
            if replay is not None:
                send_cache.put_replay(me_id, conv_id, client_id, replay)
                return SendResult(message=replay, replayed=True)
        raise

    # A brand-new id is above every read cursor by construction, so its
    # sender-side status is always "sent" and reactions are always empty.
    msg_dict = {
        "id": msg_id,
        "conversation_id": conv_id,
        "sender_id": me_id,
        "sender_username": sender.username,
        "sender_display_name": sender.display_name,
        "sender_avatar": sender.avatar_url,
        "content": content,
        "message_type": msg_type,
        "is_encrypted": is_encrypted,
        "nonce": nonce,
        "view_once": view_once,
        "viewed_once": False,
        "voice_duration": voice_duration,
        "reply_to_id": payload.reply_to_id,
        "reply_to_content": reply_content,
        "reply_to_sender": reply_sender,
        "reply_to_type": reply_type,
        "is_deleted": False,
        "is_edited": False,
        "is_pinned": False,
        "pinned_at": None,
        "is_passport": want_passport,
        "passport_root_id": msg_id if want_passport else None,
        "created_at": now.isoformat(),
        "updated_at": now.isoformat(),
        "attachments": att_dicts,
        "reactions": [],
        "status": "sent",
        "voice_cloudinary_url": voice_cloudinary_url,
        "client_id": client_id,
    }

    if client_id:
        send_cache.put_replay(me_id, conv_id, client_id, msg_dict)
    send_cache.put_last_send(conv_id, me_id, now.timestamp())

    fanout_kwargs = dict(
        conv_id=conv_id,
        msg_dict=msg_dict,
        sender_id=me_id,
        view_once=view_once,
        is_group=is_group,
        conv_title=conv_title,
        origin_socket=origin_socket,
    )
    if not defer_fanout:
        _schedule_fanout(**fanout_kwargs)
    # Group @AI mention: answered in the background (never delays the send).
    try:
        maybe_answer_group_mention(
            conv_id,
            content,
            sender.display_name or sender.username or "Someone",
            is_group,
        )
    except Exception as e:
        print(f"[ai-mention] trigger failed: {e}")
    return SendResult(
        message=msg_dict,
        replayed=False,
        fanout=fanout_kwargs if defer_fanout else None,
    )



def _schedule_fanout(
    *,
    conv_id: int,
    msg_dict: dict,
    sender_id: int,
    view_once: bool,
    is_group: bool,
    conv_title,
    origin_socket=None,
) -> None:
    """WS fan-out + push AFTER the ack/response: slow/offline recipients
    must not delay the sender. Plain-data locals only."""

    async def _fanout():
        from app.database.connection import SessionLocal

        pdb = SessionLocal()
        try:
            mids = member_ids(pdb, conv_id)
        finally:
            pdb.close()
        try:
            if view_once:
                # Never push view-once plaintext: the sender's devices get
                # the full echo, everyone else an empty shell. Content is
                # served only by the explicit view-once call, which burns it.
                masked = {**msg_dict, "content": "", "nonce": None}
                await manager.send_to_user(
                    sender_id,
                    {"type": "message.new", "payload": msg_dict},
                    exclude_socket=origin_socket,
                )
                await manager.broadcast_to_conversation(
                    conv_id,
                    {"type": "message.new", "payload": masked},
                    member_ids=[m for m in mids if m != sender_id],
                )
            else:
                await manager.broadcast_to_conversation(
                    conv_id,
                    {"type": "message.new", "payload": msg_dict},
                    member_ids=mids,
                    exclude_socket=origin_socket,
                )
        except Exception as e:
            print(f"[messages] message.new fan-out failed: {e}")
        # Push members with no live socket (background; gates inside).
        try:
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_new_message

            pdb = SessionLocal()
            try:
                await notify_new_message(
                    pdb,
                    conv_id,
                    msg_dict,
                    sender_id,
                    conv_is_group=is_group,
                    conv_title=conv_title,
                    member_ids=mids,
                )
            finally:
                pdb.close()
        except Exception as e:
            print(f"[messages] push fan-out failed: {e}")

    manager.spawn(_fanout())
