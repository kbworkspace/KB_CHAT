from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.poll import Poll, PollOption, PollVote
from app.schemas.common import success_response
from app.websocket.manager import manager

router = APIRouter(prefix="/api", tags=["polls"])

# Phase 27.1: poll images (cover + per-option) are stored URLs rendered by
# every member's browser, so only our own upload paths and the two image
# hosts Kronizen itself produces are accepted — never arbitrary URLs
# (tracking pixels / internal addresses) and never data: URIs (unbounded
# size in a 1000-char column). The server never fetches these URLs.
_ALLOWED_IMAGE_HOSTS = {"image.pollinations.ai", "res.cloudinary.com"}


def _validate_image_url(url):
    """Return the cleaned image URL or raise 400. None/'' -> None."""
    if url is None or url == "":
        return None
    if not isinstance(url, str) or len(url) > 1000:
        raise HTTPException(status_code=400, detail="Invalid poll image")
    url = url.strip()
    if url.startswith("/uploads/") and ".." not in url and "\\" not in url:
        return url
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if (
        parsed.scheme == "https"
        and parsed.hostname in _ALLOWED_IMAGE_HOSTS
        and not parsed.username
        and not parsed.password
    ):
        return url
    raise HTTPException(status_code=400, detail="Invalid poll image")


def _is_member(db: Session, conv_id: int, user_id: int) -> bool:
    return (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
        is not None
    )


def _cleared_polls_before(db: Session, conv_id: int, user_id) -> int:
    if not user_id:
        return 0
    m = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
    )
    return (getattr(m, "cleared_polls_before_id", None) or 0) if m else 0


def _member_ids(db: Session, conv_id: int):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]


def _visible_voters(poll, voter_ids, viewer_id):
    if not getattr(poll, "is_anonymous", False):
        return voter_ids
    return [viewer_id] if viewer_id in voter_ids else []


def _poll_to_dict(db: Session, poll: Poll, viewer_id=None):
    options = (
        db.query(PollOption)
        .filter_by(poll_id=poll.id)
        .order_by(PollOption.position)
        .all()
    )
    total_votes = sum(
        db.query(PollVote).filter_by(poll_option_id=opt.id).count() for opt in options
    )
    creator = (
        db.query(User).filter_by(id=poll.creator_id).first()
        if poll.creator_id
        else None
    )
    return {
        "id": poll.id,
        "conversation_id": poll.conversation_id,
        "creator_id": poll.creator_id,
        "creator_name": creator.display_name if creator else "Unknown",
        "question": poll.question,
        "is_multiple_choice": poll.is_multiple_choice,
        "closes_at": poll.closes_at.isoformat() if poll.closes_at else None,
        "correct_option_id": getattr(poll, "correct_option_id", None),
        "cover_image_url": getattr(poll, "cover_image_url", None),
        "is_anonymous": bool(getattr(poll, "is_anonymous", False)),
        "created_at": poll.created_at.isoformat() if poll.created_at else None,
        "total_votes": total_votes,
        "options": [
            {
                "id": opt.id,
                "text": opt.text,
                "position": opt.position,
                "image_url": getattr(opt, "image_url", None),
                "vote_count": db.query(PollVote)
                .filter_by(poll_option_id=opt.id)
                .count(),
                # Anonymous polls never expose who voted; the viewer only
                # ever sees their own id so "you voted" still works.
                "voter_ids": _visible_voters(
                    poll,
                    [
                        v.user_id
                        for v in db.query(PollVote)
                        .filter_by(poll_option_id=opt.id)
                        .all()
                    ],
                    viewer_id,
                ),
            }
            for opt in options
        ],
    }


