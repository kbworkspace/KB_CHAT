from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import ConversationMember
from app.models.message import Message
from app.models.scheduled import ScheduledMessage
from app.schemas.common import success_response
from app.websocket.manager import manager

router = APIRouter(prefix="/api", tags=["scheduled"])


def _is_member(db, cid, uid):
    return (
        db.query(ConversationMember).filter_by(conversation_id=cid, user_id=uid).first()
        is not None
    )


def _parse_future_time(raw):
    """Parse an ISO datetime, assuming UTC when naive. Returns None unless
    the value exists and lies in the future (naive-vs-aware comparison
    would otherwise raise TypeError and 500)."""
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if dt <= datetime.now(timezone.utc):
        return None
    return dt


def _member_ids(db, cid):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=cid).all()
    ]


@router.post("/conversations/{conv_id}/scheduled")
async def create_scheduled(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    content = payload.get("content", "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="Content required")
    scheduled_at = _parse_future_time(payload.get("scheduled_at"))
    if not scheduled_at:
        raise HTTPException(
            status_code=400, detail="Schedule time must be in the future"
        )
    sm = ScheduledMessage(
        conversation_id=conv_id,
        sender_id=current_user.id,
        content=content,
        scheduled_at=scheduled_at,
    )
    db.add(sm)
    db.commit()
    db.refresh(sm)
    return success_response(
        {
            "id": sm.id,
            "conversation_id": sm.conversation_id,
            "content": sm.content,
            "scheduled_at": sm.scheduled_at.isoformat() if sm.scheduled_at else None,
            "sent": sm.sent,
            "created_at": sm.created_at.isoformat() if sm.created_at else None,
        },
        "Message scheduled",
    )


@router.get("/conversations/{conv_id}/scheduled")
def list_scheduled(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    items = (
        db.query(ScheduledMessage)
        .filter_by(conversation_id=conv_id, sender_id=current_user.id, sent=False)
        .order_by(ScheduledMessage.scheduled_at)
        .all()
    )
    return success_response(
        [
            {
                "id": sm.id,
                "conversation_id": sm.conversation_id,
                "content": sm.content,
                "scheduled_at": sm.scheduled_at.isoformat()
                if sm.scheduled_at
                else None,
                "sent": sm.sent,
            }
            for sm in items
        ]
    )


@router.patch("/scheduled/{sm_id}")
def update_scheduled(
    sm_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    sm = (
        db.query(ScheduledMessage)
        .filter_by(id=sm_id, sender_id=current_user.id)
        .first()
    )
    if not sm:
        raise HTTPException(status_code=404, detail="Not found")
    if sm.sent:
        raise HTTPException(status_code=400, detail="Already sent")
    if payload.get("content"):
        sm.content = payload["content"]
    if payload.get("scheduled_at"):
        new_time = _parse_future_time(payload.get("scheduled_at"))
        if not new_time:
            raise HTTPException(
                status_code=400, detail="Schedule time must be in the future"
            )
        sm.scheduled_at = new_time
    db.commit()
    return success_response(
        {
            "id": sm.id,
            "content": sm.content,
            "scheduled_at": sm.scheduled_at.isoformat() if sm.scheduled_at else None,
        },
        "Updated",
    )


@router.delete("/scheduled/{sm_id}")
def cancel_scheduled(
    sm_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    sm = (
        db.query(ScheduledMessage)
        .filter_by(id=sm_id, sender_id=current_user.id)
        .first()
    )
    if not sm:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(sm)
    db.commit()
    return success_response(None, "Cancelled")


# Background checker - called periodically to send due messages
async def check_scheduled_messages():
    """Phase 27: a due scheduled message now behaves like a real send.

    Per item, in order: re-check membership and the 1:1 block rule at
    send time (either failing skips the send and marks it sent, so it
    never retry-loops); create the message stamped at send time — the
    disappearing sweeper keys off created_at + the conversation timer
    (there is no per-message expires_at column; messages.py sets none
    either), so the timer applies from delivery, not from scheduling;
    bump conversation updated_at (and group pet XP) like create_message;
    commit sent=True BEFORE broadcast/push so a restart cannot
    double-send; then WS broadcast + offline push via
    fcm.notify_new_message (Phase 26 category/quiet-hours/preview
    privacy gates live inside it).
    """
    from app.database.connection import SessionLocal
    from app.models.conversation import Conversation

    db = SessionLocal()
    try:
        now = datetime.now(timezone.utc)
        # Phase 42: id column only + bounded per tick (was full rows,
        # unbounded). Overflow simply fires on the next 30s tick, in
        # due order.
        due_ids = [
            r[0]
            for r in db.query(ScheduledMessage.id)
            .filter(
                ScheduledMessage.sent == False,  # noqa: E712
                ScheduledMessage.scheduled_at <= now,
            )
            .order_by(ScheduledMessage.scheduled_at)
            .limit(100)
            .all()
        ]
        for sm_id in due_ids:
            try:
                sm = (
                    db.query(ScheduledMessage)
                    .filter_by(id=sm_id, sent=False)
                    .first()
                )
                if sm is None:
                    continue
                conv = db.query(Conversation).filter_by(id=sm.conversation_id).first()
                skip = conv is None or not _is_member(db, sm.conversation_id, sm.sender_id)
                if not skip and conv is not None and not conv.is_group:
                    from app.api.extended import _blocked_pair

                    other = (
                        db.query(ConversationMember.user_id)
                        .filter(
                            ConversationMember.conversation_id == sm.conversation_id,
                            ConversationMember.user_id != sm.sender_id,
                        )
                        .first()
                    )
                    if other and _blocked_pair(db, sm.sender_id, other[0]):
                        skip = True
                if skip:
                    # No longer allowed to send here: mark sent so the
                    # checker never retries it every 30s forever.
                    sm.sent = True
                    db.commit()
                    continue
                sent_at = datetime.now(timezone.utc)
                msg = Message(
                    conversation_id=sm.conversation_id,
                    sender_id=sm.sender_id,
                    content=sm.content,
                    message_type=sm.message_type,
                    created_at=sent_at,
                    updated_at=sent_at,
                )
                db.add(msg)
                db.flush()
                sm.sent = True
                if conv is not None:
                    conv.updated_at = sent_at
                    if conv.is_group:
                        try:
                            conv.pet_xp = (conv.pet_xp or 0) + 1
                        except Exception:
                            pass
                member_ids = _member_ids(db, sm.conversation_id)
                sender = db.query(User).filter_by(id=sm.sender_id).first()
                msg_dict = {
                    "id": msg.id,
                    "conversation_id": msg.conversation_id,
                    "sender_id": msg.sender_id,
                    "sender_username": sender.username if sender else None,
                    "sender_display_name": sender.display_name if sender else None,
                    "sender_avatar": sender.avatar_url if sender else None,
                    "content": msg.content,
                    "message_type": msg.message_type,
                    "is_deleted": False,
                    "is_edited": False,
                    "created_at": msg.created_at.isoformat() if msg.created_at else None,
                    "attachments": [],
                    "reactions": [],
                    "status": "sent",
                }
                conv_id = sm.conversation_id
                sender_id = sm.sender_id
                # Commit BEFORE broadcast/push: a crash after this point
                # loses at most the live ping, never double-sends.
                db.commit()
                try:
                    await manager.broadcast_to_conversation(
                        conv_id,
                        {"type": "message.new", "payload": msg_dict},
                        member_ids=member_ids,
                    )
                except Exception as e:
                    print(f"[scheduled] broadcast failed: {e}")
                try:
                    from app.utils.fcm import notify_new_message

                    await notify_new_message(db, conv_id, msg_dict, sender_id)
                except Exception as e:
                    print(f"[scheduled] push failed: {e}")
            except Exception:
                db.rollback()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    finally:
        db.close()
