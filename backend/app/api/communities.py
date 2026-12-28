import json
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Message
# Importing these models here also registers their tables with
# Base.metadata before main.create_tables() runs (routers are imported
# before that call), so new tables are created additively on Postgres
# and SQLite alike.
from app.models.community import (
    Community,
    CommunityAnnouncement,
    CommunityAnnouncementReaction,
    CommunityGroup,
    CommunityMember,
    CommunityMute,
)
from app.schemas.common import success_response

router = APIRouter(prefix="/api/communities", tags=["communities"])

# Frontend caps community descriptions at 500 chars (CommunitiesPanel
# maxLength); enforce the same bound server-side so direct API writes
# cannot bypass it.
MAX_DESCRIPTION_LENGTH = 500
MAX_RULES_LENGTH = 2000
MAX_TAGS = 8
MAX_TAG_LENGTH = 24
COMMUNITY_CATEGORIES = (
    "Study",
    "Work",
    "Gaming",
    "Sports",
    "Music",
    "Tech",
    "Local",
    "Family",
    "Faith",
    "Other",
)
AVATAR_THEMES = ("violet", "ocean", "sunset", "forest", "rose", "gold", "slate")
JOIN_MODES = ("open", "approval")
ANNOUNCEMENT_REACTIONS = ("❤️", "👍", "🎉", "🙏", "🔥")
# Roles with real access. 'pending' (join request) grants none.
ACCESS_ROLES = ("owner", "admin", "member", "linked")
MANAGE_ROLES = ("owner", "admin")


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


def _clean_rules(value):
    if value is None:
        return None
    rules = value.strip()
    if len(rules) > MAX_RULES_LENGTH:
        raise HTTPException(status_code=400, detail="Rules too long")
    return rules or None


def _clean_category(value):
    if value is None:
        return None
    cat = value.strip()
    if not cat:
        return None
    for known in COMMUNITY_CATEGORIES:
        if cat.lower() == known.lower():
            return known
    if len(cat) > 30:
        raise HTTPException(status_code=400, detail="Category too long")
    return cat


def _clean_tags(value):
    """Accept a list of strings or a comma string; store JSON list.

    Normalized: trimmed, lowercased, leading # dropped, deduped,
    max 8 tags of max 24 chars. Returns JSON text or None."""
    if value is None:
        return None
    if isinstance(value, str):
        raw = value.split(",")
    elif isinstance(value, list):
        raw = value
    else:
        raise HTTPException(status_code=400, detail="Tags must be a list")
    tags = []
    for item in raw:
        if not isinstance(item, str):
            raise HTTPException(status_code=400, detail="Tags must be text")
        tag = item.strip().lstrip("#").strip().lower()
        if not tag:
            continue
        if len(tag) > MAX_TAG_LENGTH:
            raise HTTPException(status_code=400, detail="Tag too long")
        if tag not in tags:
            tags.append(tag)
    if len(tags) > MAX_TAGS:
        raise HTTPException(
            status_code=400, detail=f"At most {MAX_TAGS} tags allowed"
        )
    return json.dumps(tags) if tags else None


def _tags_list(c: Community) -> list:
    try:
        parsed = json.loads(c.tags) if c.tags else []
    except (ValueError, TypeError):
        return []
    return [t for t in parsed if isinstance(t, str)] if isinstance(parsed, list) else []


def _clean_url(value, field: str):
    """Avatar/cover/media URL: http(s) or a same-origin /uploads path.

    Rejects javascript:/data: and other schemes so a stored URL can
    never become an XSS vector when rendered as img/a href."""
    if value is None:
        return None
    url = value.strip()
    if not url:
        return None
    if len(url) > 500:
        raise HTTPException(status_code=400, detail=f"{field} too long")
    if url.startswith(("https://", "http://", "/uploads/")):
        return url
    raise HTTPException(status_code=400, detail=f"Invalid {field}")


def _clean_choice(value, choices, field: str):
    if value is None:
        return None
    choice = value.strip().lower()
    if not choice:
        return None
    if choice not in choices:
        raise HTTPException(status_code=400, detail=f"Invalid {field}")
    return choice


def _profile_fields(payload: dict) -> dict:
    """Validate the Phase 21 profile fields present in payload.

    Returns {column: cleaned_value} for keys actually supplied, so a
    PATCH that omits a field never clears it. Raises before mutation.
    """
    out = {}
    if "category" in payload:
        out["category"] = _clean_category(
            _string_field(payload, "category", "Category must be a string")
        )
    if "tags" in payload:
        out["tags"] = _clean_tags(payload.get("tags"))
    if "rules" in payload:
        out["rules"] = _clean_rules(
            _string_field(payload, "rules", "Rules must be a string")
        )
    if "avatar_url" in payload:
        out["avatar_url"] = _clean_url(
            _string_field(payload, "avatar_url", "Avatar must be a string"),
            "avatar_url",
        )
    if "cover_url" in payload:
        out["cover_url"] = _clean_url(
            _string_field(payload, "cover_url", "Cover must be a string"),
            "cover_url",
        )
    if "avatar_theme" in payload:
        out["avatar_theme"] = _clean_choice(
            _string_field(payload, "avatar_theme", "Theme must be a string"),
            AVATAR_THEMES,
            "avatar_theme",
        )
    if "join_mode" in payload:
        out["join_mode"] = _clean_choice(
            _string_field(payload, "join_mode", "Join mode must be a string"),
            JOIN_MODES,
            "join_mode",
        )
    return out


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


def _member_row(db: Session, community_id: int, user_id: int):
    return (
        db.query(CommunityMember)
        .filter_by(community_id=community_id, user_id=user_id)
        .first()
    )


def _role(db: Session, c: Community, user_id: int):
    """'owner' | 'admin' | 'member' | 'pending' | 'linked' | None.

    Owner is implicitly a member. 'pending' is a join-approval request:
    it grants NO access (announcements/groups/roster stay gated).
    """
    if c.owner_id is not None and c.owner_id == user_id:
        return "owner"
    row = _member_row(db, c.id, user_id)
    if row is not None:
        if (row.status or "active") == "pending":
            return "pending"
        return "admin" if row.role == "admin" else "member"
    linked = set(_linked_group_ids(db, c.id))
    if linked and (linked & _my_group_ids(db, user_id)):
        return "linked"
    return None


