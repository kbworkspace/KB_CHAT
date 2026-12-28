from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import or_, and_, desc, func
from typing import List, Optional
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User, BlockedUser
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Message
from app.schemas.conversation import ConversationCreate, GroupUpdate
from app.schemas.common import success_response
from app.utils.privacy import can_start_dm, presence_for_viewers
from app.services.errors import service_route
from app.services import groups as group_service

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


def _is_member(db: Session, conv_id: int, user_id: int) -> bool:
    return (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=user_id)
        .first()
        is not None
    )


def _get_member_ids(db: Session, conv_id: int):
    return [
        m.user_id
        for m in db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    ]


def conversation_to_dict(db: Session, conv: Conversation, current_user_id: int):
    members = db.query(ConversationMember).filter_by(conversation_id=conv.id).all()
    # Phase 42: one IN query for every member user (was one query per
    # member — 33 queries for a 25-member group), then masked presence
    # (online/last-seen privacy scopes). Member order preserved.
    _user_ids = {m.user_id for m in members}
    _users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(_user_ids)).all()}
        if _user_ids
        else {}
    )
    member_users = [
        (m, _users_by_id[m.user_id]) for m in members if m.user_id in _users_by_id
    ]
    presences = presence_for_viewers(
        db, viewer_id=current_user_id, targets=[u for _, u in member_users]
    )
    member_out = [
        {
            "id": m.id,
            "user_id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "avatar_url": u.avatar_url,
            "role": m.role,
            "is_online": presences[u.id]["is_online"],
            "last_seen": presences[u.id]["last_seen"],
        }
        for m, u in member_users
    ]
    my_membership = next((m for m in members if m.user_id == current_user_id), None)
    _cleared = my_membership.cleared_before_id or 0 if my_membership else 0
    # last message (visible to me: above my clear-chat marker)
    last_msg = (
        db.query(Message)
        .filter(
            Message.conversation_id == conv.id,
            Message.is_deleted == False,
            Message.id > _cleared,
        )
        .order_by(desc(Message.created_at))
        .first()
    )
    last_msg_dict = None
    if last_msg:
        # Sender is normally a member (already loaded above); only a
        # departed sender needs the extra lookup.
        sender = _users_by_id.get(last_msg.sender_id) if last_msg.sender_id else None
        if sender is None and last_msg.sender_id:
            sender = db.query(User).filter_by(id=last_msg.sender_id).first()
        last_msg_dict = {
            "id": last_msg.id,
            # Never leak ciphertext — or burn-once secrets — into previews.
            # A burned view-once reads "Opened" for everyone (sender included:
            # the content is wiped globally on first view, like WhatsApp).
            "content": "Message deleted"
            if last_msg.is_deleted
            else (
                "🔒 Encrypted message"
                if last_msg.is_encrypted
                else (
                    "👁 Opened"
                    if last_msg.view_once and last_msg.viewed_once
                    else (
                        "👁 View-once message"
                        if last_msg.view_once and current_user_id != last_msg.sender_id
                        else last_msg.content
                    )
                )
            ),
            "sender_id": last_msg.sender_id,
            "sender_username": sender.username if sender else None,
            "created_at": last_msg.created_at.isoformat()
            if last_msg.created_at
            else None,
            "message_type": last_msg.message_type,
        }
    # unread count: messages after last_read_message_id and clear marker
    unread = 0
    if my_membership and my_membership.last_read_message_id is not None:
        unread = (
            db.query(Message)
            .filter(
                Message.conversation_id == conv.id,
                Message.id > my_membership.last_read_message_id,
                Message.id > _cleared,
                Message.sender_id != current_user_id,
                Message.is_deleted == False,
            )
            .count()
        )
    elif my_membership:
        unread = (
            db.query(Message)
            .filter(
                Message.conversation_id == conv.id,
                Message.sender_id != current_user_id,
                Message.is_deleted == False,
                Message.id > _cleared,
            )
            .count()
        )

    # title/avatar logic for 1-1
    title = conv.title
    avatar = conv.avatar_url
    if not conv.is_group:
        other = None
        for m in members:
            if m.user_id != current_user_id:
                u = _users_by_id.get(m.user_id)
                if u:
                    other = u
                    break
        if other:
            title = other.display_name
            avatar = other.avatar_url
        else:
            title = title or "Unknown"

    return {
        "id": conv.id,
        "is_group": conv.is_group,
        "title": title,
        "description": conv.description,
        "avatar_url": avatar,
        "icon": getattr(conv, "icon", None),
        "created_by": conv.created_by,
        "created_at": conv.created_at.isoformat() if conv.created_at else None,
        "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
        "members": member_out,
        "last_message": last_msg_dict,
        "unread_count": unread,
        # Phase 27: lets the client snapshot where unread began (divider)
        # before opening the chat advances the read cursor.
        "last_read_message_id": my_membership.last_read_message_id
        if my_membership
        else None,
        "is_muted": my_membership.is_muted if my_membership else False,
        "muted_until": my_membership.muted_until.isoformat()
        if my_membership and my_membership.muted_until
        else None,
        "is_pinned": my_membership.is_pinned
        if my_membership and hasattr(my_membership, "is_pinned")
        else False,
        "is_archived": my_membership.is_archived
        if my_membership and hasattr(my_membership, "is_archived")
        else False,
        "is_favorite": my_membership.is_favorite
        if my_membership and hasattr(my_membership, "is_favorite")
        else False,
        "disappearing_seconds": getattr(conv, "disappearing_seconds", None),
        "only_admins_can_send": bool(
            getattr(conv, "only_admins_can_send", False) or False
        ),
        "slow_mode_seconds": getattr(conv, "slow_mode_seconds", None) or None,
        "pet": group_service.pet_state(conv) if conv.is_group else None,
    }


