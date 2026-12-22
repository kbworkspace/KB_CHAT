from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone, timedelta
from typing import Optional
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.status import Status, StatusMute, StatusViewer
from app.schemas.common import success_response
import os
import uuid

router = APIRouter(prefix="/api/status", tags=["status"])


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
        if isinstance(raw, str) and raw.strip().startswith("["):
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


def _contact_ids(db: Session, user_id: int) -> set:
    """All users sharing at least one conversation with the viewer."""
    from app.models.conversation import ConversationMember

    my_conv_ids = [
        m.conversation_id
        for m in db.query(ConversationMember).filter_by(user_id=user_id).all()
    ]
    if not my_conv_ids:
        return set()
    rows = (
        db.query(ConversationMember.user_id)
        .filter(
            ConversationMember.conversation_id.in_(my_conv_ids),
            ConversationMember.user_id != user_id,
        )
        .distinct()
        .all()
    )
    return {r[0] for r in rows}


def can_view_status(s: Status, viewer_id: int, viewer_contacts: set) -> bool:
    """Enforce the three privacy options. Owner always sees own statuses."""
    if s.user_id == viewer_id:
        return True
    if (s.privacy or "contacts") == "nobody":
        return False
    if s.privacy == "selected":
        return viewer_id in (s.allowed_user_ids or [])
    # "contacts" (default): only conversation partners.
    return s.user_id in viewer_contacts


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
    viewer_rows = db.query(StatusViewer).filter(StatusViewer.status_id.in_(sids)).all()
    by_status: dict = {}
    for v in viewer_rows:
        by_status.setdefault(v.status_id, []).append(v)
    viewer_ids = {v.viewer_id for v in viewer_rows}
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
        viewers = []
        if include_viewers:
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
        is_own = s.user_id == current_user_id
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
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "expires_at": s.expires_at.isoformat() if s.expires_at else None,
                "viewed": viewed,
                "is_own": is_own,
                # View count is owner-only too: non-owners must not learn
                # how many others viewed (frontend only renders it for own
                # statuses — StatusViewer `is_own` gate, StatusPanel
                # My-Status list).
                "view_count": len(seen) if is_own else 0,
                "viewers": viewers if include_viewers else None,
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
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not content and media_type == "text":
        raise HTTPException(status_code=400, detail="Content required for text status")
    # privacy validation
    if privacy not in ("contacts", "selected", "nobody"):
        privacy = "contacts"
    allowed = _parse_allowed_ids(allowed_ids) if privacy == "selected" else []
    s = Status(
        user_id=current_user.id,
        content=content,
        media_type=media_type if media_type in ("text", "image", "video") else "text",
        background=background,
        caption=caption,
        privacy=privacy,
        allowed_user_ids=allowed,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return success_response(status_to_dict(s, db, current_user.id), "Status created")


@router.post("/with-media")
async def create_status_with_media(
    media_type: str = Form(...),
    caption: Optional[str] = Form(None),
    privacy: str = Form("contacts"),
    allowed_ids: Optional[str] = Form(None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # validate file
    from app.database.config import settings
    from app.utils.helpers import sanitize_filename, generate_stored_filename
    import aiofiles
    import pathlib

    # read file
    content = file.file.read()
    size = len(content)
    if size > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 10MB)")
    safe = sanitize_filename(file.filename or "status")
    ext = os.path.splitext(safe.lower())[1]
    if media_type == "image" and ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        raise HTTPException(status_code=400, detail="Invalid image type")
    if media_type == "video" and ext not in (".mp4", ".webm", ".mov"):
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
        privacy=privacy
        if privacy in ("contacts", "selected", "nobody")
        else "contacts",
        allowed_user_ids=_parse_allowed_ids(allowed_ids)
        if privacy == "selected"
        else [],
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db.add(s)
    db.commit()
    db.refresh(s)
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
    all_statuses = (
        db.query(Status)
        .filter(Status.is_deleted == False)
        .order_by(desc(Status.created_at))
        .limit(limit)
        .all()
    )
    # filter expired and privacy
    my_id = current_user.id
    viewer_contacts = _contact_ids(db, my_id)
    kept = []
    for s in all_statuses:
        if is_expired(s):
            continue
        if not can_view_status(s, my_id, viewer_contacts):
            continue
        kept.append(s)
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
    statuses = (
        db.query(Status)
        .filter_by(user_id=current_user.id, is_deleted=False)
        .order_by(desc(Status.created_at))
        .limit(limit)
        .all()
    )
    result = statuses_to_dict(
        [s for s in statuses if not is_expired(s)],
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
    if not can_view_status(s, current_user.id, _contact_ids(db, current_user.id)):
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
