from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.channel import (
    Channel,
    ChannelAdmin,
    ChannelFollow,
    ChannelPost,
    ChannelPoll,
    ChannelPollOption,
    ChannelPollVote,
)
from app.schemas.common import success_response
from app.services.errors import service_route
from app.services import channels as channel_service
from app.services.errors import MISSING

router = APIRouter(prefix="/api/channels", tags=["channels"])


def _channel_to_dict(db: Session, c: Channel, user_id: int):
    follower_count = db.query(ChannelFollow).filter_by(channel_id=c.id).count()
    post_count = db.query(ChannelPost).filter_by(channel_id=c.id).count()
    follow = (
        db.query(ChannelFollow)
        .filter_by(channel_id=c.id, user_id=user_id)
        .first()
    )
    followed = follow is not None
    return {
        "id": c.id,
        "name": c.name,
        "description": c.description,
        "owner_id": c.owner_id,
        "is_owner": c.owner_id == user_id,
        "is_admin": channel_service.is_admin(db, c, user_id),
        "admin_count": db.query(ChannelAdmin).filter_by(channel_id=c.id).count(),
        "unread_count": channel_service.unread_count(db, c, user_id),
        "followed": followed,
        "muted": bool(follow.is_muted) if follow else False,
        "follower_count": follower_count,
        "post_count": post_count,
        "avatar_url": getattr(c, "avatar_url", None),
        "icon": getattr(c, "icon", None),
        "cover_theme": getattr(c, "cover_theme", None),
        "cover_url": getattr(c, "cover_url", None),
        "category": getattr(c, "category", None),
        "avatar_theme": getattr(c, "avatar_theme", None),
        "created_at": c.created_at.isoformat() if c.created_at else None,
    }


def _post_to_dict(db: Session, p: ChannelPost, user_id: int):
    sender = db.query(User).filter_by(id=p.sender_id).first()
    return {
        "id": p.id,
        "channel_id": p.channel_id,
        "sender_id": p.sender_id,
        "sender_username": sender.username if sender else None,
        "sender_display_name": sender.display_name if sender else None,
        "sender_avatar": sender.avatar_url if sender else None,
        "content": p.content,
        "message_type": p.message_type,
        "is_pinned": bool(getattr(p, "is_pinned", False)),
        "edited_at": p.edited_at.isoformat()
        if getattr(p, "edited_at", None)
        else None,
        "forward_count": int(getattr(p, "forward_count", 0) or 0),
        "reactions": channel_service.post_reaction_summary(
            db, post_id=p.id, user_id=user_id
        ),
        "created_at": p.created_at.isoformat() if p.created_at else None,
    }


def _channel_poll_to_dict(db: Session, poll: ChannelPoll, user_id: int):
    options = (
        db.query(ChannelPollOption)
        .filter_by(poll_id=poll.id)
        .order_by(ChannelPollOption.position)
        .all()
    )
    total_votes = sum(
        db.query(ChannelPollVote).filter_by(poll_option_id=o.id).count()
        for o in options
    )
    creator = (
        db.query(User).filter_by(id=poll.creator_id).first()
        if poll.creator_id
        else None
    )
    return {
        "id": poll.id,
        "channel_id": poll.channel_id,
        "creator_id": poll.creator_id,
        "creator_name": creator.display_name if creator else "Unknown",
        "question": poll.question,
        "is_multiple_choice": False,
        "closes_at": poll.closes_at.isoformat() if poll.closes_at else None,
        "created_at": poll.created_at.isoformat() if poll.created_at else None,
        "total_votes": total_votes,
        "options": [
            {
                "id": o.id,
                "text": o.text,
                "position": o.position,
                "vote_count": db.query(ChannelPollVote)
                .filter_by(poll_option_id=o.id)
                .count(),
                "voter_ids": [
                    v.user_id
                    for v in db.query(ChannelPollVote)
                    .filter_by(poll_option_id=o.id)
                    .all()
                ],
            }
            for o in options
        ],
    }


