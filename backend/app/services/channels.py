"""Channel business rules (Wave 1).

Self-contained domain: owner/follower gates, name/description validation,
idempotent follow. Routes validate request *shape* and format responses with
the ``_channel_to_dict`` / ``_post_to_dict`` presenters (which stay in
``api/channels.py``); this module owns the *decisions* and mutations.
Status codes and messages are byte-identical to the pre-Wave-1 handlers.
"""

from sqlalchemy.orm import Session

from app.models.channel import (
    Channel,
    ChannelAdmin,
    ChannelFollow,
    ChannelPost,
    ChannelPostReaction,
    ChannelPoll,
    ChannelPollOption,
    ChannelPollVote,
)
from app.services.errors import MISSING, bad_request, forbidden, not_found
from app.database.search import text_search_condition


def is_admin(db: Session, c: Channel, user_id: int) -> bool:
    return (
        db.query(ChannelAdmin)
        .filter_by(channel_id=c.id, user_id=user_id)
        .first()
        is not None
    )


def can_post(db: Session, c: Channel, user_id: int) -> bool:
    """Owner or appointed admin may post/poll/pin (Phase 23)."""
    return c.owner_id == user_id or is_admin(db, c, user_id)


def _require_poster(db: Session, c: Channel, actor_id: int, action: str) -> None:
    if not can_post(db, c, actor_id):
        raise forbidden(f"Only the owner or an admin can {action}")


def get_channel(db: Session, channel_id: int) -> Channel:
    c = db.query(Channel).filter_by(id=channel_id).first()
    if not c:
        raise not_found("Channel not found")
    return c


def require_reader(db: Session, c: Channel, user_id: int) -> None:
    """Owner or follower may read the feed; anyone may discover channels."""
    if c.owner_id == user_id or is_admin(db, c, user_id):
        return
    followed = (
        db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).first()
    )
    if not followed:
        raise forbidden("Follow this channel first")


def _require_owner(c: Channel, actor_id: int, action: str) -> None:
    if c.owner_id != actor_id:
        raise forbidden(f"Only the owner can {action}")


def list_channels(db: Session, limit: int = 200) -> list:
    return db.query(Channel).order_by(Channel.id.desc()).limit(limit).all()