def _has_access(role) -> bool:
    return role in ACCESS_ROLES


def _can_manage(role) -> bool:
    return role in MANAGE_ROLES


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
        for r in db.query(CommunityMember.user_id)
        .filter(
            CommunityMember.community_id == c.id,
            or_(
                CommunityMember.status.is_(None),
                CommunityMember.status == "active",
            ),
        )
        .all()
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


def _communities_to_dict(db: Session, rows: list, user_id: int = None) -> list:
    """Phase 42 batched community serialization.

    The per-row serializer issued ~9 queries per community (linked
    groups, role, per-group conversation + member count, mute, pending
    count, member-id sets) — 93 queries for a 10-community list, and
    discover serialized up to 500 rows before slicing to the page.
    This serves any number of rows from a fixed set of IN/group-by
    queries and shapes byte-identical dicts (same role, gating, counts
    and ordering rules as _role/_member_user_ids).
    """
    rows = list(rows)
    if not rows:
        return []
    cids = [c.id for c in rows]

    linked_by_community: dict = {cid: [] for cid in cids}
    for cid, conv_id in (
        db.query(CommunityGroup.community_id, CommunityGroup.conversation_id)
        .filter(CommunityGroup.community_id.in_(cids))
        .order_by(CommunityGroup.id)
        .all()
    ):
        linked_by_community[cid].append(conv_id)
    all_linked = [conv_id for ids in linked_by_community.values() for conv_id in ids]

    my_member_rows = {}
    my_group_ids: set = set()
    muted_ids: set = set()
    if user_id is not None:
        my_member_rows = {
            r.community_id: r
            for r in db.query(CommunityMember)
            .filter(
                CommunityMember.community_id.in_(cids),
                CommunityMember.user_id == user_id,
            )
            .all()
        }
        my_group_ids = _my_group_ids(db, user_id)
        muted_ids = {
            r[0]
            for r in db.query(CommunityMute.community_id)
            .filter(
                CommunityMute.community_id.in_(cids),
                CommunityMute.user_id == user_id,
            )
            .all()
        }

    def _role_for(c):
        if user_id is None:
            return None
        if c.owner_id is not None and c.owner_id == user_id:
            return "owner"
        row = my_member_rows.get(c.id)
        if row is not None:
            if (row.status or "active") == "pending":
                return "pending"
            return "admin" if row.role == "admin" else "member"
        linked = set(linked_by_community.get(c.id, []))
        if linked and (linked & my_group_ids):
            return "linked"
        return None

    roles = {c.id: _role_for(c) for c in rows}

    convs_by_id = {}
    conv_member_counts: dict = {}
    conv_member_users: dict = {}
    if all_linked:
        convs_by_id = {
            conv.id: conv
            for conv in db.query(Conversation)
            .filter(Conversation.id.in_(all_linked))
            .all()
        }
        for conv_id, n in (
            db.query(ConversationMember.conversation_id, func.count(ConversationMember.id))
            .filter(ConversationMember.conversation_id.in_(all_linked))
            .group_by(ConversationMember.conversation_id)
            .all()
        ):
            conv_member_counts[conv_id] = n
        for conv_id, uid in (
            db.query(ConversationMember.conversation_id, ConversationMember.user_id)
            .filter(ConversationMember.conversation_id.in_(all_linked))
            .distinct()
            .all()
        ):
            conv_member_users.setdefault(conv_id, set()).add(uid)

    active_members: dict = {}
    for cid, uid in (
        db.query(CommunityMember.community_id, CommunityMember.user_id)
        .filter(
            CommunityMember.community_id.in_(cids),
            or_(
                CommunityMember.status.is_(None),
                CommunityMember.status == "active",
            ),
        )
        .all()
    ):
        active_members.setdefault(cid, set()).add(uid)

    pending_counts: dict = {}
    if any(_can_manage(r) for r in roles.values()):
        for cid, n in (
            db.query(CommunityMember.community_id, func.count(CommunityMember.id))
            .filter(
                CommunityMember.community_id.in_(cids),
                CommunityMember.status == "pending",
            )
            .group_by(CommunityMember.community_id)
            .all()
        ):
            pending_counts[cid] = n

    out = []
    for c in rows:
        linked_ids = linked_by_community.get(c.id, [])
        role = roles[c.id]
        groups = []
        # A public community's card/detail metadata is visible to
        # non-members, but its linked groups are not: only people with
        # access see them (a pending join request grants none).
        if _has_access(role):
            for conv_id in linked_ids:
                conv = convs_by_id.get(conv_id)
                if not conv:
                    continue
                groups.append(
                    {
                        "id": conv.id,
                        "title": conv.title,
                        "avatar_url": conv.avatar_url,
                        "member_count": conv_member_counts.get(conv.id, 0),
                    }
                )
        member_ids = set(active_members.get(c.id, set()))
        if c.owner_id is not None:
            member_ids.add(c.owner_id)
        for conv_id in linked_ids:
            member_ids.update(conv_member_users.get(conv_id, set()))
        out.append(
            {
                "id": c.id,
                "name": c.name,
                "description": c.description,
                "owner_id": c.owner_id,
                "is_public": bool(c.is_public),
                "category": c.category,
                "tags": _tags_list(c),
                "rules": c.rules,
                "avatar_url": c.avatar_url,
                "cover_url": c.cover_url,
                "avatar_theme": c.avatar_theme,
                "join_mode": c.join_mode or "open",
                "role": role,
                # Explicitly joined (or owner/admin). 'linked' access is
                # reported via role, not as joined, because there is no
                # join to undo.
                "joined": role in ("owner", "admin", "member"),
                "muted": bool(
                    user_id is not None and _has_access(role) and c.id in muted_ids
                ),
                # Only owner/admins learn how many join requests wait.
                "pending_count": pending_counts.get(c.id, 0)
                if _can_manage(role)
                else 0,
                # The invite code is a secret: only the owner ever
                # receives it.
                "invite_code": c.invite_code if role == "owner" else None,
                "invite_expires_at": (
                    c.invite_expires_at.isoformat()
                    if role == "owner" and c.invite_expires_at
                    else None
                ),
                "invite_max_uses": c.invite_max_uses if role == "owner" else None,
                "invite_uses": (c.invite_uses or 0) if role == "owner" else None,
                "member_count": len(member_ids),
                "group_count": len(linked_ids),
                "created_at": c.created_at.isoformat() if c.created_at else None,
                "groups": groups,
            }
        )
    return out


