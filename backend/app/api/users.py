from fastapi import APIRouter, Depends, Query, HTTPException, Request, Response
from sqlalchemy.orm import Session
from sqlalchemy import or_
from typing import Optional
from pydantic import BaseModel
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.schemas.user import UserUpdate
from app.schemas.common import success_response
from app.utils.privacy import (
    presence_for_viewer,
    presence_for_viewers,
    profile_fields_visible,
    profile_photo_visible,
    about_visible,
)
from app.database.config import settings
from app.services.errors import service_route
from app.services.users import change_user_password


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


router = APIRouter(prefix="/api/users", tags=["users"])


@router.get("/search")
def search_users(
    q: str = Query(..., min_length=1),
    limit: int = 20,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q_lower = f"%{q.lower()}%"
    users = (
        db.query(User)
        .filter(or_(User.username.ilike(q_lower), User.display_name.ilike(q_lower)))
        .filter(User.id != current_user.id)
        .limit(limit)
        .all()
    )
    result = []
    presences = presence_for_viewers(db, viewer_id=current_user.id, targets=users)
    for u in users:
        presence = presences[u.id]
        result.append(
            {
                "id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "is_online": presence["is_online"],
                "last_seen": presence["last_seen"],
            }
        )
    return success_response(result)


@router.get("/leaderboard")
def get_leaderboard(
    limit: int = 50,
    scope: str = Query("global", description="global or friends"),
    period: str = Query("all", description="weekly, monthly, all"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.message import Message
    from app.models.conversation import ConversationMember
    from sqlalchemy import func
    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)

    # Current-week bounds are always returned — the frontend countdown and
    # "messages this week" labels depend on them.
    days_since_monday = now.weekday()
    week_start = (now - timedelta(days=days_since_monday)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    week_end = week_start + timedelta(days=7)

    if period == "weekly":
        time_filter = (Message.created_at >= week_start) & (
            Message.created_at < week_end
        )
    elif period == "monthly":
        month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        if now.month == 12:
            month_end = now.replace(year=now.year + 1, month=1, day=1)
        else:
            month_end = now.replace(month=now.month + 1, day=1)
        time_filter = (Message.created_at >= month_start) & (
            Message.created_at < month_end
        )
    else:  # all-time
        time_filter = Message.id.isnot(None)

    base_q = db.query(Message).filter(
        Message.is_deleted == False,
        Message.sender_id.isnot(None),
        time_filter,
    )

    friend_ids = None
    if scope == "friends":
        my_conv_ids = [
            m.conversation_id
            for m in db.query(ConversationMember)
            .filter_by(user_id=current_user.id)
            .all()
        ]
        friend_ids = list(
            set(
                m.user_id
                for m in db.query(ConversationMember)
                .filter(
                    ConversationMember.conversation_id.in_(my_conv_ids),
                    ConversationMember.user_id != current_user.id,
                )
                .all()
            )
        )
        friend_ids.append(current_user.id)
        base_q = base_q.filter(Message.sender_id.in_(friend_ids))

    message_counts = (
        base_q.with_entities(
            Message.sender_id, func.count(Message.id).label("message_count")
        )
        .group_by(Message.sender_id)
        .order_by(func.count(Message.id).desc())
        .limit(limit)
        .all()
    )

    sender_ids = [sender_id for sender_id, _ in message_counts]
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(sender_ids)).all()}
        if sender_ids
        else {}
    )
    presences = presence_for_viewers(
        db, viewer_id=current_user.id, targets=list(users_by_id.values())
    )
    result = []
    rank = 1
    for sender_id, count in message_counts:
        u = users_by_id.get(sender_id)
        if not u:
            continue
        result.append(
            {
                "rank": rank,
                "user_id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "is_online": presences[u.id]["is_online"],
                "last_seen": presences[u.id]["last_seen"],
                "message_count": count,
                "is_current_user": u.id == current_user.id,
            }
        )
        rank += 1

    return success_response(
        {
            "users": result,
            "period": period,
            "scope": scope,
            "week_start": week_start.isoformat(),
            "week_end": week_end.isoformat(),
        }
    )


class PubkeyUpdate(BaseModel):
    identity_pubkey: str


