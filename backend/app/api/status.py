from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from sqlalchemy.orm import Session
from sqlalchemy import and_, desc, or_
from datetime import datetime, timezone, timedelta
from typing import Optional
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.status import (
    PaperPlane,
    Status,
    StatusCloseFriend,
    StatusMute,
    StatusReaction,
    StatusViewer,
)
from app.schemas.common import success_response
import os
import uuid

router = APIRouter(prefix="/api/status", tags=["status"])

# Phase 25 constants: reaction whitelist mirrors the viewer's quick row.
STATUS_REACTION_EMOJIS = ("❤️", "😂", "😮", "👏", "🔥", "😢", "🙏")
STATUS_FONT_STYLES = ("classic", "bold", "serif", "mono")
STATUS_PRIVACIES = ("contacts", "selected", "close_friends", "nobody")

# ── Phase 41: Morning Feather prompts ───────────────────────────────
# One shared prompt per day, deterministic by date (same for everyone,
# no per-user tracking): index = date.toordinal() % len. English only.
FEATHER_PROMPTS = (
    ("small-joy", "One small thing that made you smile recently?"),
    ("today-hope", "What is one thing you hope happens today?"),
    ("grateful", "Who are you grateful for this morning, and why?"),
    ("song", "Which song is living in your head right now?"),
    ("learn", "What is one thing you want to learn this week?"),
    ("kindness", "A kind thing someone did for you that you still remember?"),
    ("morning-drink", "Tea, coffee, or something else to start your day?"),
    ("proud", "One small thing you did lately that you are proud of?"),
    ("place", "A place you would love to visit one day?"),
    ("weather-mood", "If your mood today was weather, what would it be?"),
    ("friend-memory", "A favourite memory with a friend?"),
    ("one-word", "Describe your week so far in one word."),
    ("tomorrow-self", "One kind sentence for your tomorrow self?"),
    ("breakfast", "What did (or will) you have for breakfast today?"),
)
FEATHER_PROMPTS_BY_ID = {p[0]: p for p in FEATHER_PROMPTS}
# Paper Plane abuse guard: generous for kind notes, stops spam folds.
PLANE_DAILY_LIMIT = 10
PLANE_PER_RECIPIENT_DAILY_LIMIT = 3
PLANE_THANK_EMOJIS = ("❤️", "🙏", "😊", "👏")


def feather_prompt_for_date(day):
    pid, en = FEATHER_PROMPTS[day.toordinal() % len(FEATHER_PROMPTS)]
    return {"prompt_id": pid, "date": day.isoformat(), "prompt_en": en}


def _clean_link(raw):
    """Only http(s) link stickers; anything else is dropped, never stored."""
    url = (raw or "").strip()
    if not url:
        return None
    if len(url) > 500 or not (url.startswith("https://") or url.startswith("http://")):
        raise HTTPException(status_code=400, detail="Link must start with http:// or https://")
    return url


def _clean_font(raw):
    return raw if raw in STATUS_FONT_STYLES else None


def _close_friend_ids(db: Session, user_id: int) -> list:
    return [
        r[0]
        for r in db.query(StatusCloseFriend.friend_id)
        .filter_by(user_id=user_id)
        .order_by(StatusCloseFriend.id)
        .all()
    ]


def _resolve_audience(db, current_user, privacy, allowed_ids):
    """Return (privacy, allowed snapshot). Close Friends snapshots the
    saved list at post time, so later list edits never widen an old post."""
    # Phase 48: fail closed — an unknown privacy must never widen to
    # "contacts", and "selected" with nobody picked is a client error,
    # not a silently nobody-visible post.
    if privacy not in STATUS_PRIVACIES:
        raise HTTPException(status_code=400, detail="Invalid status privacy")
    if privacy == "selected":
        ids = _parse_allowed_ids(allowed_ids)
        if not ids:
            raise HTTPException(
                status_code=400,
                detail="Pick at least one person for a selected audience.",
            )
        return privacy, ids
    if privacy == "close_friends":
        ids = _close_friend_ids(db, current_user.id)
        if not ids:
            raise HTTPException(
                status_code=400,
                detail="Your Close Friends list is empty. Add people first.",
            )
        return privacy, ids
    return privacy, []


def _notify_status_users(db, target_ids, event_type, payload, title, body):
    """WS + offline push, mirroring channel-post notifications (Phase 23)."""
    targets = [uid for uid in dict.fromkeys(target_ids) if uid]
    if not targets:
        return 0
    try:
        from app.api.messages import _broadcast_soon

        _broadcast_soon(0, {"type": event_type, "payload": payload}, member_ids=targets)
    except Exception:
        pass
    try:
        from app.websocket.manager import manager

        offline = [uid for uid in targets if not manager.is_online(uid)]
    except Exception:
        offline = targets
    if offline:
        data = {"type": event_type.replace(".", "_"), **{k: v for k, v in payload.items() if isinstance(v, (int, str))}}

        async def _push():
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_user_tokens

            pdb = SessionLocal()
            try:
                for uid in offline:
                    await notify_user_tokens(pdb, uid, title[:120], body[:140], data=data, category="status")
            except Exception as e:
                print(f"[status] push failed: {e}")
            finally:
                pdb.close()

        try:
            from app.websocket.manager import manager

            manager.spawn(_push())
        except Exception:
            pass
    return len(targets)


def _blocked_ids(db, user_id: int) -> set:
    """Everyone in a block relationship with user_id, either direction."""
    from app.models.user import BlockedUser

    rows = (
        db.query(BlockedUser.blocker_id, BlockedUser.blocked_id)
        .filter(
            (BlockedUser.blocker_id == user_id)
            | (BlockedUser.blocked_id == user_id)
        )
        .all()
    )
    return {b if a == user_id else a for a, b in rows}


def _notify_mentions(db, s: Status, author):
    """Notify mentioned people who can actually see this status."""
    mentioned = [uid for uid in (s.mentioned_user_ids or []) if uid != author.id]
    if not mentioned:
        return
    author_contacts = _contact_ids(db, author.id)
    # can_view checks the *viewer's* contacts for the author; conversation
    # sharing is symmetric, so the author's contact set answers it.
    blocked = _blocked_ids(db, author.id)
    visible = [
        uid
        for uid in mentioned
        if uid not in blocked
        and can_view_status(
            s, uid, author_contacts | {author.id} if uid in author_contacts else set()
        )
    ]
    name = author.display_name or author.username
    _notify_status_users(
        db,
        visible,
        "status.mention",
        {"status_id": s.id, "author_id": author.id, "author_display_name": name},
        f"{name} mentioned you",
        "You were mentioned in a status",
    )



