"""Phase 27: server message reminders.

POST/GET/DELETE /api/reminders (own rows only). Due rows are fired by
check_due_reminders(), called from the existing 30s loop in main.py
alongside check_scheduled_messages: mark fired + commit FIRST (a restart
can never double-fire), then a WS ``reminder.fired`` event to the user
and, when they have no live socket, an offline push to themselves.

Push gating choice: the push goes through notify_user_tokens with
category="message", i.e. the Phase 26 gate — DND, the message master
switch and quiet hours silence it, and notification_previews=False
replaces title/body with generic text (sender/snippet never reach the
lock screen). The user explicitly set the reminder, but their standing
"do not disturb me" settings still win for the lock-screen buzz; the
WS event (app open) and the fired row are unaffected.
"""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.scheduled import _is_member, _parse_future_time
from app.auth.dependencies import get_current_user
from app.database.connection import get_db
from app.models.reminder import MessageReminder
from app.models.user import User
from app.schemas.common import success_response
from app.websocket.manager import manager

router = APIRouter(prefix="/api", tags=["reminders"])

MAX_PENDING_REMINDERS = 50


def _to_dict(r: MessageReminder) -> dict:
    return {
        "id": r.id,
        "conversation_id": r.conversation_id,
        "message_id": r.message_id,
        "conv_title": r.conv_title,
        "sender_name": r.sender_name,
        "snippet": r.snippet,
        "fire_at": r.fire_at.isoformat() if r.fire_at else None,
        "fired": bool(r.fired),
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


@router.post("/reminders")
def create_reminder(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    fire_at = _parse_future_time(payload.get("fire_at"))
    if not fire_at:
        raise HTTPException(status_code=400, detail="Reminder time must be in the future")
    conv_id = payload.get("conversation_id")
    if conv_id is not None:
        try:
            conv_id = int(conv_id)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Invalid conversation")
        if not _is_member(db, conv_id, current_user.id):
            raise HTTPException(status_code=403, detail="Not a member")
    pending = (
        db.query(MessageReminder)
        .filter_by(user_id=current_user.id, fired=False)
        .count()
    )
    if pending >= MAX_PENDING_REMINDERS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many pending reminders (max {MAX_PENDING_REMINDERS})",
        )
    message_id = payload.get("message_id")
    try:
        message_id = int(message_id) if message_id is not None else None
    except (TypeError, ValueError):
        message_id = None
    r = MessageReminder(
        user_id=current_user.id,
        conversation_id=conv_id,
        message_id=message_id,
        conv_title=str(payload.get("conv_title") or "Chat")[:200],
        sender_name=str(payload.get("sender_name") or "Someone")[:200],
        snippet=str(payload.get("snippet") or "")[:500],
        fire_at=fire_at,
    )
    db.add(r)
    db.commit()
    db.refresh(r)
    return success_response(_to_dict(r), "Reminder set")


@router.get("/reminders")
def list_reminders(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    items = (
        db.query(MessageReminder)
        .filter_by(user_id=current_user.id, fired=False)
        .order_by(MessageReminder.fire_at)
        .all()
    )
    return success_response([_to_dict(r) for r in items])


@router.delete("/reminders/{reminder_id}")
def cancel_reminder(
    reminder_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    r = (
        db.query(MessageReminder)
        .filter_by(id=reminder_id, user_id=current_user.id)
        .first()
    )
    if not r:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(r)
    db.commit()
    return success_response(None, "Reminder cancelled")


async def check_due_reminders():
    """Fire due reminders once. Called every 30s from main.py's loop."""
    from app.database.connection import SessionLocal

    db = SessionLocal()
    try:
        now = datetime.now(timezone.utc)
        # Phase 42: id column only + bounded per tick (see scheduled).
        due_ids = [
            r[0]
            for r in db.query(MessageReminder.id)
            .filter(
                MessageReminder.fired == False,  # noqa: E712
                MessageReminder.fire_at <= now,
            )
            .order_by(MessageReminder.fire_at)
            .limit(100)
            .all()
        ]
        for rid in due_ids:
            try:
                r = (
                    db.query(MessageReminder)
                    .filter_by(id=rid, fired=False)
                    .first()
                )
                if r is None:
                    continue
                payload = _to_dict(r)
                user_id = r.user_id
                # Commit fired BEFORE notifying: restart/overlap can
                # never fire the same reminder twice.
                r.fired = True
                db.commit()
                try:
                    await manager.send_to_user(
                        user_id, {"type": "reminder.fired", "payload": payload}
                    )
                except Exception as e:
                    print(f"[reminders] WS fire failed: {e}")
                try:
                    if not manager.is_online(user_id):
                        from app.utils.fcm import notify_user_tokens

                        body = (
                            f"{payload.get('sender_name') or 'Someone'} in "
                            f"{payload.get('conv_title') or 'Chat'}: "
                            f"{payload.get('snippet') or ''}"
                        )[:200]
                        await notify_user_tokens(
                            db,
                            user_id,
                            "⏰ Reminder",
                            body,
                            data={
                                "type": "reminder",
                                "conversation_id": payload.get("conversation_id"),
                                "reminder_id": payload.get("id"),
                            },
                            category="message",
                        )
                except Exception as e:
                    print(f"[reminders] push fire failed: {e}")
            except Exception:
                db.rollback()
    except Exception as e:
        print(f"[reminders] checker skipped: {e}")
        try:
            db.rollback()
        except Exception:
            pass
    finally:
        db.close()