def create_channel(
    db: Session,
    *,
    owner_id: int,
    name: str,
    description=None,
    avatar_url=None,
    icon=None,
    cover_theme=None,
    cover_url=None,
    category=None,
    avatar_theme=None,
) -> Channel:
    clean = (name or "").strip()
    if not clean:
        raise bad_request("Channel name required")
    c = Channel(
        owner_id=owner_id,
        name=clean[:100],
        description=(description or "").strip() or None,
        avatar_url=(str(avatar_url).strip()[:500] or None) if avatar_url else None,
        icon=(str(icon).strip()[:16] or None) if icon else None,
        cover_theme=(str(cover_theme).strip()[:50] or None) if cover_theme else None,
        cover_url=(str(cover_url).strip()[:500] or None) if cover_url else None,
        category=(str(category).strip().lower()[:30] or None) if category else None,
        avatar_theme=(str(avatar_theme).strip()[:50] or None) if avatar_theme else None,
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return c


def update_channel(
    db: Session,
    *,
    channel_id: int,
    actor_id: int,
    name=MISSING,
    description=MISSING,
    avatar_url=MISSING,
    icon=MISSING,
    cover_theme=MISSING,
    cover_url=MISSING,
    category=MISSING,
    avatar_theme=MISSING,
) -> Channel:
    c = get_channel(db, channel_id)
    _require_owner(c, actor_id, "edit")
    if name is not MISSING:
        clean = str(name or "").strip()
        if not clean:
            raise bad_request("Channel name required")
        c.name = clean[:100]
    if description is not MISSING:
        desc = description
        c.description = str(desc).strip() or None if desc else None
    if avatar_url is not MISSING:
        c.avatar_url = str(avatar_url).strip()[:500] or None if avatar_url else None
    if icon is not MISSING:
        c.icon = str(icon).strip()[:16] or None if icon else None
    if cover_theme is not MISSING:
        c.cover_theme = str(cover_theme).strip()[:50] or None if cover_theme else None
    if cover_url is not MISSING:
        c.cover_url = str(cover_url).strip()[:500] or None if cover_url else None
    if category is not MISSING:
        c.category = str(category).strip().lower()[:30] or None if category else None
    if avatar_theme is not MISSING:
        c.avatar_theme = (
            str(avatar_theme).strip()[:50] or None if avatar_theme else None
        )
    db.commit()
    db.refresh(c)
    return c


def delete_channel(db: Session, *, channel_id: int, actor_id: int) -> None:
    c = get_channel(db, channel_id)
    _require_owner(c, actor_id, "delete")
    post_ids = [r[0] for r in db.query(ChannelPost.id).filter_by(channel_id=c.id).all()]
    if post_ids:
        db.query(ChannelPostReaction).filter(
            ChannelPostReaction.post_id.in_(post_ids)
        ).delete(synchronize_session=False)
    poll_ids = [r[0] for r in db.query(ChannelPoll.id).filter_by(channel_id=c.id).all()]
    if poll_ids:
        opt_ids = [
            r[0]
            for r in db.query(ChannelPollOption.id)
            .filter(ChannelPollOption.poll_id.in_(poll_ids))
            .all()
        ]
        if opt_ids:
            db.query(ChannelPollVote).filter(
                ChannelPollVote.poll_option_id.in_(opt_ids)
            ).delete(synchronize_session=False)
            db.query(ChannelPollOption).filter(
                ChannelPollOption.poll_id.in_(poll_ids)
            ).delete(synchronize_session=False)
        db.query(ChannelPoll).filter_by(channel_id=c.id).delete()
    db.query(ChannelPost).filter_by(channel_id=c.id).delete()
    db.query(ChannelFollow).filter_by(channel_id=c.id).delete()
    db.query(ChannelAdmin).filter_by(channel_id=c.id).delete()
    db.delete(c)
    db.commit()


def follow_channel(db: Session, *, channel_id: int, user_id: int) -> Channel:
    c = get_channel(db, channel_id)
    exists = db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).first()
    if not exists:
        latest = (
            db.query(ChannelPost.id)
            .filter_by(channel_id=c.id)
            .order_by(ChannelPost.id.desc())
            .first()
        )
        db.add(
            ChannelFollow(
                channel_id=c.id,
                user_id=user_id,
                last_read_post_id=latest[0] if latest else 0,
            )
        )
        db.commit()
    db.refresh(c)
    return c


def unfollow_channel(db: Session, *, channel_id: int, user_id: int) -> Channel:
    c = get_channel(db, channel_id)
    db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).delete()
    db.commit()
    db.refresh(c)
    return c


def set_channel_muted(
    db: Session, *, channel_id: int, user_id: int, muted: bool
) -> Channel:
    """Mute/unmute a channel for one follower. Follower-only: the owner
    (who need not follow their own channel) and non-followers get 403."""
    c = get_channel(db, channel_id)
    follow = (
        db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).first()
    )
    if not follow:
        raise forbidden("Follow this channel first")
    follow.is_muted = bool(muted)
    db.commit()
    db.refresh(c)
    return c


def list_posts(db: Session, *, channel_id: int, user_id: int, q=None) -> list:
    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    query = db.query(ChannelPost).filter_by(channel_id=c.id)
    clean_q = str(q or "").strip()
    if clean_q:
        query = query.filter(text_search_condition(db, [ChannelPost.content], clean_q[:200]))
    return query.order_by(ChannelPost.id.desc()).limit(100).all()


def unread_count(db: Session, c: Channel, user_id: int) -> int:
    """New posts since this follower last opened the channel.

    Legacy follows (NULL baseline) read as caught up; owner/admins
    never badge their own channel.
    """
    if c.owner_id == user_id or is_admin(db, c, user_id):
        return 0
    follow = (
        db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).first()
    )
    if not follow or follow.last_read_post_id is None:
        return 0
    return (
        db.query(ChannelPost)
        .filter(
            ChannelPost.channel_id == c.id,
            ChannelPost.id > follow.last_read_post_id,
        )
        .count()
    )