def _now_aware():
    return datetime.now(timezone.utc)


def _make_aware(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def is_expired(s: Status):
    now = _now_aware()
    exp = _make_aware(s.expires_at)
    created = _make_aware(s.created_at)
    if exp and exp < now:
        return True
    if created and (now - created) > timedelta(hours=24):
        return True
    return False


def _parse_allowed_ids(raw) -> list:
    """Parse the allowed-ids form field (JSON list or comma string)."""
    if not raw:
        return []
    import json as _json

    try:
        if isinstance(raw, (list, tuple)):
            vals = list(raw)
        elif isinstance(raw, str) and raw.strip().startswith("["):
            vals = _json.loads(raw)
        else:
            vals = str(raw).split(",")
        out = []
        for v in vals:
            try:
                out.append(int(v))
            except (TypeError, ValueError):
                continue
        return out
    except Exception:
        return []


STATUS_MENTION_LIMIT = 10


def _clean_mentioned_ids(raw, author_id: int) -> list:
    """Dedupe (order kept), drop self-mentions, cap at the limit."""
    out = []
    for uid in _parse_allowed_ids(raw):
        if uid != author_id and uid not in out:
            out.append(uid)
        if len(out) >= STATUS_MENTION_LIMIT:
            break
    return out


def _contact_ids(db: Session, user_id: int) -> set:
    """All users sharing at least one conversation with the viewer."""
    from app.models.conversation import ConversationMember

    # Phase 42: one self-join instead of loading my conversation ids
    # then a second IN query over them.
    from sqlalchemy.orm import aliased

    mine = aliased(ConversationMember)
    rows = (
        db.query(ConversationMember.user_id)
        .join(mine, mine.conversation_id == ConversationMember.conversation_id)
        .filter(
            mine.user_id == user_id,
            ConversationMember.user_id != user_id,
        )
        .distinct()
        .all()
    )
    return {r[0] for r in rows}


def can_view_status(
    s: Status, viewer_id: int, viewer_contacts: set, blocked_ids: set = None
) -> bool:
    """Enforce the privacy options. Owner always sees own statuses.
    Phase 48: a block in either direction hides the status, and an
    unknown stored privacy fails closed (nobody), never to contacts."""
    if s.user_id == viewer_id:
        return True
    if blocked_ids and s.user_id in blocked_ids:
        return False
    if s.privacy == "nobody":
        return False
    if s.privacy in ("selected", "close_friends"):
        return viewer_id in (s.allowed_user_ids or [])
    if s.privacy == "contacts":
        return s.user_id in viewer_contacts
    return False


def statuses_to_dict(
    rows: list, db: Session, current_user_id: int, include_viewers=False
) -> list:
    """Batched status serialization (Wave 4D).

    `status_to_dict` below issued up to 2+N_viewer queries PER status
    (author lookup, viewed check, lazy viewers + per-viewer user). This
    collects IDs first and serves everything from 3 fixed queries, then
    runs the byte-identical shaping logic per row. Order = input order.
    """
    rows = list(rows)
    if not rows:
        return []
    user_ids = {s.user_id for s in rows if s.user_id is not None}
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    sids = [s.id for s in rows]
    # Phase 42: without include_viewers the only viewer/reaction facts
    # shaped are "viewed by me", my reaction, and owner-only counts for
    # MY statuses — loading every viewer/reaction row of every status
    # (400 rows for 20 statuses in measurement) was pure transfer.
    # Restrict both queries to rows that can affect the output; the
    # include_viewers path keeps the full load.
    own_ids = [s.id for s in rows if s.user_id == current_user_id]
    viewer_q = db.query(StatusViewer).filter(StatusViewer.status_id.in_(sids))
    reaction_q = db.query(StatusReaction).filter(StatusReaction.status_id.in_(sids))
    if not include_viewers:
        viewer_q = viewer_q.filter(
            or_(
                StatusViewer.viewer_id == current_user_id,
                StatusViewer.status_id.in_(own_ids) if own_ids else False,
            )
        )
        reaction_q = reaction_q.filter(
            or_(
                StatusReaction.user_id == current_user_id,
                StatusReaction.status_id.in_(own_ids) if own_ids else False,
            )
        )
    viewer_rows = viewer_q.all()
    by_status: dict = {}
    for v in viewer_rows:
        by_status.setdefault(v.status_id, []).append(v)
    reaction_rows = reaction_q.all()
    reactions_by_status: dict = {}
    for r in reaction_rows:
        reactions_by_status.setdefault(r.status_id, []).append(r)
    mention_ids = {
        uid for s in rows for uid in (getattr(s, "mentioned_user_ids", None) or [])
    }
    # Phase 50: audience snapshot profiles are owner-only detail, so
    # only load them for the caller's own rows (a selected viewer must
    # never learn who else was picked, not even a count).
    audience_ids = {
        uid
        for s in rows
        if s.user_id == current_user_id
        for uid in (s.allowed_user_ids or [])
    }
    viewer_ids = {v.viewer_id for v in viewer_rows} | mention_ids | audience_ids | {
        r.user_id for r in reaction_rows
    }
    viewers_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(viewer_ids)).all()}
        if viewer_ids
        else {}
    )
    out = []
    for s in rows:
        user = users_by_id.get(s.user_id)
        mine = by_status.get(s.id, [])
        # Dedupe by viewer (one row per person, latest first) — same rule.
        seen: dict = {}
        for v in mine:
            prev = seen.get(v.viewer_id)
            if prev is None:
                seen[v.viewer_id] = v
            elif v.viewed_at is not None and (
                prev.viewed_at is None or v.viewed_at > prev.viewed_at
            ):
                seen[v.viewer_id] = v
        is_own = s.user_id == current_user_id
        viewers = []
        # Phase 50: owner viewer names travel with every own row (feed,
        # create, /my, archive) so the viewer footer can expand them;
        # non-owners never receive viewer rows at all.
        if is_own:
            viewers = [
                {
                    "viewer_id": v.viewer_id,
                    "display_name": (
                        viewers_by_id.get(v.viewer_id).display_name
                        if viewers_by_id.get(v.viewer_id)
                        else None
                    ),
                    "username": (
                        viewers_by_id.get(v.viewer_id).username
                        if viewers_by_id.get(v.viewer_id)
                        else None
                    ),
                    "avatar_url": (
                        viewers_by_id.get(v.viewer_id).avatar_url
                        if viewers_by_id.get(v.viewer_id)
                        else None
                    ),
                    "viewed_at": v.viewed_at.isoformat() if v.viewed_at else None,
                }
                for v in sorted(seen.values(), key=lambda v: v.id or 0, reverse=True)
            ]
        viewed = any(v.viewer_id == current_user_id for v in mine)
        my_reactions = reactions_by_status.get(s.id, [])
        reaction_counts: dict = {}
        for r in my_reactions:
            reaction_counts[r.emoji] = reaction_counts.get(r.emoji, 0) + 1
        # Reaction totals/who are owner-only, like view counts.
        reactions_detail = None
        if is_own:
            reactions_detail = [
                {
                    "user_id": r.user_id,
                    "display_name": (
                        viewers_by_id.get(r.user_id).display_name
                        if viewers_by_id.get(r.user_id)
                        else None
                    ),
                    "username": (
                        viewers_by_id.get(r.user_id).username
                        if viewers_by_id.get(r.user_id)
                        else None
                    ),
                    "avatar_url": (
                        viewers_by_id.get(r.user_id).avatar_url
                        if viewers_by_id.get(r.user_id)
                        else None
                    ),
                    "emoji": r.emoji,
                }
                for r in sorted(my_reactions, key=lambda r: r.id or 0, reverse=True)
            ]
        mentions = [
            {
                "user_id": uid,
                "display_name": (
                    viewers_by_id.get(uid).display_name
                    if viewers_by_id.get(uid)
                    else None
                ),
                "username": (
                    viewers_by_id.get(uid).username
                    if viewers_by_id.get(uid)
                    else None
                ),
            }
            for uid in (getattr(s, "mentioned_user_ids", None) or [])
        ]
        audience = []
        if is_own and s.privacy in ("selected", "close_friends"):
            audience = [
                {
                    "user_id": uid,
                    "display_name": (
                        viewers_by_id.get(uid).display_name
                        if viewers_by_id.get(uid)
                        else None
                    ),
                    "username": (
                        viewers_by_id.get(uid).username
                        if viewers_by_id.get(uid)
                        else None
                    ),
                    "avatar_url": (
                        viewers_by_id.get(uid).avatar_url
                        if viewers_by_id.get(uid)
                        else None
                    ),
                }
                for uid in (s.allowed_user_ids or [])
            ]
        out.append(
            {
                "id": s.id,
                "user_id": s.user_id,
                "username": user.username if user else "unknown",
                "display_name": user.display_name if user else "Unknown",
                "avatar_url": user.avatar_url if user else None,
                "content": s.content,
                "media_url": s.media_url,
                "media_type": s.media_type,
                "background": s.background,
                "caption": s.caption,
                "privacy": s.privacy,
                # Audience list is owner-only: a selected viewer must not
                # learn who else was picked (frontend never reads it).
                "allowed_user_ids": (s.allowed_user_ids or []) if is_own else [],
                # Phase 50 owner-only audience detail (names/avatars of
                # the selected / Close Friends snapshot). Non-owners get
                # an empty list and a null count: no names, no size.
                "audience": audience,
                "audience_count": len(audience) if is_own else None,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "expires_at": s.expires_at.isoformat() if s.expires_at else None,
                "viewed": viewed,
                "is_own": is_own,
                # View count is owner-only too: non-owners must not learn
                # how many others viewed (frontend only renders it for own
                # statuses — StatusViewer `is_own` gate, StatusPanel
                # My-Status list).
                "view_count": len(seen) if is_own else 0,
                "viewers": viewers if is_own else None,
                "kind": getattr(s, "kind", None) or "regular",
                "prompt_id": getattr(s, "prompt_id", None),
                "prompt_text": getattr(s, "prompt_text", None),
                "link_url": getattr(s, "link_url", None),
                "font_style": getattr(s, "font_style", None),
                "mentions": mentions,
                "mentioned_me": current_user_id
                in (getattr(s, "mentioned_user_ids", None) or []),
                "my_reaction": next(
                    (r.emoji for r in my_reactions if r.user_id == current_user_id),
                    None,
                ),
                "reaction_counts": reaction_counts if is_own else {},
                "reaction_count": len(my_reactions) if is_own else 0,
                "reactions": reactions_detail,
            }
        )
    return out