def _get_channel(db: Session, channel_id: int) -> Channel:
    # Thin compatibility wrapper; new code calls channel_service.get_channel.
    return channel_service.get_channel(db, channel_id)


def _require_reader(db: Session, c: Channel, user_id: int):
    """Owner or follower may read the feed; anyone may discover channels."""
    return channel_service.require_reader(db, c, user_id)


def _notify_channel_update(db: Session, c: Channel, sender, text: str, kind: str):
    """WS + offline push to unmuted followers/admins (Phase 23).

    Channel mute finally gates real notifications. Fire-and-forget
    push with its own session, mirroring community announcements.
    """
    targets = channel_service.notification_targets(db, c, sender.id)
    if not targets:
        return 0
    event = {
        "type": "channel.post",
        "payload": {
            "channel_id": c.id,
            "channel_name": c.name,
            "sender_id": sender.id,
            "sender_display_name": sender.display_name,
            "kind": kind,
            "text": (text or "")[:200],
        },
    }
    from app.api.messages import _broadcast_soon

    _broadcast_soon(0, event, member_ids=targets)
    try:
        from app.websocket.manager import manager

        offline = [uid for uid in targets if not manager.is_online(uid)]
    except Exception:
        offline = targets
    if offline:
        title = c.name[:120]
        body = (text or "")[:140]
        data = {"type": "channel_post", "channel_id": c.id}

        async def _push():
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_user_tokens

            pdb = SessionLocal()
            try:
                for uid in offline:
                    await notify_user_tokens(pdb, uid, title, body, data=data, category="channel")
            except Exception as e:
                print(f"[channels] post push failed: {e}")
            finally:
                pdb.close()

        try:
            from app.websocket.manager import manager

            manager.spawn(_push())
        except Exception:
            pass
    return len(targets)