def _community_to_dict(db: Session, c: Community, user_id: int = None):
    # Single-row path shares the batch implementation (no divergence).
    return _communities_to_dict(db, [c], user_id)[0]

def _get_visible(db: Session, community_id: int, user_id: int):
    """Community if the user may read its announcements: owner, joined
    member, or in one of its linked groups. Public non-members may see
    the card/detail metadata but not announcements until they join."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    role = _role(db, c, user_id)
    if not _has_access(role):
        if role == "pending":
            raise HTTPException(
                status_code=403,
                detail="Your join request is waiting for approval",
            )
        if c.is_public:
            raise HTTPException(
                status_code=403,
                detail="Join this community to read its announcements",
            )
        raise HTTPException(status_code=403, detail="Not a community member")
    return c


def _get_or_404(db: Session, community_id: int) -> Community:
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    return c


def _require_manage(db: Session, c: Community, user_id: int) -> str:
    role = _role(db, c, user_id)
    if not _can_manage(role):
        # Private communities stay unconfirmed to outsiders.
        if not c.is_public and not _has_access(role) and role != "pending":
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner or an admin can do this"
        )
    return role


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
    return success_response(_communities_to_dict(db, rows, current_user.id))


@router.get("/discover")
def discover_communities(
    q: str = Query("", max_length=100),
    category: str = Query("", max_length=30),
    tag: str = Query("", max_length=24),
    sort: str = Query("newest", max_length=20),
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Public communities anyone signed in may find and join.

    Private communities never appear here. Sort is explicit and honest:
    'newest' (default) or 'members' (real deduplicated member count) —
    no trending/popularity ranking is computed or implied. Search covers
    name, description, category and tags; category/tag filter exactly.
    """
    if sort not in ("newest", "members"):
        raise HTTPException(status_code=400, detail="Invalid sort")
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
                func.lower(func.coalesce(Community.category, "")).like(
                    func.lower(pattern)
                ),
                func.lower(func.coalesce(Community.tags, "")).like(
                    func.lower(pattern)
                ),
            )
        )
    cat = (category or "").strip()
    if cat:
        query = query.filter(
            func.lower(func.coalesce(Community.category, "")) == cat.lower()
        )
    wanted_tag = (tag or "").strip().lstrip("#").lower()
    # The 500-row scan window is only needed when Python must filter by
    # tag or rank by member count; plain newest pages limit in SQL.
    scan = 500 if (wanted_tag or sort == "members") else limit
    rows = query.order_by(Community.id.desc()).limit(scan).all()
    if wanted_tag:
        rows = [c for c in rows if wanted_tag in _tags_list(c)]
    if sort == "members":
        # Member ranking needs every candidate's count, but the batched
        # serializer makes that a fixed query set instead of ~9/row.
        dicts = _communities_to_dict(db, rows, current_user.id)
        dicts.sort(key=lambda d: (-(d["member_count"] or 0), -d["id"]))
        return success_response(dicts[:limit])
    # Phase 42: newest order is already final — slice BEFORE serializing
    # (was serializing up to 500 rows to return at most `limit`).
    return success_response(_communities_to_dict(db, rows[:limit], current_user.id))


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
    owner) succeeds without creating a duplicate member row.

    Approval-mode communities record a pending request instead; access
    opens only when the owner/an admin approves. Linked-group members
    who join explicitly become real members (so they keep access if
    they later leave the group)."""
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    role = _role(db, c, current_user.id)
    if role in ("owner", "admin", "member"):
        return success_response(
            _community_to_dict(db, c, current_user.id), "Already a member"
        )
    if role == "pending":
        return success_response(
            _community_to_dict(db, c, current_user.id),
            "Join request already waiting for approval",
        )
    if not c.is_public:
        if role == "linked":
            raise HTTPException(
                status_code=403,
                detail="This community is private; you see it through a linked group",
            )
        # Do not confirm a private community exists to outsiders.
        raise HTTPException(status_code=404, detail="Community not found")
    approval = (c.join_mode or "open") == "approval"
    db.add(
        CommunityMember(
            community_id=c.id,
            user_id=current_user.id,
            role="member",
            status="pending" if approval else "active",
        )
    )
    try:
        db.commit()
    except IntegrityError:
        # Concurrent join won the unique constraint; that is still joined.
        db.rollback()
    db.refresh(c)
    return success_response(
        _community_to_dict(db, c, current_user.id),
        "Join request sent" if approval else "Joined",
    )


def _leave_community(db: Session, community_id: int, current_user: User):
    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    if c.owner_id == current_user.id:
        raise HTTPException(
            status_code=400,
            detail=(
                "The owner cannot leave their community. "
                "Transfer ownership or delete the community instead."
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
    db.query(CommunityMute).filter_by(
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
    profile = _profile_fields(payload)
    c = Community(
        owner_id=current_user.id,
        name=name[:100],
        description=description,
        # Private unless the owner explicitly opts in at creation.
        is_public=bool(is_public),
        **profile,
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
    c = _get_or_404(db, community_id)
    # Owner or admin may edit details/visibility/join mode.
    _require_manage(db, c, current_user.id)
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
    # A non-bool visibility value is rejected before anything mutates.
    new_is_public = _bool_field(payload, "is_public")
    profile = _profile_fields(payload)
    if new_name is not None:
        c.name = new_name[:100]
    if has_description:
        c.description = new_description
    if new_is_public is not None:
        c.is_public = new_is_public
    for field, value in profile.items():
        setattr(c, field, value)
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
    ann_ids = [
        r[0]
        for r in db.query(CommunityAnnouncement.id)
        .filter_by(community_id=c.id)
        .all()
    ]
    if ann_ids:
        db.query(CommunityAnnouncementReaction).filter(
            CommunityAnnouncementReaction.announcement_id.in_(ann_ids)
        ).delete(synchronize_session=False)
    db.query(CommunityAnnouncement).filter_by(community_id=c.id).delete()
    db.query(CommunityMute).filter_by(community_id=c.id).delete()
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
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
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
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
    db.query(CommunityGroup).filter_by(
        community_id=c.id, conversation_id=conv_id
    ).delete()
    db.commit()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Group removed")


# ── Phase 21: members, roles, invites, mute, report ─────────────────


def _roster(db: Session, c: Community, viewer_id: int) -> dict:
    """Complete deduplicated roster: owner + explicit members + linked
    group members, each once, strongest role wins. Online is masked by
    each member's own presence privacy (presence_for_viewers)."""
    from app.utils.privacy import presence_for_viewers

    linked_ids = _linked_group_ids(db, c.id)
    roles: dict = {}
    joined_at: dict = {}
    if c.owner_id is not None:
        roles[c.owner_id] = "owner"
    for row in db.query(CommunityMember).filter_by(community_id=c.id).all():
        if (row.status or "active") == "pending":
            continue
        roles[row.user_id] = "admin" if row.role == "admin" else "member"
        joined_at[row.user_id] = row.joined_at
    if linked_ids:
        for (uid,) in (
            db.query(ConversationMember.user_id)
            .filter(ConversationMember.conversation_id.in_(linked_ids))
            .distinct()
            .all()
        ):
            roles.setdefault(uid, "linked")
    users = {
        u.id: u
        for u in db.query(User).filter(User.id.in_(list(roles) or [-1])).all()
    }
    presences = presence_for_viewers(
        db, viewer_id=viewer_id, targets=list(users.values())
    )
    rank = {"owner": 0, "admin": 1, "member": 2, "linked": 3}
    members = []
    for uid, role in roles.items():
        u = users.get(uid)
        if u is None:
            continue
        pres = presences.get(uid, {})
        members.append(
            {
                "user_id": uid,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "role": role,
                "is_online": bool(pres.get("is_online")),
                "last_seen": pres.get("last_seen"),
                "joined_at": (
                    joined_at[uid].isoformat()
                    if joined_at.get(uid)
                    else None
                ),
            }
        )
    members.sort(
        key=lambda m: (
            rank.get(m["role"], 9),
            (m["display_name"] or m["username"] or "").lower(),
        )
    )
    return {"members": members, "total": len(members)}