@router.get("")
def list_conversations(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    search: Optional[str] = Query(None),
    include_archived: bool = Query(False),
    filter: Optional[str] = Query(None),
    # Optional window (mirrors saved.py's bound, but opt-in): default None
    # preserves the legacy full-list contract exactly — the frontend sidebar
    # renders/searches/counts badges over the whole array, so capping by
    # default would silently break it. A default cap needs a frontend
    # pagination decision (lead); until then only explicit callers window.
    limit: Optional[int] = Query(None, ge=1, le=500),
):
    # get conversation ids where user is member
    member_rows = db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    # filter out archived if not included
    if not include_archived:
        member_rows = [r for r in member_rows if not getattr(r, "is_archived", False)]
    # filter by pin/mute if requested
    if filter == "pinned":
        member_rows = [r for r in member_rows if getattr(r, "is_pinned", False)]
    elif filter == "muted":
        member_rows = [r for r in member_rows if r.is_muted]
    elif filter == "unread":
        # will filter after dict
        pass
    conv_ids = [r.conversation_id for r in member_rows]
    if not conv_ids:
        return success_response([])
    query = db.query(Conversation).filter(Conversation.id.in_(conv_ids))
    if limit is not None:
        # SQL-level window (saved.py pattern), applied ONLY when explicitly
        # requested. Pinned-first mirrors the final sort below so ?limit=N
        # is the first N of the default order; updated_at tracks last
        # activity (message send bumps it). id DESC keeps ties deterministic.
        # Note: search / filter=unread / blocked-user filtering below runs
        # within this window, so combined calls may return fewer than limit.
        convs = (
            query.join(
                ConversationMember,
                and_(
                    ConversationMember.conversation_id == Conversation.id,
                    ConversationMember.user_id == current_user.id,
                ),
            )
            .order_by(
                desc(ConversationMember.is_pinned),
                desc(Conversation.updated_at),
                desc(Conversation.id),
            )
            .limit(limit)
            .all()
        )
        # Bound every downstream batch query (members/users/last-message/
        # unread) to the window instead of the full membership list.
        conv_ids = [c.id for c in convs]
        if not conv_ids:
            return success_response([])
    else:
        convs = query.order_by(desc(Conversation.updated_at)).all()

    # Batch preload (single round-trips instead of N+1 per conversation):
    # all memberships, all involved users, latest message per conv, and all
    # unread counts. This endpoint was issuing 100+ sequential queries.
    from collections import defaultdict

    my_map = {m.conversation_id: m for m in member_rows}
    all_members = (
        db.query(ConversationMember)
        .filter(ConversationMember.conversation_id.in_(conv_ids))
        .all()
    )
    members_by_conv = defaultdict(list)
    user_ids = set()
    for m in all_members:
        members_by_conv[m.conversation_id].append(m)
        user_ids.add(m.user_id)
    user_map = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )

    # Latest VISIBLE message per conversation via index-backed max(id),
    # honoring each member's clear-chat marker.
    last_msg_map = {}
    last_ids = (
        db.query(Message.conversation_id, func.max(Message.id).label("mid"))
        .join(
            ConversationMember,
            and_(
                ConversationMember.conversation_id == Message.conversation_id,
                ConversationMember.user_id == current_user.id,
            ),
        )
        .filter(
            Message.conversation_id.in_(conv_ids),
            Message.is_deleted == False,  # noqa: E712
            Message.id > func.coalesce(ConversationMember.cleared_before_id, 0),
        )
        .group_by(Message.conversation_id)
        .all()
    )
    if last_ids:
        for m in (
            db.query(Message).filter(Message.id.in_([mid for _, mid in last_ids])).all()
        ):
            last_msg_map[m.conversation_id] = m

    # All unread counts in one grouped query (join against my membership for
    # the per-conversation read cursor; NULL cursor counts everything).
    unread_map = {}
    for cid, n in (
        db.query(ConversationMember.conversation_id, func.count(Message.id))
        .outerjoin(
            Message,
            and_(
                Message.conversation_id == ConversationMember.conversation_id,
                Message.id > func.coalesce(ConversationMember.last_read_message_id, 0),
                Message.id > func.coalesce(ConversationMember.cleared_before_id, 0),
                Message.sender_id != current_user.id,
                Message.is_deleted == False,  # noqa: E712
            ),
        )
        .filter(
            ConversationMember.user_id == current_user.id,
            ConversationMember.conversation_id.in_(conv_ids),
        )
        .group_by(ConversationMember.conversation_id)
        .all()
    ):
        unread_map[cid] = n

    # Masked presence for every listed member in one batched lookup.
    presences = presence_for_viewers(
        db, viewer_id=current_user.id, targets=list(user_map.values())
    )

    def _member_out(m):
        u = user_map.get(m.user_id)
        if not u:
            return None
        return {
            "id": m.id,
            "user_id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "avatar_url": u.avatar_url,
            "role": m.role,
            "is_online": presences[u.id]["is_online"],
            "last_seen": presences[u.id]["last_seen"],
        }

    def _batched_dict(c):
        members = members_by_conv.get(c.id, [])
        member_out = [d for d in (_member_out(m) for m in members) if d]
        last_msg = last_msg_map.get(c.id)
        last_msg_dict = None
        if last_msg:
            sender = user_map.get(last_msg.sender_id) if last_msg.sender_id else None
            last_msg_dict = {
                "id": last_msg.id,
                # Never leak ciphertext — or burn-once secrets — into previews.
                "content": "Message deleted"
                if last_msg.is_deleted
                else (
                    "🔒 Encrypted message"
                    if last_msg.is_encrypted
                    else (
                        "👁 Opened"
                        if last_msg.view_once and last_msg.viewed_once
                        else (
                            "👁 View-once message"
                            if last_msg.view_once
                            and current_user.id != last_msg.sender_id
                            else last_msg.content
                        )
                    )
                ),
                "sender_id": last_msg.sender_id,
                "sender_username": sender.username if sender else None,
                "created_at": last_msg.created_at.isoformat()
                if last_msg.created_at
                else None,
            }
        my_membership = my_map.get(c.id)
        title = c.title
        avatar = c.avatar_url
        if not c.is_group:
            other = None
            for m in members:
                if m.user_id != current_user.id:
                    other = user_map.get(m.user_id)
                    if other:
                        break
            if other:
                title = other.display_name
                avatar = other.avatar_url
            else:
                title = title or "Unknown"
        return {
            "id": c.id,
            "is_group": c.is_group,
            "title": title,
            "description": c.description,
            "avatar_url": avatar,
            "icon": getattr(c, "icon", None),
            "created_by": c.created_by,
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "updated_at": c.updated_at.isoformat() if c.updated_at else None,
            "members": member_out,
            "last_message": last_msg_dict,
            "unread_count": unread_map.get(c.id, 0),
            # Phase 27: unread-divider snapshot cursor (see conversation_to_dict).
            "last_read_message_id": my_membership.last_read_message_id
            if my_membership
            else None,
            "is_muted": my_membership.is_muted if my_membership else False,
            "muted_until": my_membership.muted_until.isoformat()
            if my_membership and my_membership.muted_until
            else None,
            "is_pinned": my_membership.is_pinned if my_membership else False,
            "is_archived": my_membership.is_archived if my_membership else False,
            "is_favorite": my_membership.is_favorite if my_membership else False,
            "disappearing_seconds": getattr(c, "disappearing_seconds", None),
            "only_admins_can_send": bool(
                getattr(c, "only_admins_can_send", False) or False
            ),
            "slow_mode_seconds": getattr(c, "slow_mode_seconds", None) or None,
            "pet": group_service.pet_state(c) if c.is_group else None,
        }

    # Hide 1-1 chats with blocked users (either direction) from the list.
    blocked_ids: set = set()
    for b in (
        db.query(BlockedUser)
        .filter(
            (BlockedUser.blocker_id == current_user.id)
            | (BlockedUser.blocked_id == current_user.id)
        )
        .all()
    ):
        blocked_ids.add(
            b.blocked_id if b.blocker_id == current_user.id else b.blocker_id
        )

    result = []
    for c in convs:
        if not c.is_group and blocked_ids:
            other = next(
                (
                    m.user_id
                    for m in members_by_conv.get(c.id, [])
                    if m.user_id != current_user.id
                ),
                None,
            )
            if other in blocked_ids:
                continue
        d = _batched_dict(c)
        if search:
            s = search.lower()
            if (
                s not in (d["title"] or "").lower()
                and s not in (d["description"] or "").lower()
            ):
                if (
                    not d["last_message"]
                    or s not in (d["last_message"]["content"] or "").lower()
                ):
                    continue
        if filter == "unread" and d["unread_count"] == 0:
            continue
        result.append(d)
    # sort: pinned first, then by last message time
    result.sort(
        key=lambda x: (
            x.get("is_pinned", False),
            x["last_message"]["created_at"]
            if x["last_message"]
            else x["updated_at"] or "",
        ),
        reverse=True,
    )
    if limit is not None:
        result = result[:limit]
    return success_response(result)