@router.get("")
@service_route
def list_channels(
    limit: int = Query(200, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    channels = channel_service.list_channels(db, limit=limit)
    return success_response(
        [_channel_to_dict(db, c, current_user.id) for c in channels]
    )


@router.post("")
@service_route
def create_channel(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = channel_service.create_channel(
        db,
        owner_id=current_user.id,
        name=payload.get("name"),
        description=payload.get("description"),
        avatar_url=payload.get("avatar_url"),
        icon=payload.get("icon"),
        cover_theme=payload.get("cover_theme"),
        cover_url=payload.get("cover_url"),
        category=payload.get("category"),
        avatar_theme=payload.get("avatar_theme"),
    )
    return success_response(_channel_to_dict(db, c, current_user.id), "Channel created")


@router.patch("/{channel_id}")
@service_route
def update_channel(
    channel_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = channel_service.update_channel(
        db,
        channel_id=channel_id,
        actor_id=current_user.id,
        name=payload.get("name") if payload.get("name") is not None else MISSING,
        description=payload.get("description") if "description" in payload else MISSING,
        avatar_url=payload.get("avatar_url") if "avatar_url" in payload else MISSING,
        icon=payload.get("icon") if "icon" in payload else MISSING,
        cover_theme=payload.get("cover_theme") if "cover_theme" in payload else MISSING,
        cover_url=payload.get("cover_url") if "cover_url" in payload else MISSING,
        category=payload.get("category") if "category" in payload else MISSING,
        avatar_theme=payload.get("avatar_theme")
        if "avatar_theme" in payload
        else MISSING,
    )
    return success_response(_channel_to_dict(db, c, current_user.id), "Channel updated")


@router.delete("/{channel_id}")
@service_route
def delete_channel(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    channel_service.delete_channel(db, channel_id=channel_id, actor_id=current_user.id)
    return success_response(None, "Channel deleted")


@router.post("/{channel_id}/follow")
@service_route
def follow_channel(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = channel_service.follow_channel(
        db, channel_id=channel_id, user_id=current_user.id
    )
    return success_response(
        _channel_to_dict(db, c, current_user.id), "Channel followed"
    )


@router.delete("/{channel_id}/follow")
@service_route
def unfollow_channel(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = channel_service.unfollow_channel(
        db, channel_id=channel_id, user_id=current_user.id
    )
    return success_response(
        _channel_to_dict(db, c, current_user.id), "Channel unfollowed"
    )


@router.post("/{channel_id}/mute")
@service_route
def mute_channel(
    channel_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Set my mute on a followed channel: {"muted": true|false}."""
    muted = (payload or {}).get("muted")
    if not isinstance(muted, bool):
        from app.services.errors import bad_request

        raise bad_request("muted must be a boolean")
    c = channel_service.set_channel_muted(
        db, channel_id=channel_id, user_id=current_user.id, muted=muted
    )
    return success_response(
        _channel_to_dict(db, c, current_user.id),
        "Channel muted" if muted else "Channel unmuted",
    )


@router.get("/{channel_id}/posts")
@service_route
def list_posts(
    channel_id: int,
    q: str = Query(None, max_length=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    posts = channel_service.list_posts(
        db, channel_id=channel_id, user_id=current_user.id, q=q
    )
    return success_response(
        [_post_to_dict(db, p, current_user.id) for p in reversed(posts)]
    )


@router.post("/{channel_id}/posts")
@service_route
def create_post(
    channel_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner/admin posts — one-way for followers."""
    p = channel_service.create_post(
        db,
        channel_id=channel_id,
        sender_id=current_user.id,
        content=payload.get("content"),
    )
    _notify_channel_update(
        db, channel_service.get_channel(db, channel_id), current_user, p.content, "post"
    )
    return success_response(_post_to_dict(db, p, current_user.id), "Posted to channel")


@router.delete("/{channel_id}/posts/{post_id}")
@service_route
def delete_post(
    channel_id: int,
    post_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Author or owner: delete a channel post."""
    channel_service.delete_post(
        db,
        channel_id=channel_id,
        post_id=post_id,
        actor_id=current_user.id,
    )
    return success_response(None, "Post deleted")


@router.get("/{channel_id}/polls")
@service_route
def list_channel_polls(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    polls = channel_service.list_channel_polls(
        db, channel_id=channel_id, user_id=current_user.id
    )
    return success_response(
        [_channel_poll_to_dict(db, p, current_user.id) for p in polls]
    )


@router.post("/{channel_id}/polls")
@service_route
def create_channel_poll(
    channel_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner/admin creates polls."""
    poll = channel_service.create_channel_poll(
        db,
        channel_id=channel_id,
        owner_id=current_user.id,
        question=payload.get("question"),
        options=payload.get("options", []),
    )
    _notify_channel_update(
        db,
        channel_service.get_channel(db, channel_id),
        current_user,
        f"Poll: {poll.question}",
        "poll",
    )
    return success_response(
        _channel_poll_to_dict(db, poll, current_user.id), "Poll created"
    )


@router.post("/{channel_id}/polls/{poll_id}/vote")
@service_route
def vote_channel_poll(
    channel_id: int,
    poll_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    poll = channel_service.vote_channel_poll(
        db,
        channel_id=channel_id,
        poll_id=poll_id,
        user_id=current_user.id,
        option_ids=payload.get("option_ids", []),
    )
    return success_response(
        _channel_poll_to_dict(db, poll, current_user.id), "Vote recorded"
    )


@router.post("/{channel_id}/polls/{poll_id}/close")
@service_route
def close_channel_poll(
    channel_id: int,
    poll_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    poll = channel_service.close_channel_poll(
        db,
        channel_id=channel_id,
        poll_id=poll_id,
        actor_id=current_user.id,
    )
    return success_response(
        _channel_poll_to_dict(db, poll, current_user.id), "Poll closed"
    )


@router.delete("/{channel_id}/polls/{poll_id}")
@service_route
def delete_channel_poll(
    channel_id: int,
    poll_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    channel_service.delete_channel_poll(
        db,
        channel_id=channel_id,
        poll_id=poll_id,
        actor_id=current_user.id,
    )
    return success_response(None, "Poll deleted")


@router.post("/{channel_id}/posts/{post_id}/reactions")
@service_route
def toggle_post_reaction(
    channel_id: int,
    post_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Toggle one emoji reaction (followers + owner)."""
    res = channel_service.toggle_post_reaction(
        db,
        channel_id=channel_id,
        post_id=post_id,
        user_id=current_user.id,
        emoji=payload.get("emoji"),
    )
    return success_response(res, "Reaction updated")


@router.patch("/{channel_id}/posts/{post_id}")
@service_route
def edit_post(
    channel_id: int,
    post_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Author or owner edits a post; edited_at is shown honestly."""
    p = channel_service.edit_post(
        db,
        channel_id=channel_id,
        post_id=post_id,
        actor_id=current_user.id,
        content=payload.get("content"),
    )
    return success_response(_post_to_dict(db, p, current_user.id), "Post updated")


@router.post("/{channel_id}/posts/{post_id}/pin")
@service_route
def pin_post(
    channel_id: int,
    post_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    pinned = (payload or {}).get("pinned")
    if not isinstance(pinned, bool):
        from app.services.errors import bad_request

        raise bad_request("pinned must be a boolean")
    p = channel_service.set_post_pinned(
        db,
        channel_id=channel_id,
        post_id=post_id,
        actor_id=current_user.id,
        pinned=pinned,
    )
    return success_response(
        _post_to_dict(db, p, current_user.id),
        "Post pinned" if pinned else "Post unpinned",
    )


@router.post("/{channel_id}/posts/{post_id}/forward")
@service_route
def forward_post(
    channel_id: int,
    post_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Forward a post into chosen chats/groups (Phase 23.1).

    The count increments only for conversations a message was actually
    created in; each new message is broadcast live to its members.
    """
    res = channel_service.forward_post(
        db,
        channel_id=channel_id,
        post_id=post_id,
        actor_id=current_user.id,
        conversation_ids=(payload or {}).get("conversation_ids"),
    )
    from app.api.messages import _broadcast_soon

    for row in res.pop("messages", []):
        _broadcast_soon(
            row["conversation_id"],
            {
                "type": "message.new",
                "payload": {
                    "id": row["message_id"],
                    "conversation_id": row["conversation_id"],
                    "sender_id": current_user.id,
                    "sender_username": current_user.username,
                    "sender_display_name": current_user.display_name,
                    "sender_avatar": current_user.avatar_url,
                    "content": row["content"],
                    "message_type": "text",
                    "reply_to_id": None,
                    "is_deleted": False,
                    "is_edited": False,
                    "created_at": row["created_at"],
                    "attachments": [],
                    "reactions": [],
                    "status": "sent",
                },
            },
            member_ids=row["member_ids"],
        )
    return success_response(
        res, f"Forwarded to {len(res['forwarded_to'])} chats"
    )


@router.post("/{channel_id}/read")
@service_route
def mark_channel_read(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = channel_service.mark_read(
        db, channel_id=channel_id, user_id=current_user.id
    )
    return success_response(_channel_to_dict(db, c, current_user.id), "Marked read")


@router.get("/{channel_id}/admins")
@service_route
def list_channel_admins(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return success_response(
        channel_service.list_admins(
            db, channel_id=channel_id, user_id=current_user.id
        )
    )


@router.post("/{channel_id}/admins")
@service_route
def add_channel_admin(
    channel_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    admin = channel_service.add_admin(
        db,
        channel_id=channel_id,
        actor_id=current_user.id,
        username=(payload or {}).get("username"),
    )
    return success_response(admin, "Admin added")


@router.delete("/{channel_id}/admins/{user_id}")
@service_route
def remove_channel_admin(
    channel_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    channel_service.remove_admin(
        db, channel_id=channel_id, actor_id=current_user.id, user_id=user_id
    )
    return success_response(None, "Admin removed")


@router.get("/{channel_id}/insights")
@service_route
def channel_insights(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return success_response(
        channel_service.channel_insights(
            db, channel_id=channel_id, user_id=current_user.id
        )
    )