def mark_read(db: Session, *, channel_id: int, user_id: int) -> Channel:
    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    follow = (
        db.query(ChannelFollow).filter_by(channel_id=c.id, user_id=user_id).first()
    )
    if follow:
        latest = (
            db.query(ChannelPost.id)
            .filter_by(channel_id=c.id)
            .order_by(ChannelPost.id.desc())
            .first()
        )
        follow.last_read_post_id = latest[0] if latest else 0
        db.commit()
    db.refresh(c)
    return c


def create_post(db: Session, *, channel_id: int, sender_id: int, content: str):
    """Owner/admin posts — channels stay one-way for followers."""
    c = get_channel(db, channel_id)
    _require_poster(db, c, sender_id, "post")
    clean = (content or "").strip()
    if not clean:
        raise bad_request("Post text required")
    if len(clean) > 2000:
        raise bad_request("Post too long")
    p = ChannelPost(
        channel_id=c.id,
        sender_id=sender_id,
        content=clean,
        message_type="text",
    )
    db.add(p)
    db.commit()
    db.refresh(p)
    return p


def _get_post(db: Session, c: Channel, post_id: int) -> ChannelPost:
    p = db.query(ChannelPost).filter_by(id=post_id, channel_id=c.id).first()
    if not p:
        raise not_found("Post not found")
    return p


def _require_post_manager(c: Channel, p: ChannelPost, actor_id: int, action: str):
    """The post's author, or the channel owner, manages a post."""
    if actor_id != c.owner_id and actor_id != p.sender_id:
        raise forbidden(f"Only the author or the owner can {action}")


def edit_post(
    db: Session, *, channel_id: int, post_id: int, actor_id: int, content: str
) -> ChannelPost:
    from datetime import datetime, timezone

    c = get_channel(db, channel_id)
    p = _get_post(db, c, post_id)
    _require_post_manager(c, p, actor_id, "edit this post")
    clean = (content or "").strip()
    if not clean:
        raise bad_request("Post text required")
    if len(clean) > 2000:
        raise bad_request("Post too long")
    p.content = clean
    p.edited_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(p)
    return p


def set_post_pinned(
    db: Session, *, channel_id: int, post_id: int, actor_id: int, pinned: bool
) -> ChannelPost:
    c = get_channel(db, channel_id)
    _require_poster(db, c, actor_id, "pin posts in this channel")
    p = _get_post(db, c, post_id)
    p.is_pinned = bool(pinned)
    db.commit()
    db.refresh(p)
    return p


def delete_post(db: Session, *, channel_id: int, post_id: int, actor_id: int) -> None:
    """Author or owner deletes a post."""
    c = get_channel(db, channel_id)
    p = _get_post(db, c, post_id)
    _require_post_manager(c, p, actor_id, "delete this post")
    # Explicit cleanup alongside FK cascade (SQLite ignores ON DELETE CASCADE).
    db.query(ChannelPostReaction).filter_by(post_id=p.id).delete()
    db.delete(p)
    db.commit()


def post_reaction_summary(db: Session, *, post_id: int, user_id: int) -> list:
    """Aggregated reactions for one post: [{emoji, count, mine}]."""
    rows = db.query(ChannelPostReaction).filter_by(post_id=post_id).all()
    by_emoji: dict = {}
    for r in rows:
        e = by_emoji.setdefault(r.emoji, {"emoji": r.emoji, "count": 0, "mine": False})
        e["count"] += 1
        if r.user_id == user_id:
            e["mine"] = True
    return sorted(by_emoji.values(), key=lambda x: -x["count"])


