from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Message
from app.models.community import Community, CommunityGroup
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


def _community_to_dict(db: Session, c: Community):
    links = db.query(CommunityGroup).filter_by(community_id=c.id).all()
    groups = []
    for link in links:
        conv = db.query(Conversation).filter_by(id=link.conversation_id).first()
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
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "groups": groups,
    }


def _get_visible(db: Session, community_id: int, user_id: int):
    """Community if the user owns it or sits in one of its groups."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id != user_id:
        linked = {
            g.conversation_id
            for g in db.query(CommunityGroup).filter_by(community_id=c.id).all()
        }
        mine = _my_group_ids(db, user_id)
        if not (linked & mine):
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
    visible = Community.owner_id == current_user.id
    if linked_ids:
        visible = or_(visible, Community.id.in_(linked_ids))
    rows = (
        db.query(Community)
        .filter(visible)
        .order_by(Community.id.desc())
        .limit(limit)
        .all()
    )
    return success_response([_community_to_dict(db, c) for c in rows])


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
    c = Community(
        owner_id=current_user.id,
        name=name[:100],
        description=description,
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c), "Community created")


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
    if new_name is not None:
        c.name = new_name[:100]
    if has_description:
        c.description = new_description
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c), "Community updated")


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
    return success_response(_community_to_dict(db, c), "Group added")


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
    return success_response(_community_to_dict(db, c), "Group removed")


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