@router.patch("/me/keys")
def update_my_keys(
    payload: PubkeyUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Publish this device's X25519 identity public key (E2EE v1)."""
    import base64 as _b64

    try:
        raw = _b64.b64decode(payload.identity_pubkey, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="identity_pubkey must be base64")
    if len(raw) != 32:
        raise HTTPException(
            status_code=400, detail="identity_pubkey must decode to 32 bytes"
        )
    current_user.identity_pubkey = payload.identity_pubkey
    db.commit()
    return success_response(
        {"identity_pubkey": payload.identity_pubkey}, "Key published"
    )


@router.get("/keys/{user_id}")
def get_user_pubkey(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Fetch a user's device identity public key (E2EE v1). Public key
    material only — safe to expose to any authenticated user."""
    u = db.query(User).filter_by(id=user_id).first()
    if not u or not u.identity_pubkey:
        raise HTTPException(status_code=404, detail="No encryption key for user")
    return success_response({"user_id": u.id, "identity_pubkey": u.identity_pubkey})


@router.get("/{username}")
def get_user_by_username(
    username: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    user = db.query(User).filter(User.username == username.lower()).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    presence = presence_for_viewer(db, viewer_id=current_user.id, target=user)
    # profile_visibility: about/avatar hidden from non-contacts under
    # "contacts", and from everyone else under "nobody"; self always sees.
    show_profile = profile_fields_visible(db, viewer_id=current_user.id, target=user)
    # Phase 26: photo/about can each be stricter/looser than the combined gate.
    show_photo = profile_photo_visible(db, viewer_id=current_user.id, target=user)
    show_about = about_visible(db, viewer_id=current_user.id, target=user)
    return success_response(
        {
            "id": user.id,
            "username": user.username,
            "display_name": user.display_name,
            "avatar_url": user.avatar_url if show_photo else None,
            "about": user.about if show_about else None,
            "is_online": presence["is_online"],
            "last_seen": presence["last_seen"],
            "created_at": user.created_at.isoformat() if user.created_at else None,
        }
    )


class DeleteAccountRequest(BaseModel):
    password: Optional[str] = None
    confirmation: Optional[str] = None


@router.delete("/me")
def delete_my_account(
    payload: DeleteAccountRequest,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete MY account only (identity scrubbed, history kept).

    Proof required: local accounts must give the correct current
    password; OAuth/phone accounts (no usable local password) must type
    their exact username as confirmation. The scrub is moderation's
    _remove_user with ban=False -- self-deletion must not ban the email
    from ever re-registering (admin deletion still bans). Sessions,
    passkeys and push tokens die in the scrub; live sockets are closed
    and the refresh cookie cleared here. There is no target parameter,
    so this can never delete another user.
    """
    provider = (current_user.auth_provider or "local").lower()
    if provider == "local":
        from app.auth.security import verify_password

        ok = False
        if payload.password:
            try:
                ok = verify_password(
                    payload.password, current_user.hashed_password or ""
                )
            except Exception:
                ok = False
        if not ok:
            raise HTTPException(
                status_code=403, detail="Password confirmation failed"
            )
    else:
        if not payload.confirmation or payload.confirmation != current_user.username:
            raise HTTPException(
                status_code=403,
                detail="Type your username to confirm account deletion",
            )
    uid = current_user.id
    from app.api.moderation import _remove_user

    _remove_user(db, current_user, uid, ban=False)
    try:
        from app.api import session_auth as session_api

        session_api.clear_refresh_cookie(response)
    except Exception:
        pass
    try:
        from app.websocket.manager import manager as _ws_manager

        _ws_manager.spawn(_ws_manager.close_user_sockets(uid))
    except Exception:
        pass
    return success_response({"deleted": True, "user_id": uid}, "Account deleted")


@router.patch("/me")
def update_me(
    payload: UserUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if payload.display_name is not None:
        current_user.display_name = payload.display_name
    if payload.about is not None:
        current_user.about = payload.about
    if "avatar_url" in payload.model_fields_set:
        # Explicit null/empty clears the photo (ProfilePanel "Remove photo"
        # sends avatar_url: null); omitted leaves it untouched. display_name
        # above keeps skip-nulls because its column is non-nullable.
        v = payload.avatar_url
        current_user.avatar_url = v.strip() or None if v else None
    db.commit()
    db.refresh(current_user)
    return success_response(
        {
            "id": current_user.id,
            "username": current_user.username,
            "email": current_user.email,
            "display_name": current_user.display_name,
            "avatar_url": current_user.avatar_url,
            "about": current_user.about,
            "is_online": current_user.is_online,
            "last_seen": current_user.last_seen.isoformat()
            if current_user.last_seen
            else None,
            "created_at": current_user.created_at.isoformat()
            if current_user.created_at
            else None,
        },
        "Profile updated",
    )


@router.get("/me/profile")
def get_my_profile(current_user: User = Depends(get_current_user)):
    return success_response(
        {
            "id": current_user.id,
            "username": current_user.username,
            "email": current_user.email,
            "display_name": current_user.display_name,
            "avatar_url": current_user.avatar_url,
            "about": current_user.about,
            "is_online": current_user.is_online,
            "last_seen": current_user.last_seen.isoformat()
            if current_user.last_seen
            else None,
            "created_at": current_user.created_at.isoformat()
            if current_user.created_at
            else None,
        }
    )


@router.patch("/me/password")
@service_route
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.api import session_auth as session_api

    change_user_password(
        db,
        current_user,
        payload.current_password,
        payload.new_password,
        keep_sid=session_api.bearer_sid(request),
    )
    if settings.SESSION_ISSUE_ENABLED:
        # Every device reconnects: revoked ones fail closed, the surviving
        # session revives on refresh. Keeps the UX visibly consistent.
        from app.websocket.manager import manager as _ws_manager

        _ws_manager.spawn(_ws_manager.close_user_sockets(current_user.id))
    return success_response(None, "Password changed successfully")