def toggle_post_reaction(
    db: Session, *, channel_id: int, post_id: int, user_id: int, emoji: str
) -> dict:
    """Followers (and owner) toggle one emoji reaction per tap."""
    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    p = db.query(ChannelPost).filter_by(id=post_id, channel_id=c.id).first()
    if not p:
        raise not_found("Post not found")
    clean = str(emoji or "").strip()[:16]
    if not clean:
        raise bad_request("Emoji required")
    existing = (
        db.query(ChannelPostReaction)
        .filter_by(post_id=p.id, user_id=user_id, emoji=clean)
        .first()
    )
    if existing:
        db.delete(existing)
        db.commit()
        reacted = False
    else:
        db.add(ChannelPostReaction(post_id=p.id, user_id=user_id, emoji=clean))
        db.commit()
        reacted = True
    return {
        "post_id": p.id,
        "reacted": reacted,
        "reactions": post_reaction_summary(db, post_id=p.id, user_id=user_id),
    }


MAX_FORWARD_TARGETS = 20


def forward_post(
    db: Session,
    *,
    channel_id: int,
    post_id: int,
    actor_id: int,
    conversation_ids,
) -> dict:
    """Forward a channel post into chats/groups the actor belongs to.

    Phase 23.1: the forward pill count is real — it increments once per
    conversation a message was actually created in, and only then.
    Readers only (owner/admin/follower); targets the actor is not a
    member of are skipped, and if none are usable nothing is created
    and the count does not move. The forwarded message carries an
    honest "Forwarded from <channel>" label; media URLs stay in the
    content so the chat renders/links them as usual.
    """
    from datetime import datetime, timezone

    from app.models.conversation import Conversation, ConversationMember
    from app.models.message import Message

    c = get_channel(db, channel_id)
    require_reader(db, c, actor_id)
    p = _get_post(db, c, post_id)
    if not isinstance(conversation_ids, (list, tuple)) or not conversation_ids:
        raise bad_request("Choose at least one chat")
    targets = []
    for raw in conversation_ids:
        if isinstance(raw, bool) or not isinstance(raw, int):
            raise bad_request("Invalid chat")
        if raw not in targets:
            targets.append(raw)
    if len(targets) > MAX_FORWARD_TARGETS:
        raise bad_request(f"Forward to at most {MAX_FORWARD_TARGETS} chats at once")
    label = " ".join(str(c.name or "Channel").split())[:100]
    content = f"↪ Forwarded from {label}\n\n{p.content}"
    created = []
    for cid in targets:
        member = (
            db.query(ConversationMember)
            .filter_by(conversation_id=cid, user_id=actor_id)
            .first()
        )
        if not member:
            continue
        msg = Message(
            conversation_id=cid,
            sender_id=actor_id,
            content=content,
            message_type="text",
        )
        db.add(msg)
        db.flush()
        conv = db.query(Conversation).filter_by(id=cid).first()
        if conv:
            conv.updated_at = datetime.now(timezone.utc)
        member_ids = [
            m.user_id
            for m in db.query(ConversationMember).filter_by(conversation_id=cid).all()
        ]
        created.append(
            {
                "message_id": msg.id,
                "conversation_id": cid,
                "content": content,
                "created_at": msg.created_at.isoformat() if msg.created_at else None,
                "member_ids": member_ids,
            }
        )
    if not created:
        db.rollback()
        raise forbidden("Choose a chat you are in")
    p.forward_count = (p.forward_count or 0) + len(created)
    db.commit()
    return {
        "post_id": p.id,
        "forwarded_to": [row["conversation_id"] for row in created],
        "forward_count": p.forward_count,
        "messages": created,
    }


def _get_channel_poll(db: Session, channel_id: int, poll_id: int) -> ChannelPoll:
    poll = db.query(ChannelPoll).filter_by(id=poll_id, channel_id=channel_id).first()
    if not poll:
        raise not_found("Poll not found")
    return poll


def create_channel_poll(
    db: Session, *, channel_id: int, owner_id: int, question: str, options: list
) -> ChannelPoll:
    """Owner/admin creates polls."""
    c = get_channel(db, channel_id)
    _require_poster(db, c, owner_id, "create polls in this channel")
    clean_q = str(question or "").strip()
    if not clean_q:
        raise bad_request("Question required")
    clean_opts = [str(o or "").strip()[:200] for o in (options or [])]
    clean_opts = [o for o in clean_opts if o][:8]
    if len(clean_opts) < 2:
        raise bad_request("At least 2 options required")
    poll = ChannelPoll(channel_id=c.id, creator_id=owner_id, question=clean_q[:500])
    db.add(poll)
    db.flush()
    for i, text_val in enumerate(clean_opts):
        db.add(ChannelPollOption(poll_id=poll.id, text=text_val, position=i))
    db.commit()
    db.refresh(poll)
    return poll


