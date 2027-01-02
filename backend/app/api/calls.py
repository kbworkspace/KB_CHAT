from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.call import CallHistory
from app.models.conversation import ConversationMember
from app.schemas.common import success_response

router = APIRouter(prefix="/api/calls", tags=["calls"])


@router.get("/history")
def call_history(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    calls = (
        db.query(CallHistory)
        .filter(
            (CallHistory.caller_id == current_user.id)
            | (CallHistory.callee_id == current_user.id)
        )
        .order_by(desc(CallHistory.started_at))
        .limit(50)
        .all()
    )
    # Batch user lookups: the per-row queries here used to issue up to 100
    # sequential round-trips for a full 50-row page.
    user_ids = set()
    for c in calls:
        if c.caller_id:
            user_ids.add(c.caller_id)
        if c.callee_id:
            user_ids.add(c.callee_id)
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    result = []
    for c in calls:
        caller = users.get(c.caller_id) if c.caller_id else None
        callee = users.get(c.callee_id) if c.callee_id else None
        result.append(
            {
                "id": c.id,
                "caller_id": c.caller_id,
                "caller_username": caller.username if caller else None,
                "callee_id": c.callee_id,
                "callee_username": callee.username if callee else None,
                "caller_display": caller.display_name if caller else "Unknown",
                "callee_display": callee.display_name if callee else "Unknown",
                "call_type": c.call_type,
                "status": c.status,
                "started_at": c.started_at.isoformat() if c.started_at else None,
                "ended_at": c.ended_at.isoformat() if c.ended_at else None,
                "duration_seconds": c.duration_seconds,
                "conversation_id": c.conversation_id,
            }
        )
    return success_response(result)


@router.post("/start")
async def start_call(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    callee_id = payload.get("callee_id")
    callee_username = payload.get("callee_username")
    conversation_id = payload.get("conversation_id")
    call_type = payload.get("call_type", "voice")
    if callee_username and not callee_id:
        u = db.query(User).filter_by(username=callee_username.lower()).first()
        if u:
            callee_id = u.id
    if not callee_id:
        raise HTTPException(status_code=400, detail="callee required")
    if callee_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot call yourself")
    from app.models.user import User as UserModel

    if not db.query(UserModel).filter_by(id=callee_id).first():
        raise HTTPException(status_code=404, detail="User not found")
    # verify conversation if provided
    if conversation_id:
        if (
            not db.query(ConversationMember)
            .filter_by(conversation_id=conversation_id, user_id=current_user.id)
            .first()
        ):
            raise HTTPException(status_code=403, detail="Not in conversation")
        if (
            not db.query(ConversationMember)
            .filter_by(conversation_id=conversation_id, user_id=callee_id)
            .first()
        ):
            raise HTTPException(
                status_code=403, detail="Callee is not in this conversation"
            )
    # Silence unknown callers: the callee never rings, gets no push, and the
    # caller just sees a decline. A history row is kept so the callee can
    # see who tried. "Known" = shares at least one conversation.
    from app.models.settings import UserSettings as _US

    _sil = db.query(_US).filter_by(user_id=callee_id).first()
    if _sil and _sil.silence_unknown_callers:
        _mine = {
            c[0]
            for c in db.query(ConversationMember.conversation_id)
            .filter_by(user_id=callee_id)
            .all()
        }
        _known = bool(_mine) and (
            db.query(ConversationMember)
            .filter(
                ConversationMember.user_id == current_user.id,
                ConversationMember.conversation_id.in_(_mine),
            )
            .first()
            is not None
        )
        if not _known:
            _now = datetime.now(timezone.utc)
            _call = CallHistory(
                caller_id=current_user.id,
                callee_id=callee_id,
                conversation_id=None,
                call_type=call_type if call_type in ("voice", "video") else "voice",
                status="rejected",
                started_at=_now,
                ended_at=_now,
                duration_seconds=0,
            )
            db.add(_call)
            db.commit()
            db.refresh(_call)
            return success_response(
                {"id": _call.id, "status": "rejected", "silenced": True},
                "Silenced unknown caller",
            )
    call = CallHistory(
        caller_id=current_user.id,
        callee_id=callee_id,
        conversation_id=conversation_id,
        call_type=call_type if call_type in ("voice", "video") else "voice",
        status="ongoing",
        started_at=datetime.now(timezone.utc),
    )
    db.add(call)
    db.commit()
    db.refresh(call)
    # broadcast via websocket to callee
    from app.websocket.manager import manager

    await manager.send_to_user(
        callee_id,
        {
            "type": "call.incoming",
            "payload": {
                "id": call.id,
                "caller_id": current_user.id,
                "caller_username": current_user.username,
                "caller_display": current_user.display_name,
                "call_type": call.call_type,
                "conversation_id": conversation_id,
            },
        },
    )
    # Phase 51: always send the high-priority call push, not only when
    # the callee has no live socket. A backgrounded phone can hold a
    # socket yet never ring; the push is what wakes it like a real call.
    # Foreground web suppresses its own duplicate (document.hidden gate)
    # and the category/DND gate inside notify_user_tokens still applies.
    try:
        from app.utils.fcm import notify_user_tokens

        kind = "video" if call.call_type == "video" else "voice"
        await notify_user_tokens(
            db,
            callee_id,
            f"Incoming {kind} call",
            current_user.display_name or current_user.username,
            data={
                "type": "call",
                "call_id": call.id,
                "call_type": call.call_type,
                "conversation_id": conversation_id or "",
                "caller_id": current_user.id,
            },
            high_priority=True,
            category="call",
        )
    except Exception as e:
        print(f"[calls] incoming-call push failed: {e}")
    return success_response(
        {"id": call.id, "status": "ongoing", "call_type": call.call_type},
        "Call started",
    )


@router.post("/{call_id}/end")
async def end_call(
    call_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    call = db.query(CallHistory).filter_by(id=call_id).first()
    if not call:
        raise HTTPException(status_code=404, detail="Call not found")
    if call.caller_id != current_user.id and call.callee_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not participant")
    status = (payload or {}).get("status", "ended")
    if status not in ("ended", "rejected", "missed"):
        status = "ended"
    # Terminal statuses are final. Both clients run a 45s ring timer and
    # either side can hang up, so /end can arrive twice (callee rejects as
    # the caller's missed-timer fires, double-tap, retry). A repeat must
    # not flip the recorded outcome or post a second contradictory note.
    if call.status in ("ended", "rejected", "missed"):
        return success_response(
            {"id": call.id, "status": call.status, "duration": call.duration_seconds},
            "Call already ended",
        )
    # "Missed"/"rejected" are pre-answer outcomes only. If the callee already
    # accepted (e.g. answered at 44s, media connects after the caller's 45s
    # ring timer fires /end missed), the call happened: coerce to "ended" —
    # no flip to missed/declined and no contradictory system note below.
    if call.status == "accepted" and status in ("rejected", "missed"):
        status = "ended"
    call.status = status
    call.ended_at = datetime.now(timezone.utc)
    started_at = call.started_at
    if started_at is not None and started_at.tzinfo is None:
        # SQLite returns naive datetimes even for timezone-aware columns.
        started_at = started_at.replace(tzinfo=timezone.utc)
    if started_at:
        call.duration_seconds = int((call.ended_at - started_at).total_seconds())
    db.commit()
    # notify other party
    from app.websocket.manager import manager

    other = call.callee_id if current_user.id == call.caller_id else call.caller_id
    if other:
        await manager.send_to_user(
            other, {"type": "call.ended", "payload": {"id": call.id, "status": status}}
        )
    # Leave a visible note in the chat for declined/missed calls.
    if status in ("rejected", "missed") and call.conversation_id:
        try:
            from app.models.message import Message
            from app.models.conversation import ConversationMember as _CM

            kind = "video" if call.call_type == "video" else "voice"
            text = (
                f"📵 {kind.capitalize()} call declined"
                if status == "rejected"
                else f"📞 Missed {kind} call"
            )
            note = Message(
                conversation_id=call.conversation_id,
                sender_id=None,
                content=text,
                message_type="system",
            )
            db.add(note)
            db.commit()
            db.refresh(note)
            member_ids = [
                m.user_id
                for m in db.query(_CM)
                .filter_by(conversation_id=call.conversation_id)
                .all()
            ]
            await manager.broadcast_to_conversation(
                call.conversation_id,
                {
                    "type": "message.new",
                    "payload": {
                        "id": note.id,
                        "conversation_id": note.conversation_id,
                        "sender_id": None,
                        "sender_username": None,
                        "sender_display_name": None,
                        "sender_avatar": None,
                        "content": text,
                        "message_type": "system",
                        "reply_to_id": None,
                        "reply_to_content": None,
                        "is_deleted": False,
                        "is_edited": False,
                        "is_pinned": False,
                        "pinned_at": None,
                        "created_at": note.created_at.isoformat()
                        if note.created_at
                        else None,
                        "updated_at": None,
                        "attachments": [],
                        "reactions": [],
                        "status": "sent",
                    },
                },
                member_ids=member_ids,
            )
        except Exception as e:
            print(f"[calls] missed-call note failed: {e}")
    return success_response(
        {"id": call.id, "status": status, "duration": call.duration_seconds},
        "Call ended",
    )


@router.post("/{call_id}/accept")
async def accept_call(
    call_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    call = db.query(CallHistory).filter_by(id=call_id).first()
    if not call:
        raise HTTPException(status_code=404, detail="Call not found")
    if call.callee_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only callee can accept")
    if call.status != "ongoing":
        raise HTTPException(
            status_code=400, detail=f"Call cannot be accepted (status: {call.status})"
        )
    call.status = "accepted"
    db.commit()
    from app.websocket.manager import manager

    await manager.send_to_user(
        call.caller_id, {"type": "call.accepted", "payload": {"id": call.id}}
    )
    return success_response({"id": call.id}, "Accepted")


@router.post("/{call_id}/reject")
async def reject_call(
    call_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await end_call(call_id, {"status": "rejected"}, db, current_user)


# ── Phase 24: call links ─────────────────────────────────────────────
# Create/share a link (+QR on the client); a signed-in visitor previews
# it and rings the host only on tap. Expiry + revoke are host-controlled.

CALL_LINK_EXPIRY_HOURS = (24, 168, 720)  # 1 day, 7 days, 30 days; None = no expiry
CALL_LINK_MAX_ACTIVE = 10


def _aware(dt):
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _link_state(link, now=None) -> str:
    now = now or datetime.now(timezone.utc)
    if link.revoked_at is not None:
        return "revoked"
    expires = _aware(link.expires_at)
    if expires is not None and expires <= now:
        return "expired"
    return "active"


def _link_to_dict(link, host=None):
    data = {
        "id": link.id,
        "token": link.token,
        "call_type": link.call_type,
        "state": _link_state(link),
        "expires_at": _aware(link.expires_at).isoformat() if link.expires_at else None,
        "use_count": link.use_count or 0,
        "created_at": _aware(link.created_at).isoformat() if link.created_at else None,
    }
    if host is not None:
        data["host"] = {
            "display_name": host.display_name or host.username,
            "username": host.username,
            "avatar_url": host.avatar_url,
        }
    return data


@router.post("/links")
def create_call_link(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    import secrets
    from datetime import timedelta

    from app.models.call import CallLink

    call_type = payload.get("call_type", "voice")
    if call_type not in ("voice", "video"):
        raise HTTPException(status_code=400, detail="call_type must be voice or video")
    expires_in = payload.get("expires_in_hours", 168)
    if expires_in is not None and expires_in not in CALL_LINK_EXPIRY_HOURS:
        raise HTTPException(
            status_code=400,
            detail="expires_in_hours must be 24, 168, 720 or null",
        )
    now = datetime.now(timezone.utc)
    active = [
        link
        for link in db.query(CallLink).filter_by(host_id=current_user.id).all()
        if _link_state(link, now) == "active"
    ]
    if len(active) >= CALL_LINK_MAX_ACTIVE:
        raise HTTPException(
            status_code=400,
            detail=f"You already have {CALL_LINK_MAX_ACTIVE} active call links. Revoke one first.",
        )
    link = CallLink(
        token=secrets.token_urlsafe(18),
        host_id=current_user.id,
        call_type=call_type,
        expires_at=(now + timedelta(hours=expires_in)) if expires_in else None,
        use_count=0,
        created_at=now,
    )
    db.add(link)
    db.commit()
    db.refresh(link)
    return success_response(_link_to_dict(link), "Call link created")


@router.get("/links")
def list_call_links(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    from app.models.call import CallLink

    links = (
        db.query(CallLink)
        .filter_by(host_id=current_user.id)
        .order_by(desc(CallLink.created_at))
        .limit(50)
        .all()
    )
    return success_response([_link_to_dict(link) for link in links])


@router.delete("/links/{link_id}")
def revoke_call_link(
    link_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.call import CallLink

    link = db.query(CallLink).filter_by(id=link_id).first()
    if not link:
        raise HTTPException(status_code=404, detail="Call link not found")
    if link.host_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the link owner can revoke it")
    if link.revoked_at is None:
        link.revoked_at = datetime.now(timezone.utc)
        db.commit()
    return success_response(_link_to_dict(link), "Call link revoked")


@router.get("/links/{token}")
def preview_call_link(token: str, db: Session = Depends(get_db)):
    """Public preview: host + type only, no ids, and never rings anyone."""
    from app.models.call import CallLink

    link = db.query(CallLink).filter_by(token=token).first()
    if not link:
        raise HTTPException(status_code=404, detail="This call link does not exist")
    host = db.query(User).filter_by(id=link.host_id).first()
    if not host or not host.is_active:
        raise HTTPException(status_code=404, detail="This call link does not exist")
    data = _link_to_dict(link, host=host)
    # The token is already in the visitor's URL; don't echo ids back.
    data.pop("id", None)
    return success_response(data)


@router.post("/links/{token}/join")
async def join_call_link(
    token: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Ring the host from a call link. The link is the host's consent,
    so silence-unknown-callers does not apply; blocks still do."""
    from app.models.call import CallLink
    from app.models.user import BlockedUser

    link = db.query(CallLink).filter_by(token=token).first()
    if not link:
        raise HTTPException(status_code=404, detail="This call link does not exist")
    state = _link_state(link)
    if state != "active":
        raise HTTPException(
            status_code=410,
            detail="This call link has expired" if state == "expired" else "This call link was revoked",
        )
    if link.host_id == current_user.id:
        raise HTTPException(status_code=400, detail="This is your own call link")
    host = db.query(User).filter_by(id=link.host_id).first()
    if not host or not host.is_active:
        raise HTTPException(status_code=404, detail="This call link does not exist")
    blocked = (
        db.query(BlockedUser)
        .filter(
            (
                (BlockedUser.blocker_id == link.host_id)
                & (BlockedUser.blocked_id == current_user.id)
            )
            | (
                (BlockedUser.blocker_id == current_user.id)
                & (BlockedUser.blocked_id == link.host_id)
            )
        )
        .first()
    )
    if blocked:
        raise HTTPException(status_code=403, detail="This call link is not available")
    # Double-tap / retry must not ring twice: reuse a live call this
    # visitor already placed to the host.
    existing = (
        db.query(CallHistory)
        .filter_by(caller_id=current_user.id, callee_id=link.host_id, status="ongoing")
        .order_by(desc(CallHistory.started_at))
        .first()
    )
    if existing:
        return success_response(
            {
                "id": existing.id,
                "status": existing.status,
                "call_type": existing.call_type,
                "host": {
                    "id": host.id,
                    "display_name": host.display_name or host.username,
                    "username": host.username,
                    "avatar_url": host.avatar_url,
                },
            },
            "Call already ringing",
        )
    call = CallHistory(
        caller_id=current_user.id,
        callee_id=link.host_id,
        conversation_id=None,
        call_type=link.call_type,
        status="ongoing",
        started_at=datetime.now(timezone.utc),
    )
    db.add(call)
    link.use_count = (link.use_count or 0) + 1
    db.commit()
    db.refresh(call)
    from app.websocket.manager import manager

    await manager.send_to_user(
        link.host_id,
        {
            "type": "call.incoming",
            "payload": {
                "id": call.id,
                "caller_id": current_user.id,
                "caller_username": current_user.username,
                "caller_display": current_user.display_name,
                "call_type": call.call_type,
                "conversation_id": None,
                "via_call_link": True,
            },
        },
    )
    try:
        from app.utils.fcm import notify_user_tokens

        online = False
        try:
            online = manager.is_online(link.host_id)
        except Exception:
            pass
        if not online:
            kind = "video" if call.call_type == "video" else "voice"
            await notify_user_tokens(
                db,
                link.host_id,
                f"Incoming {kind} call",
                current_user.display_name or current_user.username,
                data={
                    "type": "call",
                    "call_id": call.id,
                    "call_type": call.call_type,
                    "conversation_id": "",
                    "caller_id": current_user.id,
                },
                high_priority=True,
                category="call",
            )
    except Exception as e:
        print(f"[calls] call-link push failed: {e}")
    return success_response(
        {
            "id": call.id,
            "status": "ongoing",
            "call_type": call.call_type,
            "host": {
                "id": host.id,
                "display_name": host.display_name or host.username,
                "username": host.username,
                "avatar_url": host.avatar_url,
            },
        },
        "Calling host",
    )


@router.get("/turn")
async def get_turn_credentials(current_user: User = Depends(get_current_user)):
    from app.database.config import settings
    import httpx
    import logging

    logger = logging.getLogger(__name__)

    # Cloudflare TURN - generate short-lived credentials
    if settings.CLOUDFLARE_TURN_KEY_ID and settings.CLOUDFLARE_TURN_API_TOKEN:
        try:
            url = f"https://rtc.live.cloudflare.com/v1/turn/keys/{settings.CLOUDFLARE_TURN_KEY_ID}/credentials/generate-ice-servers"
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.post(
                    url,
                    headers={
                        "Authorization": f"Bearer {settings.CLOUDFLARE_TURN_API_TOKEN}",
                        "Content-Type": "application/json",
                    },
                    json={"ttl": 600},
                )
                if resp.status_code == 201:
                    data = resp.json()
                    ice_servers = data.get("iceServers", [])
                    if ice_servers:
                        return success_response(ice_servers)
                    logger.warning("Cloudflare TURN returned empty iceServers")
                else:
                    logger.error(f"Cloudflare TURN API returned {resp.status_code}")
        except Exception as e:
            logger.error(f"Cloudflare TURN credential generation failed: {e}")

    # Fallback: static TURN from env vars
    if settings.TURN_SERVER_URL:
        return success_response(
            [
                {"urls": "stun:stun.cloudflare.com:3478"},
                {
                    "urls": settings.TURN_SERVER_URL,
                    "username": settings.TURN_USERNAME,
                    "credential": settings.TURN_CREDENTIAL,
                },
            ]
        )

    # No TURN configured - STUN only
    return success_response(None)