@router.post("/conversations/{conv_id}/polls")
def create_poll(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    question = str(payload.get("question") or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question required")
    if len(question) > 500:
        raise HTTPException(status_code=400, detail="Question too long (max 500)")
    raw_options = payload.get("options", [])
    if not isinstance(raw_options, list) or len(raw_options) < 2:
        raise HTTPException(status_code=400, detail="At least 2 options required")
    if len(raw_options) > 10:
        raise HTTPException(status_code=400, detail="Max 10 options")
    # Options arrive as plain strings (legacy) or {text, image_url}
    # (Phase 27.1 AI/uploaded option images).
    options_clean = []
    for item in raw_options:
        if isinstance(item, dict):
            text_val = str(item.get("text") or "").strip()
            image_url = _validate_image_url(item.get("image_url"))
        elif isinstance(item, str):
            text_val, image_url = item.strip(), None
        else:
            raise HTTPException(status_code=400, detail="Invalid option")
        if len(text_val) > 500:
            raise HTTPException(status_code=400, detail="Option too long (max 500)")
        if not text_val and not image_url:
            raise HTTPException(status_code=400, detail="Options cannot be empty")
        options_clean.append((text_val, image_url))
    is_multiple = bool(payload.get("is_multiple_choice", False))
    closes_at = None
    if payload.get("closes_at"):
        try:
            closes_at = datetime.fromisoformat(
                str(payload["closes_at"]).replace("Z", "+00:00")
            )
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid closes_at")
        if closes_at.tzinfo is None:
            closes_at = closes_at.replace(tzinfo=timezone.utc)
        if closes_at <= datetime.now(timezone.utc):
            raise HTTPException(
                status_code=400, detail="Poll deadline must be in the future"
            )
    poll = Poll(
        conversation_id=conv_id,
        creator_id=current_user.id,
        question=question,
        is_multiple_choice=is_multiple,
        closes_at=closes_at,
        cover_image_url=_validate_image_url(payload.get("cover_image_url")),
        is_anonymous=bool(payload.get("is_anonymous", False)),
    )
    db.add(poll)
    db.flush()
    created_opts = []
    for i, (text_val, image_url) in enumerate(options_clean):
        opt = PollOption(
            poll_id=poll.id, text=text_val, position=i, image_url=image_url
        )
        db.add(opt)
        created_opts.append(opt)
    # Quiz mode: correct answer given as its position in the options list.
    try:
        correct_pos = payload.get("correct_position")
        correct_pos = int(correct_pos) if correct_pos is not None else None
    except (TypeError, ValueError):
        correct_pos = None
    if correct_pos is not None and 0 <= correct_pos < len(created_opts):
        db.flush()
        poll.correct_option_id = created_opts[correct_pos].id
    db.commit()
    db.refresh(poll)
    poll_dict = _poll_to_dict(db, poll, viewer_id=current_user.id)
    member_ids = _member_ids(db, conv_id)
    manager.spawn(
        manager.broadcast_to_conversation(
            conv_id,
            # Broadcast is viewer-less so anonymous voter ids never leak.
            {"type": "poll.created", "payload": _poll_to_dict(db, poll)},
            member_ids=member_ids,
        )
    )
    return success_response(poll_dict, "Poll created")


@router.get("/conversations/{conv_id}/polls")
def list_polls(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    return success_response(_batched_polls(db, conv_id, viewer_id=current_user.id))


def _batched_polls(db: Session, conv_id: int, viewer_id=None):
    """All polls for a conversation in a fixed handful of queries."""
    # Phase 31: respect the viewer's clear-chat watermark for polls.
    cleared = _cleared_polls_before(db, conv_id, viewer_id)
    polls = (
        db.query(Poll)
        .filter_by(conversation_id=conv_id)
        .filter(Poll.id > cleared)
        .order_by(desc(Poll.created_at))
        .limit(50)
        .all()
    )
    if not polls:
        # Plain list: callers embed this inside their own response envelope.
        # Returning success_response here once shipped the whole envelope
        # as a "poll", crashing the chat view's poll flow (.map is not
        # a function on an object).
        return []
    # Batch: options, votes, and creators in a fixed handful of queries
    # instead of ~3 per option per poll.
    from collections import defaultdict

    poll_ids = [p.id for p in polls]
    opts_by_poll = defaultdict(list)
    for opt in (
        db.query(PollOption)
        .filter(PollOption.poll_id.in_(poll_ids))
        .order_by(PollOption.position)
        .all()
    ):
        opts_by_poll[opt.poll_id].append(opt)
    opt_ids = [o.id for opts in opts_by_poll.values() for o in opts]
    votes_by_opt = defaultdict(list)
    if opt_ids:
        for v in db.query(PollVote).filter(PollVote.poll_option_id.in_(opt_ids)).all():
            votes_by_opt[v.poll_option_id].append(v.user_id)
    creator_ids = {p.creator_id for p in polls if p.creator_id}
    creators = (
        {u.id: u for u in db.query(User).filter(User.id.in_(creator_ids)).all()}
        if creator_ids
        else {}
    )

    def _opt_dict(poll, opt):
        voters = votes_by_opt.get(opt.id, [])
        return {
            "id": opt.id,
            "text": opt.text,
            "position": opt.position,
            "image_url": getattr(opt, "image_url", None),
            "vote_count": len(voters),
            "voter_ids": _visible_voters(poll, voters, viewer_id),
        }

    def _batched_poll(poll):
        opts = opts_by_poll.get(poll.id, [])
        creator = creators.get(poll.creator_id) if poll.creator_id else None
        return {
            "id": poll.id,
            "conversation_id": poll.conversation_id,
            "creator_id": poll.creator_id,
            "creator_name": creator.display_name if creator else "Unknown",
            "question": poll.question,
            "is_multiple_choice": poll.is_multiple_choice,
            "closes_at": poll.closes_at.isoformat() if poll.closes_at else None,
            "correct_option_id": getattr(poll, "correct_option_id", None),
            "cover_image_url": getattr(poll, "cover_image_url", None),
            "is_anonymous": bool(getattr(poll, "is_anonymous", False)),
            "created_at": poll.created_at.isoformat() if poll.created_at else None,
            "total_votes": sum(len(votes_by_opt.get(o.id, [])) for o in opts),
            "options": [_opt_dict(poll, o) for o in opts],
        }

    return [_batched_poll(p) for p in polls]


@router.post("/polls/{poll_id}/vote")
def vote_poll(
    poll_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    poll = db.query(Poll).filter_by(id=poll_id).first()
    if not poll:
        raise HTTPException(status_code=404, detail="Poll not found")
    if not _is_member(db, poll.conversation_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if poll.id <= _cleared_polls_before(db, poll.conversation_id, current_user.id):
        # Cleared for this user: stale UI must not resurrect it by voting.
        raise HTTPException(status_code=404, detail="Poll not found")
    if poll.closes_at and poll.closes_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="Poll is closed")
    option_ids = payload.get("option_ids", [])
    if not option_ids:
        raise HTTPException(status_code=400, detail="Option required")
    if not poll.is_multiple_choice and len(option_ids) > 1:
        raise HTTPException(status_code=400, detail="Single choice only")
    # remove previous votes if single choice
    if not poll.is_multiple_choice:
        for opt in db.query(PollOption).filter_by(poll_id=poll.id).all():
            db.query(PollVote).filter_by(
                poll_option_id=opt.id, user_id=current_user.id
            ).delete()
    for oid in option_ids:
        opt = db.query(PollOption).filter_by(id=oid, poll_id=poll_id).first()
        if not opt:
            continue
        existing = (
            db.query(PollVote)
            .filter_by(poll_option_id=oid, user_id=current_user.id)
            .first()
        )
        if not existing:
            db.add(PollVote(poll_option_id=oid, user_id=current_user.id))
    db.commit()
    poll_dict = _poll_to_dict(db, poll, viewer_id=current_user.id)
    member_ids = _member_ids(db, poll.conversation_id)
    manager.spawn(
        manager.broadcast_to_conversation(
            poll.conversation_id,
            # Broadcast is viewer-less so anonymous voter ids never leak.
            {"type": "poll.updated", "payload": _poll_to_dict(db, poll)},
            member_ids=member_ids,
        )
    )
    return success_response(poll_dict, "Vote recorded")


@router.delete("/polls/{poll_id}")
def delete_poll(
    poll_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    poll = db.query(Poll).filter_by(id=poll_id).first()
    if not poll:
        raise HTTPException(status_code=404, detail="Poll not found")
    if poll.creator_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only creator can delete")
    conv_id = poll.conversation_id
    db.delete(poll)
    db.commit()
    member_ids = _member_ids(db, conv_id)
    manager.spawn(
        manager.broadcast_to_conversation(
            conv_id,
            {
                "type": "poll.deleted",
                "payload": {"id": poll_id, "conversation_id": conv_id},
            },
            member_ids=member_ids,
        )
    )
    return success_response(None, "Poll deleted")


@router.post("/polls/{poll_id}/close")
def close_poll(
    poll_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from datetime import datetime, timezone

    poll = db.query(Poll).filter_by(id=poll_id).first()
    if not poll:
        raise HTTPException(status_code=404, detail="Poll not found")
    if poll.creator_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only creator can close")
    poll.closes_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(poll)
    member_ids = _member_ids(db, poll.conversation_id)
    manager.spawn(
        manager.broadcast_to_conversation(
            poll.conversation_id,
            {
                "type": "poll.updated",
                "payload": _poll_to_dict(db, poll),  # broadcast: no viewer
            },
            member_ids=member_ids,
        )
    )
    return success_response(
        _poll_to_dict(db, poll, viewer_id=current_user.id), "Poll closed"
    )