def list_channel_polls(db: Session, *, channel_id: int, user_id: int) -> list:
    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    return (
        db.query(ChannelPoll)
        .filter_by(channel_id=c.id)
        .order_by(ChannelPoll.id.desc())
        .limit(50)
        .all()
    )


def vote_channel_poll(
    db: Session, *, channel_id: int, poll_id: int, user_id: int, option_ids: list
) -> ChannelPoll:
    """Single-choice: voting replaces the voter's previous choice."""
    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    poll = _get_channel_poll(db, c.id, poll_id)
    if poll.closes_at is not None:
        raise bad_request("Poll is closed")
    opts = (
        db.query(ChannelPollOption)
        .filter_by(poll_id=poll.id)
        .order_by(ChannelPollOption.position)
        .all()
    )
    want = [o for o in opts if o.id in set(option_ids or [])]
    if not want:
        raise bad_request("Option required")
    # Single choice — clear previous votes first.
    for o in opts:
        db.query(ChannelPollVote).filter_by(
            poll_option_id=o.id, user_id=user_id
        ).delete()
    chosen = want[0]
    db.add(ChannelPollVote(poll_option_id=chosen.id, user_id=user_id))
    db.commit()
    db.refresh(poll)
    return poll


def close_channel_poll(
    db: Session, *, channel_id: int, poll_id: int, actor_id: int
) -> ChannelPoll:
    from datetime import datetime, timezone

    c = get_channel(db, channel_id)
    poll = _get_channel_poll(db, c.id, poll_id)
    if actor_id != c.owner_id and actor_id != poll.creator_id:
        raise forbidden("Only the poll creator or the owner can close this poll")
    poll.closes_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(poll)
    return poll


def delete_channel_poll(
    db: Session, *, channel_id: int, poll_id: int, actor_id: int
) -> None:
    c = get_channel(db, channel_id)
    poll = _get_channel_poll(db, c.id, poll_id)
    if actor_id != c.owner_id and actor_id != poll.creator_id:
        raise forbidden("Only the poll creator or the owner can delete this poll")
    opt_ids = [
        o.id for o in db.query(ChannelPollOption).filter_by(poll_id=poll.id).all()
    ]
    if opt_ids:
        db.query(ChannelPollVote).filter(
            ChannelPollVote.poll_option_id.in_(opt_ids)
        ).delete(synchronize_session=False)
        db.query(ChannelPollOption).filter_by(poll_id=poll.id).delete()
    db.delete(poll)
    db.commit()


def list_admins(db: Session, *, channel_id: int, user_id: int) -> list:
    """Readers may see who can post; transparency over secrecy."""
    from app.models.user import User

    c = get_channel(db, channel_id)
    require_reader(db, c, user_id)
    rows = (
        db.query(ChannelAdmin)
        .filter_by(channel_id=c.id)
        .order_by(ChannelAdmin.id)
        .all()
    )
    out = []
    for row in rows:
        u = db.query(User).filter_by(id=row.user_id).first()
        if u:
            out.append(
                {
                    "user_id": u.id,
                    "username": u.username,
                    "display_name": u.display_name,
                    "avatar_url": u.avatar_url,
                }
            )
    return out


def add_admin(db: Session, *, channel_id: int, actor_id: int, username: str) -> dict:
    from app.models.user import User

    c = get_channel(db, channel_id)
    _require_owner(c, actor_id, "manage admins")
    clean = str(username or "").strip().lstrip("@")
    if not clean:
        raise bad_request("Username required")
    target = db.query(User).filter(User.username.ilike(clean)).first()
    if not target:
        raise not_found("No user with that username")
    if target.id == c.owner_id:
        raise bad_request("The owner is already in charge")
    if is_admin(db, c, target.id):
        raise bad_request("Already an admin")
    db.add(ChannelAdmin(channel_id=c.id, user_id=target.id))
    db.commit()
    return {
        "user_id": target.id,
        "username": target.username,
        "display_name": target.display_name,
        "avatar_url": target.avatar_url,
    }