@router.get("/{community_id}/members")
def community_members(
    community_id: int,
    q: str = Query("", max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Complete roster for people with access. Pending join requests are
    included only for the owner/admins who decide them."""
    c = _get_visible(db, community_id, current_user.id)
    role = _role(db, c, current_user.id)
    data = _roster(db, c, current_user.id)
    needle = (q or "").strip().lower()
    if needle:
        data["members"] = [
            m
            for m in data["members"]
            if needle in (m["display_name"] or "").lower()
            or needle in (m["username"] or "").lower()
        ]
    pending = []
    if _can_manage(role):
        rows = (
            db.query(CommunityMember)
            .filter_by(community_id=c.id, status="pending")
            .order_by(CommunityMember.id.asc())
            .all()
        )
        users = {
            u.id: u
            for u in db.query(User)
            .filter(User.id.in_([r.user_id for r in rows] or [-1]))
            .all()
        }
        for r in rows:
            u = users.get(r.user_id)
            if u is None:
                continue
            if needle and needle not in (u.display_name or "").lower() \
                    and needle not in (u.username or "").lower():
                continue
            pending.append(
                {
                    "user_id": u.id,
                    "username": u.username,
                    "display_name": u.display_name,
                    "avatar_url": u.avatar_url,
                    "role": "pending",
                    "requested_at": (
                        r.joined_at.isoformat() if r.joined_at else None
                    ),
                }
            )
    data["pending"] = pending
    return success_response(data)


@router.post("/{community_id}/members/{user_id}/approve")
def approve_member(
    community_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
    row = _member_row(db, c.id, user_id)
    if row is None or (row.status or "active") != "pending":
        raise HTTPException(status_code=404, detail="No pending request")
    row.status = "active"
    db.commit()
    return success_response(
        _community_to_dict(db, c, current_user.id), "Member approved"
    )


@router.post("/{community_id}/members/{user_id}/reject")
def reject_member(
    community_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
    row = _member_row(db, c.id, user_id)
    if row is None or (row.status or "active") != "pending":
        raise HTTPException(status_code=404, detail="No pending request")
    db.delete(row)
    db.commit()
    return success_response(
        _community_to_dict(db, c, current_user.id), "Request rejected"
    )


@router.patch("/{community_id}/members/{user_id}")
def set_member_role(
    community_id: int,
    user_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Promote/demote: owner only. Target must be an active explicit
    member (linked-group-only people join first, then can be promoted)."""
    c = _get_or_404(db, community_id)
    if c.owner_id != current_user.id:
        if not c.is_public and not _has_access(_role(db, c, current_user.id)):
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner can change roles"
        )
    new_role = _clean_choice(
        _string_field(payload, "role", "Role must be a string"),
        ("admin", "member"),
        "role",
    )
    if new_role is None:
        raise HTTPException(status_code=400, detail="Role required")
    if user_id == c.owner_id:
        raise HTTPException(status_code=400, detail="The owner keeps their role")
    row = _member_row(db, c.id, user_id)
    if row is None or (row.status or "active") != "active":
        raise HTTPException(
            status_code=404,
            detail="That person is not a joined member of this community",
        )
    row.role = new_role
    db.commit()
    return success_response(
        _community_to_dict(db, c, current_user.id),
        "Promoted to admin" if new_role == "admin" else "Changed to member",
    )


@router.delete("/{community_id}/members/{user_id}")
def remove_member(
    community_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Remove a joined member. Owner may remove anyone except themselves;
    admins may remove plain members only. Linked-group access is not
    removed here — it follows the group."""
    c = _get_or_404(db, community_id)
    actor = _require_manage(db, c, current_user.id)
    if user_id == c.owner_id:
        raise HTTPException(status_code=400, detail="The owner cannot be removed")
    if user_id == current_user.id:
        raise HTTPException(
            status_code=400, detail="Use Leave community to remove yourself"
        )
    row = _member_row(db, c.id, user_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=(
                "That person is only here through a linked group; "
                "removing them from the group ends their access"
            ),
        )
    if actor == "admin" and row.role == "admin":
        raise HTTPException(
            status_code=403, detail="Admins cannot remove other admins"
        )
    db.delete(row)
    db.query(CommunityMute).filter_by(
        community_id=c.id, user_id=user_id
    ).delete()
    db.commit()
    return success_response(
        _community_to_dict(db, c, current_user.id), "Member removed"
    )


@router.post("/{community_id}/transfer")
def transfer_ownership(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner hands the community to an active joined member; the old
    owner stays on as an admin."""
    c = _get_or_404(db, community_id)
    if c.owner_id != current_user.id:
        if not c.is_public and not _has_access(_role(db, c, current_user.id)):
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner can transfer ownership"
        )
    target_id = payload.get("user_id")
    if not isinstance(target_id, int) or isinstance(target_id, bool):
        raise HTTPException(status_code=400, detail="user_id required")
    if target_id == current_user.id:
        raise HTTPException(status_code=400, detail="You already own this community")
    row = _member_row(db, c.id, target_id)
    if row is None or (row.status or "active") != "active":
        raise HTTPException(
            status_code=404,
            detail="Ownership can only go to a joined member",
        )
    # New owner needs no member row; old owner becomes an admin member.
    db.delete(row)
    old = _member_row(db, c.id, current_user.id)
    if old is None:
        db.add(
            CommunityMember(
                community_id=c.id,
                user_id=current_user.id,
                role="admin",
                status="active",
            )
        )
    else:
        old.role = "admin"
        old.status = "active"
    c.owner_id = target_id
    db.commit()
    db.refresh(c)
    return success_response(
        _community_to_dict(db, c, current_user.id), "Ownership transferred"
    )


def _invite_state(c: Community) -> dict:
    now = datetime.now(timezone.utc)
    expires = c.invite_expires_at
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    expired = bool(expires and expires <= now)
    exhausted = bool(
        c.invite_max_uses is not None
        and (c.invite_uses or 0) >= c.invite_max_uses
    )
    return {
        "code": c.invite_code,
        "expires_at": expires.isoformat() if expires else None,
        "max_uses": c.invite_max_uses,
        "uses": c.invite_uses or 0,
        "expired": expired,
        "exhausted": exhausted,
        "active": bool(c.invite_code) and not expired and not exhausted,
    }


@router.get("/{community_id}/invite")
def get_invite(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner-only invite state (the code itself is a secret)."""
    c = _get_or_404(db, community_id)
    if c.owner_id != current_user.id:
        if not c.is_public and not _has_access(_role(db, c, current_user.id)):
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner manages the invite link"
        )
    return success_response(_invite_state(c))


@router.post("/{community_id}/invite")
def create_invite(
    community_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create or regenerate the invite code (owner only). Regenerating
    immediately invalidates the old code. Optional expires_days (1-365)
    and max_uses (1-10000); omitted/null means no expiry / unlimited."""
    c = _get_or_404(db, community_id)
    if c.owner_id != current_user.id:
        if not c.is_public and not _has_access(_role(db, c, current_user.id)):
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner manages the invite link"
        )
    payload = payload or {}
    expires_days = payload.get("expires_days")
    max_uses = payload.get("max_uses")
    for value, lo, hi, field in (
        (expires_days, 1, 365, "expires_days"),
        (max_uses, 1, 10000, "max_uses"),
    ):
        if value is not None and (
            not isinstance(value, int)
            or isinstance(value, bool)
            or not (lo <= value <= hi)
        ):
            raise HTTPException(status_code=400, detail=f"Invalid {field}")
    c.invite_code = secrets.token_urlsafe(18)
    c.invite_expires_at = (
        datetime.now(timezone.utc) + timedelta(days=expires_days)
        if expires_days
        else None
    )
    c.invite_max_uses = max_uses
    c.invite_uses = 0
    db.commit()
    db.refresh(c)
    return success_response(_invite_state(c), "Invite link ready")


@router.delete("/{community_id}/invite")
def revoke_invite(
    community_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = _get_or_404(db, community_id)
    if c.owner_id != current_user.id:
        if not c.is_public and not _has_access(_role(db, c, current_user.id)):
            raise HTTPException(status_code=404, detail="Community not found")
        raise HTTPException(
            status_code=403, detail="Only the owner manages the invite link"
        )
    c.invite_code = None
    c.invite_expires_at = None
    c.invite_max_uses = None
    c.invite_uses = 0
    db.commit()
    return success_response(_invite_state(c), "Invite link revoked")


def _community_by_invite(db: Session, code: str, check_state: bool = True) -> Community:
    code = (code or "").strip()
    c = (
        db.query(Community).filter_by(invite_code=code).first()
        if code
        else None
    )
    if c is None:
        raise HTTPException(status_code=404, detail="Invite not found")
    if not check_state:
        return c
    state = _invite_state(c)
    if state["expired"]:
        raise HTTPException(status_code=410, detail="This invite has expired")
    if state["exhausted"]:
        raise HTTPException(
            status_code=410, detail="This invite has reached its use limit"
        )
    return c


@router.get("/invite/{code}")
def invite_preview(
    code: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Preview an invite (works for private communities — that is the
    point of the code). Metadata only: no groups, roster or code echo."""
    c = _community_by_invite(db, code)
    data = _community_to_dict(db, c, current_user.id)
    data["invite_code"] = None
    data["invite_expires_at"] = None
    data["invite_max_uses"] = None
    data["invite_uses"] = None
    data["groups"] = []
    return success_response(data)


@router.post("/invite/{code}/join")
def join_via_invite(
    code: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Join via invite code, including private communities. An invite
    bypasses join approval (the owner issued it). Uses are counted only
    for genuinely new joins, never for existing members re-opening it."""
    c = _community_by_invite(db, code, check_state=False)
    role = _role(db, c, current_user.id)
    if role in ("owner", "admin", "member"):
        return success_response(
            _community_to_dict(db, c, current_user.id), "Already a member"
        )
    _community_by_invite(db, code)  # expiry / use-limit for new joins
    row = _member_row(db, c.id, current_user.id)
    if row is not None:  # pending request -> invite approves it
        row.status = "active"
    else:
        db.add(
            CommunityMember(
                community_id=c.id,
                user_id=current_user.id,
                role="member",
                status="active",
            )
        )
    c.invite_uses = (c.invite_uses or 0) + 1
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
    db.refresh(c)
    return success_response(_community_to_dict(db, c, current_user.id), "Joined")


@router.post("/{community_id}/mute")
def mute_community(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mute/unmute announcement notifications for me, server-side so it
    syncs across devices. Anyone with access may mute."""
    c = _get_visible(db, community_id, current_user.id)
    muted = _bool_field(payload, "muted")
    if muted is None:
        raise HTTPException(status_code=400, detail="muted must be true or false")
    existing = (
        db.query(CommunityMute)
        .filter_by(community_id=c.id, user_id=current_user.id)
        .first()
    )
    if muted and existing is None:
        db.add(CommunityMute(community_id=c.id, user_id=current_user.id))
    elif not muted and existing is not None:
        db.delete(existing)
    db.commit()
    return success_response(
        _community_to_dict(db, c, current_user.id),
        "Community muted" if muted else "Community unmuted",
    )


@router.post("/{community_id}/report")
def report_community(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Report the community, or one member (target_user_id), into the
    platform moderation queue. Duplicate open reports from the same
    reporter for the same target+reason return the existing report."""
    from app.models.report import REPORT_REASONS, Report

    c = db.query(Community).filter_by(id=community_id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Community not found")
    role = _role(db, c, current_user.id)
    if not c.is_public and not _has_access(role):
        raise HTTPException(status_code=404, detail="Community not found")
    reason = str(payload.get("reason") or "").strip().lower()
    if reason not in REPORT_REASONS:
        raise HTTPException(status_code=400, detail="Invalid reason")
    details = payload.get("details")
    if details is not None and not isinstance(details, str):
        raise HTTPException(status_code=400, detail="Details must be text")
    target_user_id = payload.get("target_user_id")
    if target_user_id is not None:
        if not isinstance(target_user_id, int) or isinstance(target_user_id, bool):
            raise HTTPException(status_code=400, detail="Invalid target user")
        if target_user_id == current_user.id:
            raise HTTPException(status_code=400, detail="You cannot report yourself")
        if target_user_id not in _member_user_ids(db, c, _linked_group_ids(db, c.id)):
            raise HTTPException(
                status_code=404, detail="That person is not in this community"
            )
        target_type, target_id = "user", target_user_id
    else:
        target_type, target_id = "community", c.id
    existing = (
        db.query(Report)
        .filter_by(
            reporter_id=current_user.id,
            target_type=target_type,
            target_id=target_id,
            reason=reason,
            status="open",
        )
        .first()
    )
    if existing is not None:
        return success_response(
            {"id": existing.id, "status": existing.status},
            "Report already submitted",
        )
    row = Report(
        reporter_id=current_user.id,
        target_type=target_type,
        target_id=target_id,
        reason=reason,
        details=(details or "").strip()[:1000] or None,
        status="open",
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return success_response(
        {"id": row.id, "status": row.status}, "Report submitted"
    )


@router.get("/{community_id}/announcements")
def community_announcements(
    community_id: int,
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Announcement thread, newest last, pinned flagged.

    Announcements are rows (pin/edit/delete/react) that live only
    here — since Phase 22.2 they are never forwarded into linked
    groups. Pre-Phase-22.2 📢 group messages (legacy announcements
    and old fan-out copies) are merged in read-only
    (kind='legacy'), with copies of row announcements consumed so
    nothing shows twice and an edited/deleted announcement does not
    resurface from its old group copy. Group messages themselves
    are never touched.
    """
    c = _get_visible(db, community_id, current_user.id)
    links = db.query(CommunityGroup).filter_by(community_id=c.id).all()
    conv_ids = [g.conversation_id for g in links]
    titles = {
        conv.id: conv.title or "Group"
        for conv in db.query(Conversation).filter(Conversation.id.in_(conv_ids)).all()
    } if conv_ids else {}

    ann_rows = (
        db.query(CommunityAnnouncement)
        .filter(
            CommunityAnnouncement.community_id == c.id,
            or_(
                CommunityAnnouncement.is_deleted.is_(None),
                CommunityAnnouncement.is_deleted.is_(False),
            ),
        )
        .order_by(CommunityAnnouncement.id.desc())
        .limit(limit)
        .all()
    )
    reactions: dict = {}
    if ann_rows:
        for r in (
            db.query(CommunityAnnouncementReaction)
            .filter(
                CommunityAnnouncementReaction.announcement_id.in_(
                    [a.id for a in ann_rows]
                )
            )
            .all()
        ):
            bucket = reactions.setdefault(r.announcement_id, {})
            entry = bucket.setdefault(r.emoji, {"emoji": r.emoji, "count": 0, "mine": False})
            entry["count"] += 1
            if r.user_id == current_user.id:
                entry["mine"] = True

    legacy = []
    if conv_ids:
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
        legacy = list(seen.values())
        # Consume one legacy entry per row announcement: its old
        # fan-out copies. Exact sender+text first; then sender +
        # created within two minutes, so an announcement edited or
        # deleted after Phase 22.2 (its group copy deliberately
        # untouched) neither duplicates nor resurfaces here. Deleted
        # rows take part in matching only, never in the thread.
        deleted_rows = (
            db.query(CommunityAnnouncement)
            .filter(
                CommunityAnnouncement.community_id == c.id,
                CommunityAnnouncement.is_deleted.is_(True),
            )
            .order_by(CommunityAnnouncement.id.desc())
            .limit(limit)
            .all()
        )

        def _moment(dt):
            if dt is None:
                return None
            return dt.replace(tzinfo=None) if dt.tzinfo else dt

        for a in list(ann_rows) + deleted_rows:
            fanout = _fanout_text(a.content, a.media_url)
            hit = None
            for i, entry in enumerate(legacy):
                m = entry["msg"]
                if m.sender_id == a.sender_id and m.content == fanout:
                    hit = i
                    break
            if hit is None and (a.is_deleted or a.edited_at is not None):
                # Only edited/deleted rows need the time fallback:
                # their old copy no longer matches by text. A fresh
                # announcement must never swallow a manual 📢 group
                # message that merely happened near it in time.
                a_moment = _moment(a.created_at)
                for i, entry in enumerate(legacy):
                    m = entry["msg"]
                    m_moment = _moment(m.created_at)
                    if (
                        m.sender_id == a.sender_id
                        and a_moment is not None
                        and m_moment is not None
                        and abs((m_moment - a_moment).total_seconds()) <= 120
                    ):
                        hit = i
                        break
            if hit is not None:
                legacy.pop(hit)

    sender_ids = {a.sender_id for a in ann_rows if a.sender_id} | {
        e["msg"].sender_id for e in legacy if e["msg"].sender_id
    }
    senders = {
        u.id: u
        for u in db.query(User).filter(User.id.in_(sender_ids or [-1])).all()
    }

    def sender_fields(uid):
        u = senders.get(uid) if uid else None
        return {
            "sender_id": uid,
            "sender_username": u.username if u else None,
            "sender_display_name": u.display_name if u else None,
            "sender_avatar": u.avatar_url if u else None,
        }

    thread = []
    for a in ann_rows:
        thread.append(
            {
                "id": a.id,
                "announcement_id": a.id,
                "kind": "announcement",
                "text": a.content,
                "media_url": a.media_url,
                "media_type": a.media_type,
                "media_name": getattr(a, "media_name", None),
                "media_size": getattr(a, "media_size", None),
                "is_pinned": bool(a.is_pinned),
                "is_edited": a.edited_at is not None,
                "reactions": sorted(
                    reactions.get(a.id, {}).values(),
                    key=lambda r: (-r["count"], r["emoji"]),
                ),
                # Announcements are not sent to groups (Phase 22.2).
                "groups": [],
                "created_at": a.created_at.isoformat() if a.created_at else None,
                **sender_fields(a.sender_id),
            }
        )
    for entry in legacy:
        m = entry["msg"]
        text = (
            (m.content or "")[2:].strip()
            if (m.content or "").startswith("📢 ")
            else (m.content or "")
        )
        thread.append(
            {
                "id": f"legacy-{m.id}",
                "announcement_id": None,
                "kind": "legacy",
                "text": text,
                "media_url": None,
                "media_type": None,
                "media_name": None,
                "media_size": None,
                "is_pinned": False,
                "is_edited": False,
                "reactions": [],
                "groups": entry["groups"],
                "created_at": m.created_at.isoformat() if m.created_at else None,
                **sender_fields(m.sender_id),
            }
        )
    thread.sort(key=lambda t: (t["created_at"] or "", str(t["id"])))
    return success_response(thread[-limit:])


def _fanout_text(content: str, media_url=None) -> str:
    text = f"📢 {content}"
    if media_url:
        text = f"{text}\n{media_url}"
    return text


def _notify_announcement(db, c, ann, sender):
    """WS + push to everyone with community access (Phase 22.2).

    Announcements no longer fan out into linked groups, so the
    community event is now the only live signal: owner, explicitly
    joined members and linked-group members all get it (each once),
    except the sender and anyone who muted this community. Pending
    join requests get nothing. Returns how many were targeted."""
    member_ids = _member_user_ids(db, c, _linked_group_ids(db, c.id))
    muted_ids = {
        r[0]
        for r in db.query(CommunityMute.user_id)
        .filter_by(community_id=c.id)
        .all()
    }
    targets = sorted(
        uid for uid in member_ids if uid != sender.id and uid not in muted_ids
    )
    if not targets:
        return 0
    event = {
        "type": "community.announcement",
        "payload": {
            "community_id": c.id,
            "community_name": c.name,
            "announcement_id": ann.id,
            "sender_id": sender.id,
            "sender_display_name": sender.display_name,
            "text": ann.content[:200],
        },
    }
    from app.api.messages import _broadcast_soon

    _broadcast_soon(0, event, member_ids=targets)

    # Offline push, fire-and-forget with its own session (request db
    # closes on response). Community mute already applied above.
    try:
        from app.websocket.manager import manager

        offline = [uid for uid in targets if not manager.is_online(uid)]
    except Exception:
        offline = targets
    if offline:
        title = f"{c.name} announcement"[:120]
        body = ann.content[:140]
        data = {"type": "community_announcement", "community_id": c.id}

        async def _push():
            from app.database.connection import SessionLocal
            from app.utils.fcm import notify_user_tokens

            pdb = SessionLocal()
            try:
                for uid in offline:
                    await notify_user_tokens(pdb, uid, title, body, data=data, category="community")
            except Exception as e:
                print(f"[communities] announcement push failed: {e}")
            finally:
                pdb.close()

        try:
            from app.websocket.manager import manager

            manager.spawn(_push())
        except Exception:
            pass
    return len(targets)


@router.post("/{community_id}/announce")
def announce_to_community(
    community_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner/admin announcement: stored as a row in the community
    announcements area only — never forwarded to linked groups
    (Phase 22.2). Everyone with community access is notified by
    WebSocket + offline push unless they muted the community."""
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
    content = (
        _string_field(payload, "content", "Announcement text must be a string") or ""
    ).strip()
    if not content:
        raise HTTPException(status_code=400, detail="Announcement text required")
    if len(content) > 2000:
        raise HTTPException(status_code=400, detail="Announcement too long")
    media_url = _clean_url(
        _string_field(payload, "media_url", "Media must be a string"), "media_url"
    )
    media_type = _clean_choice(
        _string_field(payload, "media_type", "Media type must be a string"),
        ("image", "video", "file"),
        "media_type",
    )
    if media_url and not media_type:
        media_type = "image"
    # Phase 22.1 file cards: original filename + size, bounded and
    # only stored alongside real media. Name is display-only.
    media_name = _string_field(payload, "media_name", "Media name must be a string")
    if media_name is not None:
        media_name = media_name.replace("\\", "/").rsplit("/", 1)[-1].strip()[:255] or None
    media_size = payload.get("media_size")
    if media_size is not None:
        if isinstance(media_size, bool) or not isinstance(media_size, int) or not 0 <= media_size <= 15 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Invalid media_size")

    ann = CommunityAnnouncement(
        community_id=c.id,
        sender_id=current_user.id,
        content=content,
        media_url=media_url,
        media_type=media_type if media_url else None,
        media_name=media_name if media_url else None,
        media_size=media_size if media_url else None,
    )
    db.add(ann)
    db.flush()

    db.commit()
    db.refresh(ann)
    notified = _notify_announcement(db, c, ann, current_user)
    return success_response(
        # reached stays for older clients: always empty now, because
        # announcements are not sent to any group.
        {"reached": [], "notified_members": notified, "announcement_id": ann.id},
        "Announcement posted",
    )


def _get_announcement(db: Session, community_id: int, announcement_id: int):
    ann = (
        db.query(CommunityAnnouncement)
        .filter_by(id=announcement_id, community_id=community_id)
        .first()
    )
    if ann is None or ann.is_deleted:
        raise HTTPException(status_code=404, detail="Announcement not found")
    return ann


@router.patch("/{community_id}/announcements/{announcement_id}")
def edit_announcement(
    community_id: int,
    announcement_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Edit my own announcement. Group messages are never touched;
    an old pre-22.2 fan-out copy keeps its original text in its
    group and stays consumed in this thread."""
    c = _get_visible(db, community_id, current_user.id)
    ann = _get_announcement(db, c.id, announcement_id)
    if ann.sender_id != current_user.id:
        raise HTTPException(
            status_code=403, detail="Only the sender can edit this announcement"
        )
    content = (
        _string_field(payload, "content", "Announcement text must be a string") or ""
    ).strip()
    if not content:
        raise HTTPException(status_code=400, detail="Announcement text required")
    if len(content) > 2000:
        raise HTTPException(status_code=400, detail="Announcement too long")
    ann.content = content
    ann.edited_at = datetime.now(timezone.utc)
    db.commit()
    return success_response({"id": ann.id}, "Announcement updated")


@router.delete("/{community_id}/announcements/{announcement_id}")
def delete_announcement(
    community_id: int,
    announcement_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete an announcement (sender, owner or admin) from the
    announcements area only. Group messages — including any old
    pre-22.2 fan-out copy — stay untouched."""
    c = _get_visible(db, community_id, current_user.id)
    ann = _get_announcement(db, c.id, announcement_id)
    role = _role(db, c, current_user.id)
    if ann.sender_id != current_user.id and not _can_manage(role):
        raise HTTPException(
            status_code=403, detail="Only the sender or an admin can delete this"
        )
    ann.is_deleted = True
    ann.is_pinned = False
    db.commit()
    return success_response({"id": ann.id}, "Announcement deleted")


@router.post("/{community_id}/announcements/{announcement_id}/pin")
def pin_announcement(
    community_id: int,
    announcement_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Pin/unpin (owner/admin). Body {pinned: true|false}; omitted toggles."""
    c = _get_or_404(db, community_id)
    _require_manage(db, c, current_user.id)
    ann = _get_announcement(db, c.id, announcement_id)
    pinned = _bool_field(payload or {}, "pinned")
    ann.is_pinned = (not bool(ann.is_pinned)) if pinned is None else pinned
    db.commit()
    return success_response(
        {"id": ann.id, "is_pinned": bool(ann.is_pinned)},
        "Announcement pinned" if ann.is_pinned else "Announcement unpinned",
    )


@router.post("/{community_id}/announcements/{announcement_id}/reactions")
def react_announcement(
    community_id: int,
    announcement_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Toggle my emoji reaction on an announcement."""
    c = _get_visible(db, community_id, current_user.id)
    ann = _get_announcement(db, c.id, announcement_id)
    emoji = (_string_field(payload, "emoji", "Emoji must be a string") or "").strip()
    if emoji not in ANNOUNCEMENT_REACTIONS:
        raise HTTPException(status_code=400, detail="Invalid reaction")
    existing = (
        db.query(CommunityAnnouncementReaction)
        .filter_by(
            announcement_id=ann.id, user_id=current_user.id, emoji=emoji
        )
        .first()
    )
    if existing is not None:
        db.delete(existing)
        mine = False
    else:
        db.add(
            CommunityAnnouncementReaction(
                announcement_id=ann.id, user_id=current_user.id, emoji=emoji
            )
        )
        mine = True
    db.commit()
    count = (
        db.query(CommunityAnnouncementReaction)
        .filter_by(announcement_id=ann.id, emoji=emoji)
        .count()
    )
    return success_response(
        {"emoji": emoji, "count": count, "mine": mine},
        "Reaction added" if mine else "Reaction removed",
    )