def status_to_dict(s: Status, db: Session, current_user_id: int, include_viewers=False):
    # Single-row path shares the batch implementation (no divergence).
    return statuses_to_dict([s], db, current_user_id, include_viewers)[0]


@router.post("")
def create_status(
    content: Optional[str] = Form(None),
    media_type: str = Form("text"),
    background: Optional[str] = Form(None),
    caption: Optional[str] = Form(None),
    privacy: str = Form("contacts"),
    allowed_ids: Optional[str] = Form(None),
    link_url: Optional[str] = Form(None),
    font_style: Optional[str] = Form(None),
    mentioned_ids: Optional[str] = Form(None),
    kind: Optional[str] = Form(None),
    prompt_id: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not content and media_type == "text":
        raise HTTPException(status_code=400, detail="Content required for text status")
    privacy, allowed = _resolve_audience(db, current_user, privacy, allowed_ids)
    # Phase 41: composer may publish a feather answer; only the
    # whitelisted kind with a known prompt is stored, anything else
    # falls back to a regular status (never a spoofed plane).
    feather = _feather_fields(kind, prompt_id)
    s = Status(
        user_id=current_user.id,
        content=content,
        **feather,
        media_type=media_type if media_type in ("text", "image") else "text",
        background=background,
        caption=caption,
        privacy=privacy,
        allowed_user_ids=allowed,
        link_url=_clean_link(link_url),
        font_style=_clean_font(font_style),
        mentioned_user_ids=_clean_mentioned_ids(mentioned_ids, current_user.id),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    _notify_mentions(db, s, current_user)
    return success_response(status_to_dict(s, db, current_user.id), "Status created")


@router.post("/with-media")
async def create_status_with_media(
    media_type: str = Form(...),
    caption: Optional[str] = Form(None),
    privacy: str = Form("contacts"),
    allowed_ids: Optional[str] = Form(None),
    link_url: Optional[str] = Form(None),
    mentioned_ids: Optional[str] = Form(None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Phase 48: validate audience/link before storing the file, so a
    # rejected privacy does not leave an orphan upload behind.
    privacy, allowed = _resolve_audience(db, current_user, privacy, allowed_ids)
    clean_link = _clean_link(link_url)
    # validate file
    from app.database.config import settings
    from app.utils.helpers import sanitize_filename, generate_stored_filename
    import aiofiles
    import pathlib

    # read file
    from app.utils.upload_limits import read_capped_sync
    content = read_capped_sync(file, 10 * 1024 * 1024)
    size = len(content)
    if size > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 10MB)")
    safe = sanitize_filename(file.filename or "status")
    ext = os.path.splitext(safe.lower())[1]
    if media_type == "image" and ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        raise HTTPException(status_code=400, detail="Invalid image type")
    if media_type == "video" and ext not in (".mp4", ".webm"):
        raise HTTPException(status_code=400, detail="Invalid video type")
    if media_type == "audio" and ext not in (
        ".m4a",
        ".mp3",
        ".wav",
        ".ogg",
        ".amr",
        ".aac",
        ".webm",
        ".mp4",
        ".opus",
    ):
        raise HTTPException(status_code=400, detail="Invalid audio type")
    stored = generate_stored_filename(safe)
    upload_dir = settings.upload_dir_abs
    os.makedirs(upload_dir, exist_ok=True)
    file_path = os.path.join(upload_dir, stored)
    with open(file_path, "wb") as f:
        f.write(content)
    # Prefer persistent Cloudinary URL so status media survives restarts and
    # redeploys (local disk is ephemeral on Render).
    media_url = f"/api/uploads/file/{stored}"
    try:
        from app.api.uploads import upload_to_cloudinary, cloudinary_configured

        if cloudinary_configured:
            cloud_url = await upload_to_cloudinary(content, safe, "status")
            if cloud_url:
                media_url = cloud_url
    except Exception as e:
        print(f"[status] Cloudinary upload failed, using local file: {e}")
    # Whitelist media_type like create_status (plus "audio", which this
    # endpoint and the frontend explicitly support); never store raw input.
    s = Status(
        user_id=current_user.id,
        media_url=media_url,
        media_type=media_type
        if media_type in ("text", "image", "video", "audio")
        else "text",
        caption=caption,
        privacy=privacy,
        allowed_user_ids=allowed,
        link_url=clean_link,
        mentioned_user_ids=_clean_mentioned_ids(mentioned_ids, current_user.id),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    _notify_mentions(db, s, current_user)
    return success_response(status_to_dict(s, db, current_user.id), "Status created")


@router.get("/feed")
def get_feed(
    limit: int = Query(100, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # get all non-expired, not deleted statuses from other users, plus own.
    # Bounded at the DB (was an unbounded full-table load with per-row N+1);
    # recency ordering preserved, Python-side expiry/privacy filter unchanged.
    # Phase 42: expiry in SQL (mirrors is_expired: expires_at passed OR
    # older than 24h) so the limit window is spent on live statuses —
    # expired rows previously consumed window slots and the feed
    # under-filled. Python filter below stays as the exact backstop.
    _now = _now_aware()
    my_id = current_user.id
    viewer_contacts = _contact_ids(db, my_id)
    blocked = _blocked_ids(db, my_id)
    # Phase 48: the limit applies AFTER privacy/block filtering. SQL
    # pre-filters what it can (own / contacts-author / explicit
    # audience; nobody + unknown privacy + blocked authors excluded),
    # then pages until `limit` visible rows are collected or a bounded
    # scan is exhausted — invisible rows no longer eat the window.
    audience = or_(
        Status.user_id == my_id,
        and_(
            Status.privacy == "contacts",
            Status.user_id.in_(viewer_contacts) if viewer_contacts else False,
        ),
        Status.privacy.in_(("selected", "close_friends")),
    )
    kept = []
    batch = max(limit, 100)
    scanned = 0
    while len(kept) < limit and scanned < 5000:
        rows = (
            db.query(Status)
            .filter(
                Status.is_deleted == False,  # noqa: E712
                or_(Status.expires_at.is_(None), Status.expires_at >= _now),
                or_(
                    Status.created_at.is_(None),
                    Status.created_at >= _now - timedelta(hours=24),
                ),
                audience,
                ~Status.user_id.in_(blocked) if blocked else True,
            )
            .order_by(desc(Status.created_at), desc(Status.id))
            .offset(scanned)
            .limit(batch)
            .all()
        )
        if not rows:
            break
        scanned += len(rows)
        for s in rows:
            if is_expired(s):
                continue
            if not can_view_status(s, my_id, viewer_contacts, blocked):
                continue
            kept.append(s)
            if len(kept) >= limit:
                break
        if len(rows) < batch:
            break
    # One batched serialization (was per-row N+1); order preserved.
    shaped = statuses_to_dict(kept, db, my_id)
    muted_user_ids = {
        r[0]
        for r in db.query(StatusMute.muted_user_id).filter_by(user_id=my_id).all()
    }
    recent = []
    viewed = []
    muted = []
    my_statuses = []
    for d in shaped:
        if d["user_id"] == my_id:
            my_statuses.append(d)
        elif d["user_id"] in muted_user_ids:
            # Muted authors never land in recent/viewed, viewed or not.
            muted.append(d)
        elif d["viewed"]:
            viewed.append(d)
        else:
            recent.append(d)
    return success_response(
        {
            "my_status": my_statuses,
            "recent": recent,
            "viewed": viewed,
            "muted": muted,
            "muted_user_ids": sorted(muted_user_ids),
        }
    )


def _mute_target(db: Session, user_id: int, current_user: User) -> User:
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot mute yourself")
    target = db.query(User).filter_by(id=user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    return target


@router.post("/mute/{user_id}")
def mute_status_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mute an author's statuses (idempotent)."""
    _mute_target(db, user_id, current_user)
    existing = (
        db.query(StatusMute)
        .filter_by(user_id=current_user.id, muted_user_id=user_id)
        .first()
    )
    if not existing:
        db.add(StatusMute(user_id=current_user.id, muted_user_id=user_id))
        db.commit()
    return success_response({"muted_user_id": user_id, "muted": True}, "Statuses muted")


@router.delete("/mute/{user_id}")
def unmute_status_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unmute an author's statuses (idempotent)."""
    _mute_target(db, user_id, current_user)
    db.query(StatusMute).filter_by(
        user_id=current_user.id, muted_user_id=user_id
    ).delete(synchronize_session=False)
    db.commit()
    return success_response(
        {"muted_user_id": user_id, "muted": False}, "Statuses unmuted"
    )


@router.get("/my")
def get_my(
    limit: int = Query(100, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Phase 48: expiry filtered in SQL so expired rows do not consume
    # the limit window (Python check stays as the exact backstop).
    _now = _now_aware()
    statuses = (
        db.query(Status)
        .filter_by(user_id=current_user.id, is_deleted=False)
        .filter(
            or_(Status.expires_at.is_(None), Status.expires_at >= _now),
            or_(
                Status.created_at.is_(None),
                Status.created_at >= _now - timedelta(hours=24),
            ),
        )
        .order_by(desc(Status.created_at), desc(Status.id))
        .limit(limit)
        .all()
    )
    result = statuses_to_dict(
        [s for s in statuses if not is_expired(s)][:limit],
        db,
        current_user.id,
        include_viewers=True,
    )
    return success_response(result)


@router.delete("/{status_id}")
def delete_status(
    status_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = db.query(Status).filter_by(id=status_id).first()
    if not s:
        raise HTTPException(status_code=404, detail="Not found")
    if s.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized")
    s.is_deleted = True
    db.commit()
    return success_response(None, "Deleted")


@router.post("/{status_id}/view")
def view_status(
    status_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = db.query(Status).filter_by(id=status_id).first()
    if not s or s.is_deleted or is_expired(s):
        raise HTTPException(status_code=404, detail="Not found")
    if s.user_id == current_user.id:
        return success_response(None, "Own status")
    # Enforce the same privacy as the feed: no probing statuses shared with
    # "nobody"/others, and no phantom viewer rows for them either.
    if not can_view_status(
        s, current_user.id, _contact_ids(db, current_user.id),
        _blocked_ids(db, current_user.id),
    ):
        raise HTTPException(status_code=404, detail="Not found")
    existing = (
        db.query(StatusViewer)
        .filter_by(status_id=status_id, viewer_id=current_user.id)
        .first()
    )
    if not existing:
        v = StatusViewer(status_id=status_id, viewer_id=current_user.id)
        db.add(v)
        db.commit()
    return success_response(None, "Viewed")


@router.get("/{status_id}/viewers")
def get_viewers(
    status_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = db.query(Status).filter_by(id=status_id).first()
    if not s or s.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized")
    if s.is_deleted or is_expired(s):
        raise HTTPException(status_code=404, detail="Not found")
    viewers = db.query(StatusViewer).filter_by(status_id=status_id).all()
    # Dedupe by viewer (latest row wins) — same rule as statuses_to_dict,
    # so this list agrees with the owner's /my viewers and view_count.
    seen: dict = {}
    for v in viewers:
        prev = seen.get(v.viewer_id)
        if prev is None:
            seen[v.viewer_id] = v
        elif v.viewed_at is not None and (
            prev.viewed_at is None or v.viewed_at > prev.viewed_at
        ):
            seen[v.viewer_id] = v
    # One batched profile lookup for all deduped viewers (was one User
    # query per viewer — an N+1 unbounded by viewer count); ordering and
    # missing-user fallbacks are unchanged.
    ordered = sorted(seen.values(), key=lambda v: v.id or 0, reverse=True)
    viewer_ids = {v.viewer_id for v in ordered}
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(viewer_ids)).all()}
        if viewer_ids
        else {}
    )
    result = []
    for v in ordered:
        u = users_by_id.get(v.viewer_id)
        result.append(
            {
                "viewer_id": v.viewer_id,
                "username": u.username if u else "unknown",
                "display_name": u.display_name if u else "Unknown",
                "avatar_url": u.avatar_url if u else None,
                "viewed_at": v.viewed_at.isoformat() if v.viewed_at else None,
            }
        )
    return success_response(result)


# ── Phase 25: reactions, quoted reply, Close Friends, archive ──────


def _visible_status_or_404(db, status_id, current_user):
    s = db.query(Status).filter_by(id=status_id).first()
    if not s or s.is_deleted or is_expired(s):
        raise HTTPException(status_code=404, detail="Not found")
    if not can_view_status(
        s, current_user.id, _contact_ids(db, current_user.id),
        _blocked_ids(db, current_user.id),
    ):
        raise HTTPException(status_code=404, detail="Not found")
    return s


@router.post("/{status_id}/react")
def react_status(
    status_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Toggle/change my reaction. Owner is notified (WS + offline push);
    totals stay owner-only in serialization."""
    emoji = (payload or {}).get("emoji")
    if emoji not in STATUS_REACTION_EMOJIS:
        raise HTTPException(status_code=400, detail="Unsupported reaction")
    s = _visible_status_or_404(db, status_id, current_user)
    if s.user_id == current_user.id:
        raise HTTPException(status_code=400, detail="You cannot react to your own status")
    existing = (
        db.query(StatusReaction)
        .filter_by(status_id=status_id, user_id=current_user.id)
        .first()
    )
    if existing and existing.emoji == emoji:
        db.delete(existing)
        my_reaction = None
    elif existing:
        existing.emoji = emoji
        my_reaction = emoji
    else:
        db.add(StatusReaction(status_id=status_id, user_id=current_user.id, emoji=emoji))
        my_reaction = emoji
    # Reacting implies viewing (same privacy gate already passed).
    if not db.query(StatusViewer).filter_by(
        status_id=status_id, viewer_id=current_user.id
    ).first():
        db.add(StatusViewer(status_id=status_id, viewer_id=current_user.id))
    db.commit()
    if my_reaction:
        name = current_user.display_name or current_user.username
        _notify_status_users(
            db,
            [s.user_id],
            "status.reaction",
            {
                "status_id": s.id,
                "author_id": s.user_id,
                "reactor_id": current_user.id,
                "reactor_display_name": name,
                "emoji": emoji,
            },
            f"{name} reacted to your status",
            f"{emoji} on your status",
        )
    return success_response(
        {"status_id": status_id, "my_reaction": my_reaction}, "Reaction saved"
    )


@router.post("/{status_id}/reply")
def reply_status(
    status_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Reply lands in the 1:1 chat with an honest quoted-status preview."""
    text = ((payload or {}).get("content") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Reply text required")
    if len(text) > 2000:
        raise HTTPException(status_code=400, detail="Reply too long")
    s = _visible_status_or_404(db, status_id, current_user)
    if s.user_id == current_user.id:
        raise HTTPException(status_code=400, detail="You cannot reply to your own status")
    from app.models.conversation import Conversation, ConversationMember
    from app.models.message import Message
    from app.models.user import BlockedUser

    blocked = (
        db.query(BlockedUser)
        .filter(
            (
                (BlockedUser.blocker_id == current_user.id)
                & (BlockedUser.blocked_id == s.user_id)
            )
            | (
                (BlockedUser.blocker_id == s.user_id)
                & (BlockedUser.blocked_id == current_user.id)
            )
        )
        .first()
    )
    if blocked:
        raise HTTPException(status_code=403, detail="You cannot start a chat with this user")
    conv = None
    candidates = (
        db.query(Conversation)
        .join(ConversationMember, Conversation.id == ConversationMember.conversation_id)
        .filter(Conversation.is_group == False)  # noqa: E712
        .filter(ConversationMember.user_id.in_([current_user.id, s.user_id]))
        .all()
    )
    for c in candidates:
        mids = {
            m.user_id
            for m in db.query(ConversationMember).filter_by(conversation_id=c.id).all()
        }
        if mids == {current_user.id, s.user_id}:
            conv = c
            break
    if conv is None:
        conv = Conversation(is_group=False, created_by=current_user.id)
        db.add(conv)
        db.flush()
        db.add(ConversationMember(conversation_id=conv.id, user_id=current_user.id, role="member"))
        db.add(ConversationMember(conversation_id=conv.id, user_id=s.user_id, role="member"))
    preview = " ".join(str(s.caption or s.content or "").split())[:120]
    if not preview:
        preview = {"image": "Photo", "video": "Video", "audio": "Voice note"}.get(
            s.media_type, "Status"
        )
    content = f"↩ Replied to your status: “{preview}”\n\n{text}"
    msg = Message(
        conversation_id=conv.id,
        sender_id=current_user.id,
        content=content,
        message_type="text",
    )
    db.add(msg)
    conv.updated_at = datetime.now(timezone.utc)
    if not db.query(StatusViewer).filter_by(
        status_id=status_id, viewer_id=current_user.id
    ).first():
        db.add(StatusViewer(status_id=status_id, viewer_id=current_user.id))
    db.commit()
    db.refresh(msg)
    msg_dict = {
        "id": msg.id,
        "conversation_id": conv.id,
        "sender_id": current_user.id,
        "sender_username": current_user.username,
        "sender_display_name": current_user.display_name,
        "sender_avatar": current_user.avatar_url,
        "content": content,
        "message_type": "text",
        "is_deleted": False,
        "is_edited": False,
        "is_pinned": False,
        "reactions": [],
        "attachments": [],
        "status": "sent",
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
    }
    try:
        from app.api.messages import _broadcast_soon

        _broadcast_soon(
            conv.id,
            {"type": "message.new", "payload": msg_dict},
            member_ids=[current_user.id, s.user_id],
        )
    except Exception:
        pass
    name = current_user.display_name or current_user.username
    _notify_status_users(
        db,
        [s.user_id],
        "status.reply",
        {"status_id": s.id, "conversation_id": conv.id, "author_id": s.user_id},
        name,
        text[:140],
    )
    return success_response(
        {"conversation_id": conv.id, "message_id": msg.id}, "Reply sent"
    )


@router.get("/close-friends")
def get_close_friends(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ids = _close_friend_ids(db, current_user.id)
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(ids)).all()} if ids else {}
    )
    return success_response(
        {
            "friend_ids": ids,
            "friends": [
                {
                    "user_id": uid,
                    "display_name": users[uid].display_name if uid in users else None,
                    "username": users[uid].username if uid in users else None,
                    "avatar_url": users[uid].avatar_url if uid in users else None,
                }
                for uid in ids
            ],
        }
    )


@router.put("/close-friends")
def put_close_friends(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    raw = (payload or {}).get("friend_ids") or []
    if not isinstance(raw, list) or len(raw) > 200:
        raise HTTPException(status_code=400, detail="Invalid Close Friends list")
    ids = []
    for v in raw:
        try:
            uid = int(v)
        except (TypeError, ValueError):
            continue
        if uid != current_user.id and uid not in ids:
            ids.append(uid)
    valid = {
        u.id for u in db.query(User).filter(User.id.in_(ids)).all()
    } if ids else set()
    ids = [uid for uid in ids if uid in valid]
    db.query(StatusCloseFriend).filter_by(user_id=current_user.id).delete(
        synchronize_session=False
    )
    for uid in ids:
        db.add(StatusCloseFriend(user_id=current_user.id, friend_id=uid))
    db.commit()
    return success_response({"friend_ids": ids}, "Close Friends saved")


@router.get("/archive")
def get_archive(
    limit: int = Query(100, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Own expired statuses (last 30 days), owner-only, with viewers."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    # Phase 48: expired + 30-day window in SQL before the limit, so a
    # run of live statuses cannot push the archive out of the window.
    _now = _now_aware()
    rows = (
        db.query(Status)
        .filter_by(user_id=current_user.id, is_deleted=False)
        .filter(
            Status.created_at.isnot(None),
            Status.created_at >= cutoff,
            or_(
                and_(Status.expires_at.isnot(None), Status.expires_at < _now),
                Status.created_at < _now - timedelta(hours=24),
            ),
        )
        .order_by(desc(Status.created_at), desc(Status.id))
        .limit(limit)
        .all()
    )
    kept = []
    for s in rows:
        created = _make_aware(s.created_at)
        if is_expired(s) and created and created >= cutoff:
            kept.append(s)
    kept = kept[:limit]
    return success_response(
        statuses_to_dict(kept, db, current_user.id, include_viewers=True)
    )


@router.post("/{status_id}/repost")
def repost_status(
    status_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Repost an own (usually archived) status for a fresh 24 hours.
    Audience/mentions/link/font carry over; views and reactions do not."""
    s = db.query(Status).filter_by(id=status_id).first()
    if not s or s.is_deleted:
        raise HTTPException(status_code=404, detail="Not found")
    if s.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized")
    clone = Status(
        user_id=current_user.id,
        content=s.content,
        media_url=s.media_url,
        media_type=s.media_type,
        background=s.background,
        caption=s.caption,
        privacy=s.privacy,
        allowed_user_ids=list(s.allowed_user_ids or []),
        link_url=getattr(s, "link_url", None),
        font_style=getattr(s, "font_style", None),
        mentioned_user_ids=list(getattr(s, "mentioned_user_ids", None) or []),
        kind=getattr(s, "kind", None),
        prompt_id=getattr(s, "prompt_id", None),
        prompt_text=getattr(s, "prompt_text", None),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(clone)
    db.commit()
    db.refresh(clone)
    _notify_mentions(db, clone, current_user)
    return success_response(
        status_to_dict(clone, db, current_user.id), "Status reposted"
    )


# ── Phase 41: Morning Feather + Paper Plane ─────────────────────────
# Feather = a text status (kind="feather") answering the shared daily
# prompt, so audience/reactions/replies/archive/viewer all reuse the
# existing status machinery. Paper Plane = a directed kind note to one
# contact in its own table; sender revealed only with sender consent.


def _feather_fields(kind, prompt_id):
    if kind != "feather":
        return {}
    prompt = FEATHER_PROMPTS_BY_ID.get(prompt_id or "")
    if prompt is None:
        prompt = FEATHER_PROMPTS[
            datetime.now(timezone.utc).date().toordinal() % len(FEATHER_PROMPTS)
        ]
    return {"kind": "feather", "prompt_id": prompt[0], "prompt_text": prompt[1]}


def _blocked_either_way(db, a_id, b_id) -> bool:
    from app.models.user import BlockedUser

    return (
        db.query(BlockedUser)
        .filter(
            ((BlockedUser.blocker_id == a_id) & (BlockedUser.blocked_id == b_id))
            | ((BlockedUser.blocker_id == b_id) & (BlockedUser.blocked_id == a_id))
        )
        .first()
        is not None
    )


@router.get("/feather/today")
def feather_today(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Today's shared prompt (deterministic, English) and whether
    the caller already answered it with a live feather status."""
    today = feather_prompt_for_date(datetime.now(timezone.utc).date())
    mine = (
        db.query(Status)
        .filter_by(
            user_id=current_user.id,
            kind="feather",
            prompt_id=today["prompt_id"],
            is_deleted=False,
        )
        .order_by(desc(Status.created_at))
        .first()
    )
    answered = mine is not None and not is_expired(mine)
    return success_response(
        {**today, "already_answered": answered, "my_status_id": mine.id if answered else None}
    )


@router.post("/feather")
def post_feather(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Answer today's prompt as a feather text status (24h, audience
    rules identical to any status). One live feather per prompt."""
    content = ((payload or {}).get("content") or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="Write your answer first")
    if len(content) > 200:
        raise HTTPException(status_code=400, detail="Keep your feather to 200 characters")
    today = feather_prompt_for_date(datetime.now(timezone.utc).date())
    prompt_id = (payload or {}).get("prompt_id") or today["prompt_id"]
    if prompt_id not in FEATHER_PROMPTS_BY_ID:
        raise HTTPException(status_code=400, detail="Unknown prompt")
    existing = (
        db.query(Status)
        .filter_by(
            user_id=current_user.id, kind="feather", prompt_id=prompt_id, is_deleted=False
        )
        .order_by(desc(Status.created_at))
        .first()
    )
    if existing is not None and not is_expired(existing):
        raise HTTPException(status_code=409, detail="You already shared today's feather")
    privacy, allowed = _resolve_audience(
        db, current_user, (payload or {}).get("privacy") or "contacts",
        (payload or {}).get("allowed_ids"),
    )
    s = Status(
        user_id=current_user.id,
        content=content,
        media_type="text",
        background=(payload or {}).get("background"),
        privacy=privacy,
        allowed_user_ids=allowed,
        kind="feather",
        prompt_id=prompt_id,
        prompt_text=FEATHER_PROMPTS_BY_ID[prompt_id][1],
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return success_response(status_to_dict(s, db, current_user.id), "Feather shared")


def _plane_expired(plane: PaperPlane) -> bool:
    now = _now_aware()
    exp = _make_aware(plane.expires_at)
    created = _make_aware(plane.created_at)
    if exp and exp < now:
        return True
    return bool(created and (now - created) > timedelta(hours=24))


def _plane_dict(db, plane: PaperPlane, viewer_id: int) -> dict:
    """Serialize for one side. Anonymous planes NEVER carry sender
    id/name/avatar to the recipient — fields are present but null so
    the client shape is stable and nothing can leak by accident."""
    is_recipient = plane.recipient_id == viewer_id
    sender = db.query(User).filter_by(id=plane.sender_id).first()
    recipient = db.query(User).filter_by(id=plane.recipient_id).first()
    reveal = bool(plane.reveal_sender) or not is_recipient
    return {
        "id": plane.id,
        "note": plane.note,
        "prompt": plane.prompt,
        "reveal_sender": bool(plane.reveal_sender),
        "sender": (
            {
                "user_id": sender.id,
                "display_name": sender.display_name,
                "username": sender.username,
                "avatar_url": sender.avatar_url,
            }
            if reveal and sender
            else None
        ),
        "recipient": (
            {
                "user_id": recipient.id,
                "display_name": recipient.display_name,
                "username": recipient.username,
                "avatar_url": recipient.avatar_url,
            }
            if recipient and not is_recipient
            else None
        ),
        "reply_text": plane.reply_text,
        "replied_at": plane.replied_at.isoformat() if plane.replied_at else None,
        "thank_emoji": plane.thank_emoji,
        "created_at": plane.created_at.isoformat() if plane.created_at else None,
        "expires_at": plane.expires_at.isoformat() if plane.expires_at else None,
    }


@router.post("/paper-plane")
def send_paper_plane(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Fold a kind note to one contact. Real delivery: it lands in
    their paper-plane inbox for 24 hours. Sender name is shown only
    when reveal_sender is true (sender's consent choice)."""
    payload = payload or {}
    try:
        recipient_id = int(payload.get("recipient_id"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Pick who this plane flies to")
    note = (payload.get("note") or "").strip()
    if not note:
        raise HTTPException(status_code=400, detail="Write a kind note first")
    if len(note) > 500:
        raise HTTPException(status_code=400, detail="Keep your note to 500 characters")
    prompt = (payload.get("prompt") or "").strip()[:200] or None
    if recipient_id == current_user.id:
        raise HTTPException(status_code=400, detail="Send your plane to someone else")
    recipient = db.query(User).filter_by(id=recipient_id).first()
    if not recipient:
        raise HTTPException(status_code=404, detail="Person not found")
    if _blocked_either_way(db, current_user.id, recipient_id):
        raise HTTPException(status_code=403, detail="You cannot send a plane to this person")
    if recipient_id not in _contact_ids(db, current_user.id):
        raise HTTPException(
            status_code=403, detail="Paper planes fly to people you already chat with"
        )
    since = datetime.now(timezone.utc) - timedelta(hours=24)
    sent_today = (
        db.query(PaperPlane)
        .filter(PaperPlane.sender_id == current_user.id, PaperPlane.created_at >= since)
        .count()
    )
    if sent_today >= PLANE_DAILY_LIMIT:
        raise HTTPException(
            status_code=429, detail="You have folded enough planes for today. Try tomorrow."
        )
    to_recipient = (
        db.query(PaperPlane)
        .filter(
            PaperPlane.sender_id == current_user.id,
            PaperPlane.recipient_id == recipient_id,
            PaperPlane.created_at >= since,
        )
        .count()
    )
    if to_recipient >= PLANE_PER_RECIPIENT_DAILY_LIMIT:
        raise HTTPException(
            status_code=429, detail="Give this person a little sky — try again tomorrow."
        )
    plane = PaperPlane(
        sender_id=current_user.id,
        recipient_id=recipient_id,
        note=note,
        prompt=prompt,
        reveal_sender=bool(payload.get("reveal_sender", True)),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(plane)
    db.commit()
    db.refresh(plane)
    if plane.reveal_sender:
        name = current_user.display_name or current_user.username
        title, body = f"{name} sent you a paper plane", "Open Status to unfold it"
        event = {"plane_id": plane.id, "sender_id": current_user.id, "sender_display_name": name}
    else:
        # Anonymous: notification must not identify the sender either.
        title, body = "A paper plane landed for you", "Open Status to unfold it"
        event = {"plane_id": plane.id}
    _notify_status_users(db, [recipient_id], "status.paper_plane", event, title, body)
    return success_response(_plane_dict(db, plane, current_user.id), "Paper plane sent")


@router.get("/paper-planes")
def list_paper_planes(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Inbox (planes to me) + sent (planes I folded), unexpired only."""
    inbox = (
        db.query(PaperPlane)
        .filter_by(recipient_id=current_user.id)
        .order_by(desc(PaperPlane.created_at))
        .limit(50)
        .all()
    )
    sent = (
        db.query(PaperPlane)
        .filter_by(sender_id=current_user.id)
        .order_by(desc(PaperPlane.created_at))
        .limit(50)
        .all()
    )
    return success_response(
        {
            "inbox": [
                _plane_dict(db, p, current_user.id) for p in inbox if not _plane_expired(p)
            ],
            "sent": [
                _plane_dict(db, p, current_user.id) for p in sent if not _plane_expired(p)
            ],
        }
    )


def _inbox_plane_or_404(db, plane_id, current_user):
    plane = db.query(PaperPlane).filter_by(id=plane_id).first()
    if not plane or plane.recipient_id != current_user.id or _plane_expired(plane):
        raise HTTPException(status_code=404, detail="Plane not found")
    return plane


@router.post("/paper-planes/{plane_id}/reply")
def reply_paper_plane(
    plane_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Answer flies back to the sender on the plane itself. Only a
    revealed plane also starts a chat message — a chat would name an
    anonymous sender, so anonymous replies stay on the plane."""
    text = ((payload or {}).get("content") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Write your reply first")
    if len(text) > 500:
        raise HTTPException(status_code=400, detail="Keep your reply to 500 characters")
    plane = _inbox_plane_or_404(db, plane_id, current_user)
    if plane.reply_text:
        raise HTTPException(status_code=409, detail="You already replied to this plane")
    if _blocked_either_way(db, current_user.id, plane.sender_id):
        raise HTTPException(status_code=403, detail="You cannot reply to this plane")
    plane.reply_text = text
    plane.replied_at = datetime.now(timezone.utc)
    conversation_id = None
    if plane.reveal_sender:
        from app.models.conversation import Conversation, ConversationMember
        from app.models.message import Message

        conv = None
        candidates = (
            db.query(Conversation)
            .join(ConversationMember, Conversation.id == ConversationMember.conversation_id)
            .filter(Conversation.is_group == False)  # noqa: E712
            .filter(ConversationMember.user_id.in_([current_user.id, plane.sender_id]))
            .all()
        )
        for c in candidates:
            mids = {
                m.user_id
                for m in db.query(ConversationMember).filter_by(conversation_id=c.id).all()
            }
            if mids == {current_user.id, plane.sender_id}:
                conv = c
                break
        if conv is None:
            conv = Conversation(is_group=False, created_by=current_user.id)
            db.add(conv)
            db.flush()
            db.add(ConversationMember(conversation_id=conv.id, user_id=current_user.id, role="member"))
            db.add(ConversationMember(conversation_id=conv.id, user_id=plane.sender_id, role="member"))
        content = f"✈️ Replied to your paper plane: “{plane.note[:120]}”\n\n{text}"
        msg = Message(
            conversation_id=conv.id, sender_id=current_user.id,
            content=content, message_type="text",
        )
        db.add(msg)
        conv.updated_at = datetime.now(timezone.utc)
        conversation_id = conv.id
        db.flush()
        try:
            from app.api.messages import _broadcast_soon

            _broadcast_soon(
                conv.id,
                {"type": "message.new", "payload": {
                    "id": msg.id, "conversation_id": conv.id,
                    "sender_id": current_user.id, "content": content,
                    "message_type": "text", "is_deleted": False,
                    "reactions": [], "attachments": [], "status": "sent",
                    "created_at": msg.created_at.isoformat() if msg.created_at else None,
                }},
                member_ids=[current_user.id, plane.sender_id],
            )
        except Exception:
            pass
    db.commit()
    db.refresh(plane)
    name = current_user.display_name or current_user.username
    _notify_status_users(
        db, [plane.sender_id], "status.paper_plane_reply",
        {"plane_id": plane.id, "conversation_id": conversation_id},
        f"{name} replied to your paper plane", text[:140],
    )
    data = _plane_dict(db, plane, current_user.id)
    data["conversation_id"] = conversation_id
    return success_response(data, "Reply sent")


@router.post("/paper-planes/{plane_id}/thank")
def thank_paper_plane(
    plane_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Recipient thanks/reacts; the thank flies back to the sender."""
    emoji = ((payload or {}).get("emoji") or "🙏")
    if emoji not in PLANE_THANK_EMOJIS:
        raise HTTPException(status_code=400, detail="Unsupported thank-you")
    plane = _inbox_plane_or_404(db, plane_id, current_user)
    if _blocked_either_way(db, current_user.id, plane.sender_id):
        raise HTTPException(status_code=403, detail="You cannot thank this plane")
    plane.thank_emoji = None if plane.thank_emoji == emoji else emoji
    db.commit()
    db.refresh(plane)
    if plane.thank_emoji:
        name = current_user.display_name or current_user.username
        _notify_status_users(
            db, [plane.sender_id], "status.paper_plane_thank",
            {"plane_id": plane.id, "emoji": emoji},
            f"{name} thanked your paper plane", f"{emoji} on your paper plane",
        )
    return success_response(_plane_dict(db, plane, current_user.id), "Thank-you saved")
