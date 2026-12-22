from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Message
# Importing CommunityMember here also registers its table with Base.metadata
# before main.create_tables() runs (routers are imported before that call),
# so the new table is created additively on Postgres and SQLite alike.
from app.models.community import Community, CommunityGroup, CommunityMember
from app.schemas.common import success_response

router = APIRouter(prefix="/api/communities", tags=["communities"])

# Frontend caps community descriptions at 500 chars (CommunitiesPanel
# maxLength); enforce the same bound server-side so direct API writes
# cannot bypass it.
MAX_DESCRIPTION_LENGTH = 500


def _string_field(payload: dict, field: str, detail: str):
    """Return payload[field] (or None) rejecting non-string JSON values.

    Without this, ``(payload.get("name") or "").strip()`` raised
    AttributeError (-> 500) for int/list/dict payloads.
    """
    value = payload.get(field)
    if value is not None and not isinstance(value, str):
        raise HTTPException(status_code=400, detail=detail)
    return value


def _clean_description(value):
    """Normalize a description write: None/blank -> None, >500 chars -> 400.

    ``value`` must already have been type-checked via ``_string_field``.
    Only new writes are bounded: a legacy stored description over the limit
    stays readable, and a patch that does not touch ``description`` succeeds.
    """
    if value is None:
        return None
    desc = value.strip()
    if len(desc) > MAX_DESCRIPTION_LENGTH:
        raise HTTPException(status_code=400, detail="Description too long")
    return desc or None


def _my_group_ids(db: Session, user_id: int) -> set:
    rows = db.query(ConversationMember.conversation_id).filter_by(user_id=user_id).all()
    return {r[0] for r in rows}


def _bool_field(payload: dict, field: str):
    """Return payload[field] (or None) rejecting non-bool JSON values.

    ``isinstance(1, bool)`` is False, so 0/1/"true" are all rejected; only
    a real JSON true/false may flip a community public.
    """
    if field not in payload or payload.get(field) is None:
        return None
    value = payload[field]
    if not isinstance(value, bool):
        raise HTTPException(status_code=400, detail=f"{field} must be true or false")
    return value


def _linked_group_ids(db: Session, community_id: int) -> list:
    return [
        g.conversation_id
        for g in db.query(CommunityGroup).filter_by(community_id=community_id).all()
    ]


def _role(db: Session, c: Community, user_id: int):
    """'owner' | 'member' (explicitly joined) | 'linked' (in a linked
    group) | None. Owner is implicitly a member and has no member row."""
    if c.owner_id is not None and c.owner_id == user_id:
        return "owner"
    joined = (
        db.query(CommunityMember.id)
        .filter_by(community_id=c.id, user_id=user_id)
        .first()
    )
    if joined:
        return "member"
    linked = set(_linked_group_ids(db, c.id))
    if linked and (linked & _my_group_ids(db, user_id)):
        return "linked"
    return None


def _member_user_ids(db: Session, c: Community, linked_ids: list) -> set:
    """Unique people in the community, each counted once: the owner,
    explicitly joined members, and members of linked groups. Someone in
    two linked groups (or joined *and* in a group) counts a single time,
    so this is an honest member total, not a memberships sum."""
    ids = set()
    if c.owner_id is not None:
        ids.add(c.owner_id)
    ids.update(
        r[0]
        for r in db.query(CommunityMember.user_id).filter_by(community_id=c.id).all()
    )
    if linked_ids:
        ids.update(
            r[0]
            for r in db.query(ConversationMember.user_id)
            .filter(ConversationMember.conversation_id.in_(linked_ids))
            .distinct()
            .all()
        )
    return ids


