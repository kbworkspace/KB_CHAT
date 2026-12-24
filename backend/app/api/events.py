from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.event import GroupEvent, EventResponse
from app.schemas.common import success_response
from app.websocket.manager import manager

router = APIRouter(prefix="/api", tags=["events"])


def _is_member(db, cid, uid):
    return (
        db.query(ConversationMember).filter_by(conversation_id=cid, user_id=uid).first()
        is not None
    )


def _cleared_events_before(db: Session, conv_id: int, user_id) -> int:
    """Phase 33: viewer's per-user clear-chat watermark for events."""
    if not user_id:
        return 0
    m = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
    )
    return (getattr(m, "cleared_events_before_id", None) or 0) if m else 0


def _event_to_dict(db, ev):
    responses = db.query(EventResponse).filter_by(event_id=ev.id).all()
    going = [r.user_id for r in responses if r.response == "going"]
    maybe = [r.user_id for r in responses if r.response == "maybe"]
    cant_go = [r.user_id for r in responses if r.response == "cant_go"]
    creator = db.query(User).filter_by(id=ev.creator_id).first()
    return {
        "id": ev.id,
        "conversation_id": ev.conversation_id,
        "creator_id": ev.creator_id,
        "creator_name": creator.display_name if creator else "Unknown",
        "title": ev.title,
        "description": ev.description,
        "event_date": ev.event_date.isoformat() if ev.event_date else None,
        "location": ev.location,
        "created_at": ev.created_at.isoformat() if ev.created_at else None,
        "going_count": len(going),
        "maybe_count": len(maybe),
        "cant_go_count": len(cant_go),
        "going": going,
        "maybe": maybe,
        "cant_go": cant_go,
        "total_responses": len(responses),
    }


@router.post("/conversations/{conv_id}/events")
def create_event(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    title = payload.get("title", "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Title required")
    raw_date = (
        payload.get("event_date")
        or payload.get("starts_at")
        or payload.get("date")
        or payload.get("datetime")
    )
    event_date = None
    if raw_date:
        try:
            event_date = datetime.fromisoformat(str(raw_date).replace("Z", "+00:00"))
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid event date")
    if not event_date:
        event_date = datetime.now(timezone.utc)
    ev = GroupEvent(
        conversation_id=conv_id,
        creator_id=current_user.id,
        title=title,
        description=payload.get("description"),
        event_date=event_date,
        location=payload.get("location"),
    )
    db.add(ev)
    db.commit()
    db.refresh(ev)
    from app.models.conversation import ConversationMember

    member_ids = [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]
    manager.spawn(
        manager.broadcast_to_conversation(
            conv_id,
            {"type": "event.created", "payload": _event_to_dict(db, ev)},
            member_ids=member_ids,
        )
    )
    return success_response(_event_to_dict(db, ev), "Event created")


@router.get("/conversations/{conv_id}/events")
def list_events(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    # Phase 33: events at/below the viewer's clear watermark stay cleared.
    cleared = _cleared_events_before(db, conv_id, current_user.id)
    events = (
        db.query(GroupEvent)
        .filter_by(conversation_id=conv_id)
        .filter(GroupEvent.id > cleared)
        .order_by(desc(GroupEvent.event_date))
        .limit(50)
        .all()
    )
    return success_response([_event_to_dict(db, e) for e in events])


@router.post("/events/{event_id}/respond")
def respond_event(
    event_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ev = db.query(GroupEvent).filter_by(id=event_id).first()
    if not ev:
        raise HTTPException(status_code=404, detail="Event not found")
    if not _is_member(db, ev.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if ev.id <= _cleared_events_before(db, ev.conversation_id, current_user.id):
        # Cleared for this user: stale UI must not resurrect it by responding.
        raise HTTPException(status_code=404, detail="Event not found")
    response = payload.get("response", "going")
    if response not in ("going", "maybe", "cant_go"):
        raise HTTPException(status_code=400, detail="Invalid response")
    existing = (
        db.query(EventResponse)
        .filter_by(event_id=event_id, user_id=current_user.id)
        .first()
    )
    if existing:
        existing.response = response
    else:
        db.add(
            EventResponse(event_id=event_id, user_id=current_user.id, response=response)
        )
    db.commit()
    from app.models.conversation import ConversationMember

    member_ids = [
        m.user_id
        for m in db.query(ConversationMember)
        .filter_by(conversation_id=ev.conversation_id)
        .all()
    ]
    manager.spawn(
        manager.broadcast_to_conversation(
            ev.conversation_id,
            {"type": "event.updated", "payload": _event_to_dict(db, ev)},
            member_ids=member_ids,
        )
    )
    return success_response(_event_to_dict(db, ev), "Response recorded")


@router.delete("/events/{event_id}")
def delete_event(
    event_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ev = db.query(GroupEvent).filter_by(id=event_id).first()
    if not ev:
        raise HTTPException(status_code=404, detail="Event not found")
    if ev.creator_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only creator can delete")
    conv_id = ev.conversation_id
    db.delete(ev)
    db.commit()
    from app.models.conversation import ConversationMember

    member_ids = [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]
    manager.spawn(
        manager.broadcast_to_conversation(
            conv_id,
            {
                "type": "event.deleted",
                "payload": {"id": event_id, "conversation_id": conv_id},
            },
            member_ids=member_ids,
        )
    )
    return success_response(None, "Event deleted")