def remove_admin(db: Session, *, channel_id: int, actor_id: int, user_id: int) -> None:
    c = get_channel(db, channel_id)
    _require_owner(c, actor_id, "manage admins")
    row = (
        db.query(ChannelAdmin).filter_by(channel_id=c.id, user_id=user_id).first()
    )
    if not row:
        raise not_found("Admin not found")
    db.delete(row)
    db.commit()


def channel_insights(db: Session, *, channel_id: int, user_id: int) -> dict:
    """Real counts only — no views exist, so none are reported."""
    from datetime import datetime, timedelta, timezone

    c = get_channel(db, channel_id)
    if not can_post(db, c, user_id):
        raise forbidden("Only the owner or an admin can see insights")
    since = datetime.now(timezone.utc) - timedelta(days=7)
    post_ids = [r[0] for r in db.query(ChannelPost.id).filter_by(channel_id=c.id).all()]
    poll_ids = [r[0] for r in db.query(ChannelPoll.id).filter_by(channel_id=c.id).all()]
    reactions = (
        db.query(ChannelPostReaction)
        .filter(ChannelPostReaction.post_id.in_(post_ids))
        .count()
        if post_ids
        else 0
    )
    opt_ids = (
        [
            r[0]
            for r in db.query(ChannelPollOption.id)
            .filter(ChannelPollOption.poll_id.in_(poll_ids))
            .all()
        ]
        if poll_ids
        else []
    )
    poll_votes = (
        db.query(ChannelPollVote)
        .filter(ChannelPollVote.poll_option_id.in_(opt_ids))
        .count()
        if opt_ids
        else 0
    )
    top_post = None
    if post_ids:
        counts = {}
        for r in (
            db.query(ChannelPostReaction)
            .filter(ChannelPostReaction.post_id.in_(post_ids))
            .all()
        ):
            counts[r.post_id] = counts.get(r.post_id, 0) + 1
        if counts:
            best_id, best_n = max(counts.items(), key=lambda kv: kv[1])
            best = db.query(ChannelPost).filter_by(id=best_id).first()
            if best:
                top_post = {
                    "post_id": best.id,
                    "snippet": best.content[:140],
                    "reactions": best_n,
                }
    return {
        "followers": db.query(ChannelFollow).filter_by(channel_id=c.id).count(),
        "new_followers_7d": db.query(ChannelFollow)
        .filter(ChannelFollow.channel_id == c.id, ChannelFollow.created_at >= since)
        .count(),
        "posts": len(post_ids),
        "posts_7d": db.query(ChannelPost)
        .filter(ChannelPost.channel_id == c.id, ChannelPost.created_at >= since)
        .count(),
        "polls": len(poll_ids),
        "poll_votes": poll_votes,
        "reactions": reactions,
        "forwards": sum(
            (row[0] or 0)
            for row in db.query(ChannelPost.forward_count)
            .filter_by(channel_id=c.id)
            .all()
        ),
        "admins": db.query(ChannelAdmin).filter_by(channel_id=c.id).count(),
        "top_post": top_post,
    }


def notification_targets(db: Session, c: Channel, sender_id: int) -> list:
    """Followers (unmuted) + admins, each once, except the sender."""
    targets = {
        r[0]
        for r in db.query(ChannelFollow.user_id)
        .filter(
            ChannelFollow.channel_id == c.id,
            (ChannelFollow.is_muted.is_(None)) | (ChannelFollow.is_muted.is_(False)),
        )
        .all()
    }
    targets |= {
        r[0]
        for r in db.query(ChannelAdmin.user_id).filter_by(channel_id=c.id).all()
    }
    if c.owner_id:
        targets.add(c.owner_id)
    targets.discard(sender_id)
    return sorted(targets)
