from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query, HTTPException, Request, Response
from sqlalchemy.orm import Session
from sqlalchemy import func, or_
from typing import Optional
from pydantic import BaseModel
from app.database.connection import get_db
from app.database.search import text_search_condition
from app.auth.dependencies import get_current_user
from app.models.channel import Channel, ChannelAdmin, ChannelFollow
from app.models.community import Community, CommunityMember
from app.models.conversation import Conversation, ConversationMember
from app.models.status import Status
from app.models.user import BlockedUser, User
from app.schemas.user import UserUpdate
from app.schemas.common import success_response
from app.utils.privacy import (
    presence_for_viewer,
    presence_for_viewers,
    profile_fields_visible,
    profile_photo_visible,
    about_visible,
    shares_conversation,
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
    users = (
        db.query(User)
        .filter(text_search_condition(db, [User.username, User.display_name], q))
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
                # Phase 28: search must honour the same photo gate as the
                # profile endpoint (Phase 26) instead of leaking avatar_url.
                "avatar_url": u.avatar_url
                if profile_photo_visible(db, viewer_id=current_user.id, target=u)
                else None,
                "is_online": presence["is_online"],
                "last_seen": presence["last_seen"],
            }
        )
    return success_response(result)


class LeaderboardVisibilityRequest(BaseModel):
    hidden: bool