def _community_to_dict(db: Session, c: Community, user_id: int = None):
    linked_ids = _linked_group_ids(db, c.id)
    role = _role(db, c, user_id) if user_id is not None else None
    groups = []
    # A public community's card/detail metadata is visible to non-members,
    # but its linked groups are not: only owner/member/linked see them.
    if role is not None:
        for conv_id in linked_ids:
            conv = db.query(Conversation).filter_by(id=conv_id).first()
            if not conv:
                continue
            member_count = (
                db.query(ConversationMember).filter_by(conversation_id=conv.id).count()
            )
            groups.append(
                {
                    "id": conv.id,
                    "title": conv.title,
                    "avatar_url": conv.avatar_url,
                    "member_count": member_count,
                }
            )
    return {
        "id": c.id,
        "name": c.name,
        "description": c.description,
        "owner_id": c.owner_id,
        "is_public": bool(c.is_public),
        "role": role,
        # Explicitly joined (or owner). 'linked' access is reported via
        # role, not as joined, because there is no join to undo.
        "joined": role in ("owner", "member"),
        "member_count": len(_member_user_ids(db, c, linked_ids)),
        "group_count": len(linked_ids),
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "groups": groups,
    }


def _get_visible(db: Session, community_id: int, user_id: int):
    """Community if the user may read its announcements: owner, joined
    member, or in one of its linked groups. Public non-members may see
    the card/detail metadata but not announcements until they join."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if _role(db, c, user_id) is None:
        if c.is_public:
            raise HTTPException(
                status_code=403,
                detail="Join this community to read its announcements",
            )
        raise HTTPException(status_code=403, detail="Not a community member")
    return c


@router.get("")
def list_communities(
    limit: int = Query(200, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # The limit must window the *visible* communities (owned, or reached
    # via a linked group the user belongs to), not the newest rows
    # globally: limiting first made older visible communities vanish from
    # the panel once enough newer invisible ones existed. One join
    # resolves member visibility, replacing a per-community links query
    # over the unfiltered window.
    linked_ids = {
        row[0]
        for row in db.query(CommunityGroup.community_id)
        .join(
            ConversationMember,
            ConversationMember.conversation_id == CommunityGroup.conversation_id,
        )
        .filter(ConversationMember.user_id == current_user.id)
        .distinct()
        .all()
    }
    joined_ids = {
        row[0]
        for row in db.query(CommunityMember.community_id)
        .filter(CommunityMember.user_id == current_user.id)
        .all()
    }
    visible = Community.owner_id == current_user.id
    extra_ids = linked_ids | joined_ids
    if extra_ids:
        visible = or_(visible, Community.id.in_(extra_ids))
    rows = (
        db.query(Community)
        .filter(visible)
        .order_by(Community.id.desc())
        .limit(limit)
        .all()
    )
    return success_response(
        [_community_to_dict(db, c, current_user.id) for c in rows]
    )


@router.get("/discover")
def discover_communities(
    q: str = Query("", max_length=100),
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Public communities anyone signed in may find and join.

    Private communities never appear here. Ordered newest first — no
    trending/popularity ranking is computed or implied. Communities the
    user already owns/joined/reaches via a group are included with their
    role/joined flags so the UI can show honest Join/Joined states.
    """
    query = db.query(Community).filter(Community.is_public.is_(True))
    needle = (q or "").strip()
    if needle:
        pattern = f"%{needle}%"
        query = query.filter(
            or_(
                func.lower(Community.name).like(func.lower(pattern)),
                func.lower(func.coalesce(Community.description, "")).like(
                    func.lower(pattern)
                ),
            )
        )
    rows = query.order_by(Community.id.desc()).limit(limit).all()
    return success_response(
        [_community_to_dict(db, c, current_user.id) for c in rows]
    )


