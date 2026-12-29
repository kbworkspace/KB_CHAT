from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import desc
from typing import Optional
from app.database.connection import get_db
from app.database.search import text_search_condition
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import ConversationMember
from app.models.message import Message, MessageReaction
from app.schemas.message import MessageCreate, MessageUpdate, ReactionCreate
from app.schemas.common import success_response
from app.websocket.manager import manager
from app.utils.receipts import (
    receipt_map,
    receipt_maps,
    broadcast_status_upgrades,
)
# Phase 46: message creation (all gates, idempotency, fan-out) lives in the
# shared service so the HTTP route below and the WebSocket message.send
# frame run identical logic. The underscore names are re-exported because
# other api modules import them from here.
from app.services.message_create import (
    MessageSendError,
    SenderIdentity,
    create_message as _create_message_core,
    get_messages_query as _get_messages_query,
    member_ids as _member_ids,
    message_to_dict as _message_to_dict,
)

router = APIRouter(prefix="/api", tags=["messages"])


def _is_member(db: Session, conv_id: int, user_id: int) -> bool:
    return (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
        is not None
    )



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
    """HTTP send path. Phase 46: thin wrapper over the shared service
    (app.services.message_create) that the WebSocket message.send frame
    also uses — identical gates, idempotent client_id replay, fan-out.
    Status codes, details and the slow-mode Retry-After header are
    unchanged from Phase 45."""
    try:
        result = _create_message_core(
            db, SenderIdentity.from_user(current_user), conv_id, payload
        )
    except MessageSendError as e:
        headers = {"Retry-After": str(e.retry_after)} if e.retry_after else None
        raise HTTPException(
            status_code=e.status_code, detail=e.detail, headers=headers
        )
    return success_response(result.message, "Message sent")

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