@router.patch("/leaderboard/visibility")
def set_leaderboard_visibility(
    payload: LeaderboardVisibilityRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Phase 32 opt-out: hide ME from every leaderboard (self only).

    There is no target parameter, so this can never hide another user.
    Stored on user_settings.leaderboard_hidden (additive column; the
    online migration in create_tables adds it to existing DBs).
    """
    from app.models.settings import UserSettings

    row = db.query(UserSettings).filter_by(user_id=current_user.id).first()
    if row is None:
        row = UserSettings(user_id=current_user.id)
        db.add(row)
    row.leaderboard_hidden = bool(payload.hidden)
    db.commit()
    return success_response(
        {"hidden": bool(payload.hidden)},
        "Hidden from leaderboard" if payload.hidden else "Visible on leaderboard",
    )


@router.get("/leaderboard")
def get_leaderboard(
    limit: int = 50,
    scope: str = Query("global", description="global or friends"),
    period: str = Query("weekly", description="weekly, monthly, all"),
    category: str = Query("messages", description="messages or reactions"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Phase 32 leaderboard — real counts only, privacy-masked.

    Scoring (also explained in the UI): category=messages counts the
    user's non-deleted, non-system messages sent in the period;
    category=reactions counts reactions OTHER people left on the user's
    non-deleted messages in the period (self-reactions never count).
    Ties share a rank (competition ranking 1,2,2,4); ordering inside a
    tie is by user id so it is stable. Periods are UTC: weekly = Mon
    00:00 UTC to next Mon, monthly = calendar month, all = everything.

    Privacy: users who opted out (leaderboard_hidden) never appear in
    anyone's list — including their own; they get their counts back in
    ``me`` with rank=None. Users in a block relationship with the viewer
    (either direction) are excluded from the viewer's list. Presence is
    masked by presence_for_viewers (online/last-seen scopes) and the
    avatar honours the profile-photo visibility gate, same as search.
    """
    from app.models.message import Message, MessageReaction
    from app.models.settings import UserSettings

    if scope not in ("global", "friends"):
        raise HTTPException(status_code=400, detail="scope must be global or friends")
    if period not in ("weekly", "monthly", "all"):
        raise HTTPException(
            status_code=400, detail="period must be weekly, monthly or all"
        )
    if category not in ("messages", "reactions"):
        raise HTTPException(
            status_code=400, detail="category must be messages or reactions"
        )
    limit = max(1, min(int(limit or 50), 100))

    now = datetime.now(timezone.utc)
    week_start = (now - timedelta(days=now.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    week_end = week_start + timedelta(days=7)
    if period == "weekly":
        period_start, period_end = week_start, week_end
    elif period == "monthly":
        period_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        if now.month == 12:
            period_end = period_start.replace(year=now.year + 1, month=1)
        else:
            period_end = period_start.replace(month=now.month + 1)
    else:
        period_start = period_end = None

    def _in_period(col):
        if period_start is None:
            return col.isnot(None)
        return (col >= period_start) & (col < period_end)

    # Scope: friends = people sharing any conversation with me (+ me).
    allowed_ids = None
    if scope == "friends":
        my_conv_ids = [
            c[0]
            for c in db.query(ConversationMember.conversation_id)
            .filter_by(user_id=current_user.id)
            .all()
        ]
        allowed_ids = {current_user.id}
        if my_conv_ids:
            allowed_ids |= {
                c[0]
                for c in db.query(ConversationMember.user_id)
                .filter(ConversationMember.conversation_id.in_(my_conv_ids))
                .all()
            }

    # Both real counts for everyone in scope (grouped; one row per user).
    msg_q = db.query(Message.sender_id, func.count(Message.id)).filter(
        Message.is_deleted == False,  # noqa: E712
        Message.sender_id.isnot(None),
        Message.message_type != "system",
        _in_period(Message.created_at),
    )
    react_q = (
        db.query(Message.sender_id, func.count(MessageReaction.id))
        .join(MessageReaction, MessageReaction.message_id == Message.id)
        .filter(
            Message.is_deleted == False,  # noqa: E712
            Message.sender_id.isnot(None),
            MessageReaction.user_id != Message.sender_id,
            _in_period(MessageReaction.created_at),
        )
    )
    if allowed_ids is not None:
        msg_q = msg_q.filter(Message.sender_id.in_(allowed_ids))
        react_q = react_q.filter(Message.sender_id.in_(allowed_ids))
    message_counts = dict(msg_q.group_by(Message.sender_id).all())
    reaction_counts = dict(react_q.group_by(Message.sender_id).all())

    primary = message_counts if category == "messages" else reaction_counts
    candidate_ids = {uid for uid, n in primary.items() if n > 0}

    # Exclusions: opt-outs + block relationships with the viewer.
    hidden_ids = {
        c[0]
        for c in db.query(UserSettings.user_id)
        .filter(UserSettings.leaderboard_hidden == True)  # noqa: E712
        .all()
    }
    blocked_ids = {
        c[0]
        for c in db.query(BlockedUser.blocked_id)
        .filter_by(blocker_id=current_user.id)
        .all()
    } | {
        c[0]
        for c in db.query(BlockedUser.blocker_id)
        .filter_by(blocked_id=current_user.id)
        .all()
    }
    ranked_ids = candidate_ids - hidden_ids - blocked_ids

    ordered = sorted(ranked_ids, key=lambda uid: (-primary[uid], uid))
    ranks = {}
    for i, uid in enumerate(ordered):
        if i and primary[uid] == primary[ordered[i - 1]]:
            ranks[uid] = ranks[ordered[i - 1]]
        else:
            ranks[uid] = i + 1

    top_ids = ordered[:limit]
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(top_ids)).all()}
        if top_ids
        else {}
    )
    presences = presence_for_viewers(
        db, viewer_id=current_user.id, targets=list(users_by_id.values())
    )
    # Batched profile-photo gate (same rule as profile_photo_visible:
    # photo scope, else profile_visibility; contacts = shared chat).
    settings_by_id = (
        {
            s.user_id: s
            for s in db.query(UserSettings)
            .filter(UserSettings.user_id.in_(top_ids))
            .all()
        }
        if top_ids
        else {}
    )
    my_conv_ids = [
        c[0]
        for c in db.query(ConversationMember.conversation_id)
        .filter_by(user_id=current_user.id)
        .all()
    ]
    contact_ids = set()
    if my_conv_ids and top_ids:
        contact_ids = {
            c[0]
            for c in db.query(ConversationMember.user_id)
            .filter(
                ConversationMember.conversation_id.in_(my_conv_ids),
                ConversationMember.user_id.in_(top_ids),
            )
            .all()
        }

    def _photo_visible(u) -> bool:
        if u.id == current_user.id:
            return True
        s = settings_by_id.get(u.id)
        scope_val = None
        if s is not None:
            scope_val = s.profile_photo_visibility or s.profile_visibility
        scope_val = (scope_val or "everyone").lower()
        if scope_val == "nobody":
            return False
        if scope_val == "contacts":
            return u.id in contact_ids
        return True

    result = []
    for uid in top_ids:
        u = users_by_id.get(uid)
        if not u:
            continue
        result.append(
            {
                "rank": ranks[uid],
                "user_id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url if _photo_visible(u) else None,
                "is_online": presences[u.id]["is_online"],
                "last_seen": presences[u.id]["last_seen"],
                "message_count": int(message_counts.get(uid, 0)),
                "reaction_count": int(reaction_counts.get(uid, 0)),
                "count": int(primary.get(uid, 0)),
                "is_current_user": u.id == current_user.id,
            }
        )

    me_hidden = current_user.id in hidden_ids
    me = {
        "rank": ranks.get(current_user.id),
        "message_count": int(message_counts.get(current_user.id, 0)),
        "reaction_count": int(reaction_counts.get(current_user.id, 0)),
        "count": int(primary.get(current_user.id, 0)),
        "hidden": me_hidden,
        "in_scope": allowed_ids is None or current_user.id in allowed_ids,
    }

    return success_response(
        {
            "users": result,
            "me": me,
            "total_ranked": len(ordered),
            "period": period,
            "scope": scope,
            "category": category,
            "period_start": period_start.isoformat() if period_start else None,
            "period_end": period_end.isoformat() if period_end else None,
            # Kept for older clients that read the week bounds.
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


def _aware(dt):
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _active_status_count(db: Session, *, viewer_id: int, target_id: int) -> int:
    """Phase 28: statuses of target the viewer may actually see.

    Same audience rules as the status feed (app.api.status.can_view_status):
    self sees all own, "contacts" needs a shared conversation,
    "selected"/"close_friends" need the viewer in the allowed snapshot,
    "nobody" sees none. Expired (expires_at passed, or older than 24h --
    the feed's is_expired rule) and deleted rows never count.
    """
    now = datetime.now(timezone.utc)
    # Coarse SQL window (48h) so old rows are not loaded; the exact 24h /
    # expires_at checks run in Python below, matching is_expired.
    rows = (
        db.query(Status)
        .filter(
            Status.user_id == target_id,
            Status.is_deleted.isnot(True),
            or_(
                Status.created_at.is_(None),
                Status.created_at >= now - timedelta(hours=48),
            ),
        )
        .all()
    )
    is_contact = None  # resolved lazily, only if a contacts status exists
    count = 0
    for s in rows:
        exp = _aware(s.expires_at)
        created = _aware(s.created_at)
        if exp is not None and exp < now:
            continue
        if created is not None and (now - created) > timedelta(hours=24):
            continue
        if viewer_id == target_id:
            count += 1
            continue
        privacy = (s.privacy or "contacts").lower()
        if privacy == "nobody":
            continue
        if privacy in ("selected", "close_friends"):
            allowed = set()
            for v in s.allowed_user_ids or []:
                try:
                    allowed.add(int(v))
                except (TypeError, ValueError):
                    continue
            if viewer_id in allowed:
                count += 1
            continue
        # "contacts" (and unknown values, the feed's default)
        if is_contact is None:
            is_contact = shares_conversation(db, viewer_id, target_id)
        if is_contact:
            count += 1
    return count


def _dm_conversation_id(db: Session, a_id: int, b_id: int):
    """Existing 1-1 DM between the pair, or None. Never creates one."""
    if a_id == b_id:
        return None
    mine = {
        c[0]
        for c in db.query(ConversationMember.conversation_id)
        .filter_by(user_id=a_id)
        .all()
    }
    if not mine:
        return None
    candidates = [
        c[0]
        for c in db.query(Conversation.id)
        .join(
            ConversationMember,
            ConversationMember.conversation_id == Conversation.id,
        )
        .filter(
            Conversation.is_group == False,  # noqa: E712
            Conversation.id.in_(mine),
            ConversationMember.user_id == b_id,
        )
        .order_by(Conversation.id)
        .all()
    ]
    for conv_id in candidates:
        # A real DM has exactly the two members; a legacy non-group row
        # with extra members is not their 1-1 chat.
        n = (
            db.query(func.count(ConversationMember.id))
            .filter_by(conversation_id=conv_id)
            .scalar()
        )
        if n == 2:
            return conv_id
    return None


def _common_groups(db: Session, viewer_id: int, target_id: int) -> list:
    def group_ids(uid):
        return {
            c[0]
            for c in db.query(Conversation.id)
            .join(
                ConversationMember,
                ConversationMember.conversation_id == Conversation.id,
            )
            .filter(
                Conversation.is_group == True,  # noqa: E712
                ConversationMember.user_id == uid,
            )
            .all()
        }

    common = group_ids(viewer_id) & group_ids(target_id)
    if not common:
        return []
    groups = (
        db.query(Conversation)
        .filter(Conversation.id.in_(common))
        .order_by(Conversation.id)
        .limit(20)
        .all()
    )
    counts = dict(
        db.query(ConversationMember.conversation_id, func.count(ConversationMember.id))
        .filter(ConversationMember.conversation_id.in_([g.id for g in groups]))
        .group_by(ConversationMember.conversation_id)
        .all()
    )
    return [
        {
            "id": g.id,
            "title": g.title,
            "avatar_url": g.avatar_url,
            "member_count": counts.get(g.id, 0),
        }
        for g in groups
    ]


def _common_communities(db: Session, viewer_id: int, target_id: int) -> list:
    def community_ids(uid):
        owned = {
            c[0] for c in db.query(Community.id).filter_by(owner_id=uid).all()
        }
        # Active members only: pending join requests grant no access;
        # NULL status is a legacy active row.
        member = {
            c[0]
            for c in db.query(CommunityMember.community_id)
            .filter(
                CommunityMember.user_id == uid,
                or_(
                    CommunityMember.status.is_(None),
                    CommunityMember.status == "active",
                ),
            )
            .all()
        }
        return owned | member

    common = community_ids(viewer_id) & community_ids(target_id)
    if not common:
        return []
    rows = (
        db.query(Community)
        .filter(Community.id.in_(common))
        .order_by(Community.id)
        .limit(20)
        .all()
    )
    return [
        {"id": c.id, "name": c.name, "avatar_url": c.avatar_url} for c in rows
    ]


def _common_channels(db: Session, viewer_id: int, target_id: int) -> list:
    def channel_ids(uid):
        owned = {c[0] for c in db.query(Channel.id).filter_by(owner_id=uid).all()}
        admin = {
            c[0]
            for c in db.query(ChannelAdmin.channel_id).filter_by(user_id=uid).all()
        }
        followed = {
            c[0]
            for c in db.query(ChannelFollow.channel_id).filter_by(user_id=uid).all()
        }
        return owned | admin | followed

    common = channel_ids(viewer_id) & channel_ids(target_id)
    if not common:
        return []
    rows = (
        db.query(Channel)
        .filter(Channel.id.in_(common))
        .order_by(Channel.id)
        .limit(20)
        .all()
    )
    return [
        {"id": c.id, "name": c.name, "avatar_url": c.avatar_url} for c in rows
    ]


@router.get("/{username}")
def get_user_by_username(
    username: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    user = db.query(User).filter(User.username == username.lower()).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    is_self = current_user.id == user.id
    blocked_by_me = (
        not is_self
        and db.query(BlockedUser)
        .filter_by(blocker_id=current_user.id, blocked_id=user.id)
        .first()
        is not None
    )
    has_blocked_me = (
        not is_self
        and db.query(BlockedUser)
        .filter_by(blocker_id=user.id, blocked_id=current_user.id)
        .first()
        is not None
    )
    # Phase 28: a block in either direction reduces the profile to the
    # minimal identity card -- no photo/about/status text, no presence,
    # no status count, no common spaces, no DM pointer.
    if blocked_by_me or has_blocked_me:
        return success_response(
            {
                "id": user.id,
                "username": user.username,
                "display_name": user.display_name,
                "avatar_url": None,
                "about": None,
                "is_online": False,
                "last_seen": None,
                "created_at": user.created_at.isoformat()
                if user.created_at
                else None,
                "is_self": False,
                "blocked_by_me": blocked_by_me,
                "has_blocked_me": has_blocked_me,
                "status_message": None,
                "active_status_count": 0,
                "conversation_id": None,
                "common_groups": [],
                "common_communities": [],
                "common_channels": [],
            }
        )
    presence = presence_for_viewer(db, viewer_id=current_user.id, target=user)
    # profile_visibility: about/avatar hidden from non-contacts under
    # "contacts", and from everyone else under "nobody"; self always sees.
    show_profile = profile_fields_visible(db, viewer_id=current_user.id, target=user)
    # Phase 26: photo/about can each be stricter/looser than the combined gate.
    show_photo = profile_photo_visible(db, viewer_id=current_user.id, target=user)
    show_about = about_visible(db, viewer_id=current_user.id, target=user)
    # Phase 28: the profile status line follows the about gate and
    # disappears once its expiry passes (for everyone, self included).
    status_message = user.status_message if show_about else None
    expires = _aware(user.status_expires_at)
    if expires is not None and expires <= datetime.now(timezone.utc):
        status_message = None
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
            "is_self": is_self,
            "blocked_by_me": False,
            "has_blocked_me": False,
            "status_message": status_message,
            "active_status_count": _active_status_count(
                db, viewer_id=current_user.id, target_id=user.id
            ),
            "conversation_id": _dm_conversation_id(db, current_user.id, user.id),
            # For self these are simply the viewer's own groups /
            # communities / channels (intersection with oneself).
            "common_groups": _common_groups(db, current_user.id, user.id),
            "common_communities": _common_communities(db, current_user.id, user.id),
            "common_channels": _common_channels(db, current_user.id, user.id),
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