@router.post("")
def create_conversation(
    payload: ConversationCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if payload.is_group:
        # Group creation (rules live in services/groups.py; the 1-1 branch
        # below stays here).
        conv, skipped = group_service.create_group(
            db,
            creator_id=current_user.id,
            title=payload.title,
            description=payload.description,
            member_ids=payload.member_ids,
            member_usernames=payload.member_usernames,
        )
        if payload.icon:
            conv.icon = payload.icon[:16]
        if payload.only_admins_can_send is not None:
            conv.only_admins_can_send = bool(payload.only_admins_can_send)
        if payload.icon or payload.only_admins_can_send is not None:
            db.commit()
            db.refresh(conv)
        msg = "Group created"
        if skipped:
            msg += f" ({', '.join(skipped[:3])} blocked by group privacy)"
        return success_response(conversation_to_dict(db, conv, current_user.id), msg)
    else:
        # 1-1
        target_user = None
        if payload.participant_id:
            target_user = db.query(User).filter_by(id=payload.participant_id).first()
        elif payload.participant_username:
            target_user = (
                db.query(User)
                .filter_by(username=payload.participant_username.lower())
                .first()
            )
        if not target_user:
            raise HTTPException(status_code=404, detail="Target user not found")
        if target_user.id == current_user.id:
            raise HTTPException(
                status_code=400, detail="Cannot create conversation with yourself"
            )
        blocked = (
            db.query(BlockedUser)
            .filter(
                (
                    (BlockedUser.blocker_id == current_user.id)
                    & (BlockedUser.blocked_id == target_user.id)
                )
                | (
                    (BlockedUser.blocker_id == target_user.id)
                    & (BlockedUser.blocked_id == current_user.id)
                )
            )
            .first()
        )
        if blocked:
            raise HTTPException(
                status_code=403, detail="You cannot start a chat with this user"
            )
        # check existing 1-1
        # find conversations where both are members and is_group False
        existing = (
            db.query(Conversation)
            .join(
                ConversationMember,
                Conversation.id == ConversationMember.conversation_id,
            )
            .filter(Conversation.is_group == False)
            .filter(ConversationMember.user_id.in_([current_user.id, target_user.id]))
            .all()
        )
        # need to find conv that has exactly those 2 members
        for conv in existing:
            members = (
                db.query(ConversationMember).filter_by(conversation_id=conv.id).all()
            )
            mids = set(m.user_id for m in members)
            if mids == {current_user.id, target_user.id} and len(mids) == 2:
                return success_response(
                    conversation_to_dict(db, conv, current_user.id),
                    "Conversation already exists",
                )
        # who_can_contact gates only a NEW DM (an existing one returned
        # above): "nobody" refuses, "contacts" needs a shared group.
        if not can_start_dm(db, sender_id=current_user.id, target=target_user):
            raise HTTPException(
                status_code=403, detail="This user is not accepting new chats"
            )
        # create new
        conv = Conversation(is_group=False, created_by=current_user.id)
        db.add(conv)
        db.flush()
        db.add(
            ConversationMember(
                conversation_id=conv.id, user_id=current_user.id, role="member"
            )
        )
        db.add(
            ConversationMember(
                conversation_id=conv.id, user_id=target_user.id, role="member"
            )
        )
        from app.api.settings import get_or_create_settings

        dflt = get_or_create_settings(db, current_user.id).default_disappearing
        if dflt:
            conv.disappearing_seconds = dflt
        db.commit()
        db.refresh(conv)
        return success_response(
            conversation_to_dict(db, conv, current_user.id), "Conversation created"
        )


@router.get("/{conv_id}")
def get_conversation(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    return success_response(conversation_to_dict(db, conv, current_user.id))


@router.get("/{conv_id}/media-summary")
def get_media_summary(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Phase 28 Contact Info counts for one conversation (members only).

    Counting rules (per message, deleted excluded everywhere, so a
    message with both a media type and a media attachment counts once):
    - media: message_type image/video, or an image/* / video/* attachment.
    - docs: message_type file, or a non-media attachment (mime not
      image/*, video/* or audio/* -- audio belongs to voice). A message
      already counted as media is never also a doc.
    - voice: message_type voice.
    - links: plain content containing http:// or https://. Encrypted
      messages are excluded (ciphertext is not searchable text); a link
      in a media caption counts as a link as well as media, like
      WhatsApp's separate Media / Links tabs.
    - total_messages: every non-deleted message in the conversation.
    Phase 33: all counts only include messages above the viewer's
    clear-chat watermark (cleared_before_id).
    """
    from sqlalchemy import exists, not_

    from app.models.message import Attachment

    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a member")

    # Phase 33: counts respect the viewer's clear-chat watermark, so
    # Contact Info does not report media/links/docs the viewer cleared.
    cleared = membership.cleared_before_id or 0
    base = db.query(func.count(Message.id)).filter(
        Message.conversation_id == conv_id,
        Message.is_deleted == False,  # noqa: E712
        Message.id > cleared,
    )

    def _attachment_exists(*mime_conds):
        return exists().where(
            Attachment.message_id == Message.id, *mime_conds
        )

    media_cond = or_(
        Message.message_type.in_(("image", "video")),
        _attachment_exists(
            or_(
                Attachment.mime_type.ilike("image/%"),
                Attachment.mime_type.ilike("video/%"),
            )
        ),
    )
    docs_cond = and_(
        not_(media_cond),
        or_(
            Message.message_type == "file",
            _attachment_exists(
                not_(Attachment.mime_type.ilike("image/%")),
                not_(Attachment.mime_type.ilike("video/%")),
                not_(Attachment.mime_type.ilike("audio/%")),
            ),
        ),
    )
    links_cond = and_(
        Message.is_encrypted.isnot(True),
        or_(
            Message.content.ilike("%http://%"),
            Message.content.ilike("%https://%"),
        ),
    )
    return success_response(
        {
            "media": base.filter(media_cond).scalar() or 0,
            "links": base.filter(links_cond).scalar() or 0,
            "docs": base.filter(docs_cond).scalar() or 0,
            "voice": base.filter(Message.message_type == "voice").scalar() or 0,
            "total_messages": base.scalar() or 0,
        }
    )


@router.get("/{conv_id}/media")
def get_conversation_media(
    conv_id: int,
    limit: int = Query(500, ge=1, le=1000),
    before_attachment_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Phase 37.1 — every photo/video in this conversation for viewer
    navigation (prev/next across the whole chat, not one message).

    Members only. Deleted, view-once, encrypted and clear-chat-cleared
    media are excluded — navigation must never surface what the chat
    itself withholds. Chronological (oldest first); page backwards with
    before_attachment_id when has_more. Each item carries the metadata
    Details needs (size/type) plus sender/date/reaction state so the
    viewer chrome and reply target follow the displayed item.
    """
    from app.models.message import Attachment, MessageReaction

    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a member")
    cleared = membership.cleared_before_id or 0

    q = (
        db.query(Attachment, Message, User)
        .join(Message, Attachment.message_id == Message.id)
        .outerjoin(User, Message.sender_id == User.id)
        .filter(
            Message.conversation_id == conv_id,
            Message.is_deleted == False,  # noqa: E712
            Message.id > cleared,
            or_(Message.view_once.is_(None), Message.view_once == False),  # noqa: E712
            or_(Message.is_encrypted.is_(None), Message.is_encrypted == False),  # noqa: E712
            or_(
                Attachment.mime_type.ilike("image/%"),
                Attachment.mime_type.ilike("video/%"),
            ),
        )
    )
    if before_attachment_id is not None:
        q = q.filter(Attachment.id < before_attachment_id)
    # Newest page first internally, returned oldest-first for navigation.
    rows = q.order_by(desc(Attachment.id)).limit(limit + 1).all()
    has_more = len(rows) > limit
    rows = list(reversed(rows[:limit]))

    msg_ids = sorted({m.id for _a, m, _u in rows})
    reactions = {}
    my_reactions = {}
    if msg_ids:
        for r in (
            db.query(MessageReaction)
            .filter(MessageReaction.message_id.in_(msg_ids))
            .all()
        ):
            reactions.setdefault(r.message_id, {})[r.emoji] = (
                reactions.setdefault(r.message_id, {}).get(r.emoji, 0) + 1
            )
            if r.user_id == current_user.id:
                my_reactions.setdefault(r.message_id, []).append(r.emoji)

    items = []
    for att, msg, sender in rows:
        counts = reactions.get(msg.id, {})
        summary = "  ".join(
            f"{emoji} {count}"
            for emoji, count in sorted(counts.items(), key=lambda kv: -kv[1])[:3]
        )
        content = (msg.content or "").strip()
        caption = (
            content
            if content and content not in ("Image", "Video")
            and not content.startswith(("Voice ", "Video "))
            else None
        )
        items.append(
            {
                "attachment_id": att.id,
                "message_id": msg.id,
                "conversation_id": conv_id,
                "filename": att.filename,
                "original_filename": att.original_filename,
                "file_path": att.file_path,
                "file_size": att.file_size,
                "mime_type": att.mime_type,
                "cloudinary_url": att.cloudinary_url,
                "sender_id": msg.sender_id,
                "sender_name": (
                    (sender.display_name or sender.username) if sender else None
                ),
                "is_own": msg.sender_id == current_user.id,
                "caption": caption,
                "created_at": msg.created_at.isoformat() if msg.created_at else None,
                "reaction_summary": summary or None,
                "my_reactions": my_reactions.get(msg.id, []),
            }
        )
    return success_response(
        {
            "items": items,
            "has_more": has_more,
            "next_before_attachment_id": items[0]["attachment_id"] if has_more and items else None,
        }
    )


@router.delete("/{conv_id}")
def delete_conversation(
    conv_id: int,
    confirm: bool = Query(False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    if conv.is_group:
        my_membership = (
            db.query(ConversationMember)
            .filter_by(conversation_id=conv_id, user_id=current_user.id)
            .first()
        )
        if my_membership and my_membership.role == "owner":
            if not confirm:
                raise HTTPException(
                    status_code=400,
                    detail="Group deletion requires ?confirm=true. This will remove the group for all members.",
                )
            # Soft-delete: remove all memberships, messages stay but conversation is hidden
            db.query(ConversationMember).filter_by(conversation_id=conv_id).delete()
            db.query(Message).filter_by(conversation_id=conv_id).update(
                {"is_deleted": True}
            )
            # Poll has no is_deleted column: ORM-delete so option/vote
            # cascades fire (a bulk update here used to 500 the whole call).
            from app.models.poll import Poll as PollModel

            for p in db.query(PollModel).filter_by(conversation_id=conv_id).all():
                db.delete(p)
            db.delete(conv)
            db.commit()
            return success_response(None, "Group deleted")
        else:
            db.delete(my_membership)
            db.commit()
            remaining = (
                db.query(ConversationMember).filter_by(conversation_id=conv_id).count()
            )
            if remaining == 0:
                db.delete(conv)
                db.commit()
            return success_response(None, "Left conversation")
    else:
        my_membership = (
            db.query(ConversationMember)
            .filter_by(conversation_id=conv_id, user_id=current_user.id)
            .first()
        )
        if my_membership:
            db.delete(my_membership)
            db.commit()
            remaining = (
                db.query(ConversationMember).filter_by(conversation_id=conv_id).count()
            )
            if remaining == 0:
                db.delete(conv)
                db.commit()
        return success_response(None, "Conversation deleted")


@router.patch("/groups/{conv_id}")
@service_route
def update_group(
    conv_id: int,
    payload: GroupUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    M = group_service.MISSING
    conv = group_service.update_group_details(
        db,
        conv_id=conv_id,
        actor_id=current_user.id,
        title=payload.title if payload.title is not None else M,
        description=payload.description if payload.description is not None else M,
        avatar_url=payload.avatar_url if payload.avatar_url is not None else M,
        only_admins_can_send=payload.only_admins_can_send
        if payload.only_admins_can_send is not None
        else M,
        slow_mode_seconds=payload.slow_mode_seconds
        if payload.slow_mode_seconds is not None
        else M,
        pet_name=payload.pet_name if payload.pet_name is not None else M,
    )
    return success_response(
        conversation_to_dict(db, conv, current_user.id), "Group updated"
    )


@router.post("/groups/{conv_id}/members")
@service_route
def add_group_members(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv, added, skipped = group_service.add_group_members(
        db,
        conv_id=conv_id,
        actor_id=current_user.id,
        user_ids=payload.get("user_ids"),
        usernames=payload.get("usernames"),
    )
    msg = f"Added {added} members"
    if skipped:
        msg += f" ({', '.join(skipped[:3])} blocked by group privacy)"
    return success_response(conversation_to_dict(db, conv, current_user.id), msg)


@router.delete("/groups/{conv_id}/members/{user_id}")
@service_route
def remove_group_member(
    conv_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv, message = group_service.remove_group_member(
        db,
        conv_id=conv_id,
        actor_id=current_user.id,
        target_user_id=user_id,
        allow_self_leave=False,
    )
    return success_response(conversation_to_dict(db, conv, current_user.id), message)


@router.patch("/groups/{conv_id}/members/{user_id}")
@service_route
def set_group_member_role(
    conv_id: int,
    user_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv, role = group_service.set_group_member_role(
        db,
        conv_id=conv_id,
        actor_id=current_user.id,
        target_user_id=user_id,
        role=payload.get("role"),
    )
    return success_response(
        conversation_to_dict(db, conv, current_user.id),
        f"Member is now {role}",
    )


@router.post("/groups/{conv_id}/transfer")
@service_route
def transfer_group_ownership(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Owner hands ownership to another member (old owner becomes admin)."""
    target_id = payload.get("user_id")
    try:
        target_id = int(target_id) if target_id is not None else None
    except (TypeError, ValueError):
        target_id = None
    if not target_id:
        from app.services.errors import bad_request as _bad

        raise _bad("user_id required")
    conv = group_service.transfer_ownership(
        db,
        conv_id=conv_id,
        actor_id=current_user.id,
        target_user_id=target_id,
    )
    return success_response(
        conversation_to_dict(db, conv, current_user.id),
        "Ownership transferred",
    )


DISAPPEARING_CHOICES = (86400, 604800, 7776000)  # 24h, 7 days, 90 days


@router.patch("/{conv_id}/disappearing")
def set_disappearing(
    conv_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a participant")
    seconds = payload.get("seconds")
    if seconds is not None:
        try:
            seconds = int(seconds)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Invalid timer value")
        if seconds not in DISAPPEARING_CHOICES:
            raise HTTPException(
                status_code=400, detail="Timer must be 24 hours, 7 days or 90 days"
            )
    conv.disappearing_seconds = seconds
    db.commit()
    db.refresh(conv)
    return success_response(
        conversation_to_dict(db, conv, current_user.id),
        "Disappearing timer updated",
    )


@router.post("/{conv_id}/read")
def mark_read(
    conv_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    # payload may contain last_message_id
    last_id = None
    if payload and "last_message_id" in payload:
        last_id = payload["last_message_id"]
    else:
        last_msg = (
            db.query(Message)
            .filter_by(conversation_id=conv_id)
            .order_by(desc(Message.id))
            .first()
        )
        if last_msg:
            last_id = last_msg.id
    from app.utils.privacy import receipts_allowed

    if not receipts_allowed(db, current_user.id):
        # Opted out: acknowledge locally only, never store or broadcast.
        return success_response(
            {"last_read_message_id": last_id}, "Read receipts disabled"
        )
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if membership and last_id:
        membership.last_read_message_id = max(
            membership.last_read_message_id or 0, last_id
        )
        db.commit()
    return success_response({"last_read_message_id": last_id}, "Marked as read")


@router.post("/{conv_id}/unread")
def mark_unread(
    conv_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if membership:
        membership.last_read_message_id = None
        db.commit()
    return success_response(None, "Marked as unread")


@router.post("/{conv_id}/pin")
def pin_conversation(
    conv_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    mem = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    pinned = (payload or {}).get("pinned")
    if pinned is None:
        pinned = not getattr(mem, "is_pinned", False)
    mem.is_pinned = bool(pinned)
    db.commit()
    return success_response({"is_pinned": mem.is_pinned}, "Pin updated")


@router.post("/{conv_id}/archive")
def archive_conversation(
    conv_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _is_member(db, conv_id, current_user.id):
        raise HTTPException(status_code=403, detail="Not a member")
    mem = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    archived = (payload or {}).get("archived")
    if archived is None:
        archived = not getattr(mem, "is_archived", False)
    mem.is_archived = bool(archived)
    db.commit()
    return success_response({"is_archived": mem.is_archived}, "Archive updated")