@router.get("/{community_id}")
def community_detail(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Card/detail metadata. Public communities are readable by any
    signed-in user (groups/announcements stay gated to members); a
    private community the user has no access to reads as not found."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if not c.is_public and _role(db, c, current_user.id) is None:
        raise HTTPException(status_code=404, detail="Community not found")
    return success_response(_community_to_dict(db, c, current_user.id))


@router.post("/{community_id}/join")
def join_community(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Join a public community. Idempotent: joining twice (or as the
    owner) succeeds without creating a duplicate member row."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    role = _role(db, c, current_user.id)
    if role in ("owner", "member"):
        return success_response(
            _community_to_dict(db, c, current_user.id), "Already a member"
        )
    if not c.is_public:
        if role == "linked":
            raise HTTPException(
                status_code=403,
                detail="This community is private; you see it through a linked group",
            )
        # Do not confirm a private community exists to outsiders.
        raise HTTPException(status_code=404, detail="Community not found")
    db.add(
        CommunityMember(community_id=c.id, user_id=current_user.id, role="member")
    )
    try:
        db.commit()
    except IntegrityError:
        # Concurrent join won the unique constraint; that is still joined.
        db.rollback()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Joined")


def _leave_community(db: Session, community_id: int, current_user: User):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id == current_user.id:
        raise HTTPException(
            status_code=400,
            detail=(
                "The owner cannot leave their community. "
                "Delete the community instead."
            ),
        )
    role = _role(db, c, current_user.id)
    if role is None and not c.is_public:
        raise HTTPException(status_code=404, detail="Community not found")
    # Idempotent: leaving when not joined (never joined, already left, or
    # only linked via a group) succeeds and changes nothing. Linked-group
    # access is unaffected — it follows the group, not a join.
    db.query(CommunityMember).filter_by(
        community_id=c.id, user_id=current_user.id
    ).delete()
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Left")


@router.post("/{community_id}/leave")
def leave_community_post(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _leave_community(db, community_id, current_user)


@router.delete("/{community_id}/leave")
def leave_community_delete(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _leave_community(db, community_id, current_user)


@router.post("")
def create_community(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    name = (
        _string_field(payload, "name", "Community name must be a string") or ""
    ).strip()
    if not name:
        raise HTTPException(status_code=400, detail="Community name required")
    description = _clean_description(
        _string_field(payload, "description", "Description must be a string")
    )
    is_public = _bool_field(payload, "is_public")
    c = Community(
        owner_id=current_user.id,
        name=name[:100],
        description=description,
        # Private unless the owner explicitly opts in at creation.
        is_public=bool(is_public),
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Community created")


@router.patch("/{community_id}")
def update_community(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the owner can edit")
    # Validate every supplied field before mutating, so a rejected
    # name/description cannot partially apply within this request.
    new_name = None
    if payload.get("name") is not None:
        new_name = (
            _string_field(payload, "name", "Community name must be a string") or ""
        ).strip()
        if not new_name:
            raise HTTPException(status_code=400, detail="Community name required")
    has_description = "description" in payload
    new_description = (
        _clean_description(
            _string_field(payload, "description", "Description must be a string")
        )
        if has_description
        else None
    )
    # Only the owner reaches here, so only the owner can flip visibility;
    # a non-bool value is rejected before anything mutates.
    new_is_public = _bool_field(payload, "is_public")
    if new_name is not None:
        c.name = new_name[:100]
    if has_description:
        c.description = new_description
    if new_is_public is not None:
        c.is_public = new_is_public
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Community updated")


@router.delete("/{community_id}")
def delete_community(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the owner can delete")
    db.query(CommunityGroup).filter_by(community_id=c.id).delete()
    db.query(CommunityMember).filter_by(community_id=c.id).delete()
    db.delete(c)
    db.commit()
    return success_response(None, "Community deleted")


@router.post("/{community_id}/groups")
def add_community_group(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the owner can add groups")
    conv_id = payload.get("conversation_id")
    try:
        conv_id = int(conv_id) if conv_id is not None else None
    except (TypeError, ValueError):
        conv_id = None
    conv = (
        db.query(Conversation).filter_by(id=conv_id, is_group=True).first()
        if conv_id
        else None
    )
    if not conv:
        raise HTTPException(status_code=404, detail="Group not found")
    mine = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv.id, user_id=current_user.id)
        .first()
    )
    if not mine:
        raise HTTPException(
            status_code=403, detail="You must be in the group to link it"
        )
    exists = (
        db.query(CommunityGroup)
        .filter_by(community_id=c.id, conversation_id=conv.id)
        .first()
    )
    if not exists:
        db.add(CommunityGroup(community_id=c.id, conversation_id=conv.id))
        db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Group added")


@router.delete("/{community_id}/groups/{conv_id}")
def remove_community_group(
    community_id: int,
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the owner can remove groups")
    db.query(CommunityGroup).filter_by(
        community_id=c.id, conversation_id=conv_id
    ).delete()
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Group removed")


@router.get("/{community_id}/announcements")
def community_announcements(
    community_id: int,
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Announcement thread: recent owner broadcasts, WhatsApp-group style.

    Announcements fan out as one 📢 message per linked group; this collapses
    those copies into a single chronological thread (newest last) so the
    community page reads like an announcement group instead of an inbox.
    """
    c = _get_visible(db, community_id, current_user.id)
    links = db.query(CommunityGroup).filter_by(community_id=c.id).all()
    conv_ids = [g.conversation_id for g in links]
    if not conv_ids:
        return success_response([])
    titles = {
        conv.id: conv.title or "Group"
        for conv in db.query(Conversation).filter(Conversation.id.in_(conv_ids)).all()
    }
    # `limit` counts thread items, not fan-out copies: one announcement
    # exists once per linked group, so fetch that many rows per item
    # (bounded, so many-group communities can't make this unbounded).
    fetch_limit = min(limit * max(1, len(conv_ids)), 1000)
    rows = (
        db.query(Message)
        .filter(
            Message.conversation_id.in_(conv_ids),
            Message.content.like("📢 %"),
            Message.is_deleted.is_(False),
        )
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(fetch_limit)
        .all()
    )
    senders = {
        u.id: u
        for u in db.query(User)
        .filter(User.id.in_({m.sender_id for m in rows if m.sender_id}))
        .all()
    }
    # One fan-out copy per group — keep the newest copy of each
    # (sender, text) pair and note which groups it reached.
    seen: dict = {}
    for m in rows:
        key = (m.sender_id, m.content)
        entry = seen.get(key)
        if entry is None:
            seen[key] = {"msg": m, "groups": []}
            entry = seen[key]
        title = titles.get(m.conversation_id)
        if title and title not in entry["groups"]:
            entry["groups"].append(title)
    thread = []
    for entry in seen.values():
        m = entry["msg"]
        u = senders.get(m.sender_id) if m.sender_id else None
        text = (
            (m.content or "")[2:].strip()
            if (m.content or "").startswith("📢 ")
            else (m.content or "")
        )
        thread.append(
            {
                "id": m.id,
                "text": text,
                "sender_id": m.sender_id,
                "sender_username": u.username if u else None,
                "sender_display_name": u.display_name if u else None,
                "sender_avatar": u.avatar_url if u else None,
                "groups": entry["groups"],
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
        )
    thread.sort(key=lambda t: (t["created_at"] or "", t["id"]))
    return success_response(thread[-limit:])


@router.post("/{community_id}/announce")
def announce_to_community(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner announcement fanned out as a normal message into every group."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the owner can announce")
    content = (
        _string_field(payload, "content", "Announcement text must be a string") or ""
    ).strip()
    if not content:
        raise HTTPException(status_code=400, detail="Announcement text required")
    if len(content) > 2000:
        raise HTTPException(status_code=400, detail="Announcement too long")

    from app.api.messages import _broadcast_soon, _member_ids

    reached = []
    links = db.query(CommunityGroup).filter_by(community_id=c.id).all()
    for link in links:
        conv = db.query(Conversation).filter_by(id=link.conversation_id).first()
        if not conv:
            continue
        msg = Message(
            conversation_id=conv.id,
            sender_id=current_user.id,
            content=f"📢 {content}",
            message_type="text",
        )
        db.add(msg)
        db.flush()
        _broadcast_soon(
            conv.id,
            {
                "type": "message.new",
                "payload": {
                    "id": msg.id,
                    "conversation_id": conv.id,
                    "sender_id": current_user.id,
                    "sender_username": current_user.username,
                    "sender_display_name": current_user.display_name,
                    "sender_avatar": current_user.avatar_url,
                    "content": f"📢 {content}",
                    "message_type": "text",
                    "is_deleted": False,
                    "is_edited": False,
                    "created_at": msg.created_at.isoformat()
                    if msg.created_at
                    else None,
                    "attachments": [],
                    "reactions": [],
                    "status": "sent",
                },
            },
            member_ids=_member_ids(db, conv.id),
        )
        reached.append(conv.id)
    db.commit()
    return success_response({"reached": reached}, f"Announced to {len(reached)} groups")
