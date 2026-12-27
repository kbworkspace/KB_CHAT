from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import desc
from datetime import datetime, timezone
from app.database.connection import get_db
from app.auth.dependencies import get_current_user
from app.models.user import User, BlockedUser
from app.models.conversation import Conversation, ConversationMember
from app.models.message import Message, Attachment
from app.schemas.common import success_response
from app.utils.privacy import presence_for_viewer, presence_for_viewers
from app.api.settings import ENUM_FIELD_ALLOWLISTS
import json

router = APIRouter(prefix="/api", tags=["extended"])


# Forward message
@router.post("/messages/{message_id}/forward")
async def forward_message(
    message_id: int,
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg or msg.is_deleted:
        raise HTTPException(status_code=404, detail="Message not found")
    if msg.view_once:
        # A verbatim copy would carry someone else's burn-once secret into a
        # chat whose members must never receive it.
        raise HTTPException(
            status_code=400, detail="View-once messages cannot be forwarded"
        )
    if msg.is_encrypted:
        # Ciphertext is sealed to one (sender, recipient) device pair: copying
        # it elsewhere (without the flag/nonce context) renders as raw
        # Base64 on every client. Re-sealing needs the sender's device, so
        # forwarding stays plaintext-only in v1 — copy/paste the decrypted
        # text instead.
        raise HTTPException(
            status_code=400,
            detail="Encrypted messages cannot be forwarded. Copy the text instead.",
        )
    # check current user is member of original conversation
    if (
        not db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id, user_id=current_user.id)
        .first()
    ):
        raise HTTPException(status_code=403, detail="Not member of original")
    target_ids = payload.get("conversation_ids") or []
    if not target_ids and payload.get("conversation_id"):
        target_ids = [payload.get("conversation_id")]
    if not target_ids:
        raise HTTPException(status_code=400, detail="Target conversation required")
    from app.models.message import PassportHop

    # Passport chain: each hand forwards exactly once, journey is stamped.
    passport_root = None
    if bool(getattr(msg, "is_passport", False) or False) or getattr(
        msg, "passport_root_id", None
    ):
        passport_root = getattr(msg, "passport_root_id", None) or msg.id
        if (
            db.query(PassportHop)
            .filter_by(root_message_id=passport_root, user_id=current_user.id)
            .first()
        ):
            raise HTTPException(
                status_code=400, detail="You already passed this passport on"
            )
    created = []
    for cid in target_ids:
        if (
            not db.query(ConversationMember)
            .filter_by(conversation_id=cid, user_id=current_user.id)
            .first()
        ):
            continue
        if passport_root is not None and cid == msg.conversation_id:
            raise HTTPException(
                status_code=400, detail="Passports travel to a different chat"
            )
        new_msg = Message(
            conversation_id=cid,
            sender_id=current_user.id,
            content=msg.content,
            message_type=msg.message_type,
        )
        if passport_root is not None:
            new_msg.is_passport = True
            new_msg.passport_root_id = passport_root
        db.add(new_msg)
        db.flush()
        if passport_root is not None:
            db.add(
                PassportHop(
                    root_message_id=passport_root,
                    message_id=new_msg.id,
                    user_id=current_user.id,
                )
            )
        # copy attachments metadata? For now just reference original? We copy attachments if any
        for att in db.query(Attachment).filter_by(message_id=msg.id).all():
            new_att = Attachment(
                message_id=new_msg.id,
                uploader_id=current_user.id,
                filename=att.filename,
                original_filename=att.original_filename,
                file_path=att.file_path,
                file_size=att.file_size,
                mime_type=att.mime_type,
                # Phase 37.1: dropping this left forwarded photos with no
                # persistent URL — they displayed only via the original
                # row's redirect and Ask AI/download said "gone".
                cloudinary_url=att.cloudinary_url,
            )
            db.add(new_att)
        # update conv
        conv = db.query(Conversation).filter_by(id=cid).first()
        if conv:
            conv.updated_at = datetime.now(timezone.utc)
        created.append(cid)
    db.commit()
    # broadcast each
    from app.websocket.manager import manager

    for cid in created:
        # get last message in that conv (the forwarded one)
        last = (
            db.query(Message)
            .filter_by(conversation_id=cid)
            .order_by(desc(Message.id))
            .first()
        )
        if last:
            sender = db.query(User).filter_by(id=last.sender_id).first()
            payload_ws = {
                "id": last.id,
                "conversation_id": last.conversation_id,
                "sender_id": last.sender_id,
                "sender_username": sender.username if sender else None,
                "sender_display_name": sender.display_name if sender else None,
                "sender_avatar": sender.avatar_url if sender else None,
                "content": last.content,
                "message_type": last.message_type,
                "reply_to_id": None,
                "is_deleted": False,
                "is_edited": False,
                "is_passport": bool(getattr(last, "is_passport", False) or False),
                "passport_root_id": getattr(last, "passport_root_id", None),
                "created_at": last.created_at.isoformat() if last.created_at else None,
                "updated_at": last.updated_at.isoformat() if last.updated_at else None,
                "attachments": [],
                "reactions": [],
                "status": "sent",
            }
            member_ids = [
                m.user_id
                for m in db.query(ConversationMember)
                .filter_by(conversation_id=cid)
                .all()
            ]
            await manager.broadcast_to_conversation(
                cid,
                {"type": "message.new", "payload": payload_ws},
                member_ids=member_ids,
            )
    return success_response(
        {"forwarded_to": created}, f"Forwarded to {len(created)} conversations"
    )


# Message passport journey: every hand the chain passed through, in order.
@router.get("/messages/{message_id}/passport")
def passport_journey(
    message_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.message import PassportHop

    msg = db.query(Message).filter_by(id=message_id).first()
    if not msg or msg.is_deleted:
        raise HTTPException(status_code=404, detail="Message not found")
    root = getattr(msg, "passport_root_id", None) or (
        msg.id if getattr(msg, "is_passport", False) else None
    )
    if not root:
        raise HTTPException(status_code=400, detail="Not a passport message")
    if (
        not db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id, user_id=current_user.id)
        .first()
    ):
        raise HTTPException(status_code=403, detail="Not member of original")
    hops = (
        db.query(PassportHop)
        .filter_by(root_message_id=root)
        .order_by(PassportHop.id.asc())
        .all()
    )
    user_ids = list({h.user_id for h in hops if h.user_id})
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    return success_response(
        {
            "root_message_id": root,
            "hop_count": len(hops),
            "journey": [
                {
                    "user_id": h.user_id,
                    "display_name": users.get(h.user_id).display_name
                    if h.user_id and users.get(h.user_id)
                    else "Someone",
                    "username": users.get(h.user_id).username
                    if h.user_id and users.get(h.user_id)
                    else None,
                    "message_id": h.message_id,
                    "created_at": h.created_at.isoformat() if h.created_at else None,
                }
                for h in hops
            ],
        }
    )


# Clear chat - only soft-delete messages sent by the requesting user, not other members' messages
@router.post("/conversations/{conv_id}/clear")
def clear_chat(
    conv_id: int,
    scope: str = Query("mine", pattern="^(mine|all)$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    membership = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not membership:
        raise HTTPException(status_code=403, detail="Not a member")
    # Owner gate BEFORE any mutation (scope=all in groups).
    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if scope == "all" and conv and conv.is_group and membership.role != "owner":
        raise HTTPException(
            status_code=403, detail="Only group owner can clear all messages"
        )
    from sqlalchemy import func as _func, or_ as _or
    from app.models.event import GroupEvent
    from app.models.poll import Poll
    from app.models.prediction import Prediction
    from app.models.reminder import MessageReminder
    from app.models.saved import SavedMessage

    max_id = (
        db.query(_func.max(Message.id)).filter_by(conversation_id=conv_id).scalar() or 0
    )
    max_poll_id = (
        db.query(_func.max(Poll.id)).filter_by(conversation_id=conv_id).scalar() or 0
    )
    max_event_id = (
        db.query(_func.max(GroupEvent.id))
        .filter_by(conversation_id=conv_id)
        .scalar()
        or 0
    )
    max_prediction_id = (
        db.query(_func.max(Prediction.id))
        .filter_by(conversation_id=conv_id)
        .scalar()
        or 0
    )
    # Per-user clear: hide everything up to now FOR ME (no data deleted for
    # anyone else) and drop phantom unreads. Phase 31: polls too — clearing
    # the chat must not leave its old polls behind in the Polls panel.
    # Phase 33: events and predictions get the same watermark treatment
    # (each record type has its own id sequence).
    membership.cleared_before_id = max_id
    membership.cleared_polls_before_id = max_poll_id
    membership.cleared_events_before_id = max_event_id
    membership.cleared_predictions_before_id = max_prediction_id
    if (membership.last_read_message_id or 0) < max_id:
        membership.last_read_message_id = max_id

    # Phase 33: saved + pending reminders are per-user rows pointing at
    # cleared history, so clear removes them (mine: only the clearer's;
    # all: everyone's rows for this conversation). Fired reminders are
    # history and stay. Unsent SCHEDULED messages deliberately survive
    # both scopes: they are the sender's future intent in an own-only
    # panel, not a leak of cleared history, and no UI copy promises
    # clear cancels them — cancelling stays an explicit scheduled action.
    conv_message_ids = db.query(Message.id).filter(
        Message.conversation_id == conv_id
    )
    cleared_message_ids = conv_message_ids.filter(Message.id <= max_id)
    if scope == "all":
        deleted_saved = (
            db.query(SavedMessage)
            .filter(SavedMessage.message_id.in_(conv_message_ids))
            .delete(synchronize_session=False)
        )
        # Pending reminders for this chat: conv-scoped rows (including
        # message_id NULL — they still reference the cleared chat and
        # would fire its snippet/title) plus rows pointing at one of
        # this conversation's messages even if conversation_id is NULL.
        deleted_reminders = (
            db.query(MessageReminder)
            .filter(
                MessageReminder.fired == False,  # noqa: E712
                _or(
                    MessageReminder.conversation_id == conv_id,
                    MessageReminder.message_id.in_(conv_message_ids),
                ),
            )
            .delete(synchronize_session=False)
        )
    else:
        deleted_saved = (
            db.query(SavedMessage)
            .filter(
                SavedMessage.user_id == current_user.id,
                SavedMessage.message_id.in_(cleared_message_ids),
            )
            .delete(synchronize_session=False)
        )
        deleted_reminders = (
            db.query(MessageReminder)
            .filter(
                MessageReminder.user_id == current_user.id,
                MessageReminder.fired == False,  # noqa: E712
                _or(
                    (
                        (MessageReminder.conversation_id == conv_id)
                        & _or(
                            MessageReminder.message_id.is_(None),
                            MessageReminder.message_id <= max_id,
                        )
                    ),
                    MessageReminder.message_id.in_(cleared_message_ids),
                ),
            )
            .delete(synchronize_session=False)
        )

    deleted_count = 0
    deleted_polls = 0
    deleted_events = 0
    deleted_predictions = 0
    unpinned_count = 0
    if scope == "all":
        # "all" additionally deletes for everyone (owner-gated above):
        # messages soft-delete as before; polls/events/predictions are
        # removed outright (options/votes/responses cascade), matching
        # "clear for everyone". Pins come down for everyone too.
        deleted_count = (
            db.query(Message)
            .filter_by(conversation_id=conv_id)
            .update({"is_deleted": True})
        )
        unpinned_count = (
            db.query(Message)
            .filter_by(conversation_id=conv_id, is_pinned=True)
            .update({"is_pinned": False, "pinned_at": None})
        )
        for _poll in db.query(Poll).filter_by(conversation_id=conv_id).all():
            db.delete(_poll)
            deleted_polls += 1
        for _event in db.query(GroupEvent).filter_by(conversation_id=conv_id).all():
            db.delete(_event)
            deleted_events += 1
        for _pred in db.query(Prediction).filter_by(conversation_id=conv_id).all():
            db.delete(_pred)
            deleted_predictions += 1
    db.commit()
    return success_response(
        {
            "cleared_before_id": max_id,
            "cleared_polls_before_id": max_poll_id,
            "cleared_events_before_id": max_event_id,
            "cleared_predictions_before_id": max_prediction_id,
            "deleted_count": deleted_count,
            "deleted_polls": deleted_polls,
            "deleted_events": deleted_events,
            "deleted_predictions": deleted_predictions,
            "deleted_saved": deleted_saved,
            "deleted_reminders": deleted_reminders,
            "unpinned_count": unpinned_count,
        },
        "Chat cleared",
    )


def _blocked_pair(db: Session, a: int, b: int) -> bool:
    """True when either user blocked the other (1-1 chats only)."""
    return (
        db.query(BlockedUser)
        .filter(
            ((BlockedUser.blocker_id == a) & (BlockedUser.blocked_id == b))
            | ((BlockedUser.blocker_id == b) & (BlockedUser.blocked_id == a))
        )
        .first()
        is not None
    )


@router.post("/contacts/{user_id}/block")
def block_contact(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot block yourself")
    target = db.query(User).filter_by(id=user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    existing = (
        db.query(BlockedUser)
        .filter_by(blocker_id=current_user.id, blocked_id=user_id)
        .first()
    )
    if not existing:
        db.add(BlockedUser(blocker_id=current_user.id, blocked_id=user_id))
        db.commit()
    return success_response({"blocked": user_id}, "Contact blocked")


@router.post("/contacts/{user_id}/unblock")
def unblock_contact(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    (
        db.query(BlockedUser)
        .filter_by(blocker_id=current_user.id, blocked_id=user_id)
        .delete()
    )
    db.commit()
    return success_response({"unblocked": user_id}, "Contact unblocked")


@router.get("/contacts/blocked")
def blocked_list(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    rows = db.query(BlockedUser).filter_by(blocker_id=current_user.id).all()
    result = []
    for r in rows:
        u = db.query(User).filter_by(id=r.blocked_id).first()
        if not u:
            continue
        result.append(
            {
                "user_id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "blocked_at": r.created_at.isoformat() if r.created_at else None,
            }
        )
    return success_response(result)


# Export chat
EXPORT_DEFAULT_LIMIT = 2000
EXPORT_MAX_LIMIT = 5000


@router.get("/conversations/{conv_id}/export")
def export_chat(
    conv_id: int,
    format: str = Query("json", pattern="^(json|txt)$"),
    limit: int = Query(EXPORT_DEFAULT_LIMIT, ge=1, le=EXPORT_MAX_LIMIT),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    conv = db.query(Conversation).filter_by(id=conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    if (
        not db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    ):
        raise HTTPException(status_code=403, detail="Not a member")
    from sqlalchemy import func as _func

    total = (
        db.query(_func.count(Message.id)).filter_by(conversation_id=conv_id).scalar()
        or 0
    )
    # Newest-first window at the DB (bounded), reversed back to the legacy
    # oldest-first export order. Without a bound this loads the full history
    # plus per-row queries into one buffered response.
    msgs = (
        db.query(Message)
        .filter_by(conversation_id=conv_id)
        .order_by(desc(Message.created_at), desc(Message.id))
        .limit(limit)
        .all()
    )
    msgs.reverse()
    truncated = total > len(msgs)
    members = db.query(ConversationMember).filter_by(conversation_id=conv_id).all()
    # Batched lookups (were per-row User/Attachment queries: 2 per message).
    sender_ids = {m.sender_id for m in msgs if m.sender_id}
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(sender_ids)).all()}
        if sender_ids
        else {}
    )
    member_users = (
        {
            u.id: u
            for u in db.query(User)
            .filter(User.id.in_([m.user_id for m in members]))
            .all()
        }
        if members
        else {}
    )
    msg_ids = [m.id for m in msgs]
    atts_by_msg = {}
    if msg_ids:
        for a in db.query(Attachment).filter(Attachment.message_id.in_(msg_ids)).all():
            atts_by_msg.setdefault(a.message_id, []).append(a)
    # Build export data without sensitive info
    export_members = []
    for m in members:
        u = member_users.get(m.user_id)
        if u:
            export_members.append(
                {"username": u.username, "display_name": u.display_name, "role": m.role}
            )
    export_msgs = []
    for msg in msgs:
        sender = users_by_id.get(msg.sender_id) if msg.sender_id else None
        atts = atts_by_msg.get(msg.id, [])
        export_msgs.append(
            {
                "sender": sender.username if sender else "Unknown",
                "display_name": sender.display_name if sender else "Unknown",
                "content": "Message deleted"
                if msg.is_deleted
                else ("👁 View-once message" if msg.view_once else msg.content),
                "message_type": msg.message_type,
                "timestamp": msg.created_at.isoformat() if msg.created_at else None,
                "attachments": [
                    {
                        "filename": a.original_filename,
                        "mime_type": a.mime_type,
                        "size": a.file_size,
                    }
                    for a in atts
                ],
                "is_edited": msg.is_edited,
            }
        )
    if format == "txt":
        lines = []
        lines.append(f"Kronizen Export - Conversation {conv_id}")
        lines.append(f"Exported at: {datetime.now(timezone.utc).isoformat()}")
        lines.append(f"Is Group: {conv.is_group}, Title: {conv.title or 'Direct'}")
        lines.append(
            f"Members: {', '.join([m['display_name'] for m in export_members])}"
        )
        lines.append("-" * 40)
        for em in export_msgs:
            lines.append(
                f"[{em['timestamp']}] {em['display_name']} (@{em['sender']}): {em['content']}"
            )
            if em["attachments"]:
                for a in em["attachments"]:
                    lines.append(
                        f"  [Attachment: {a['filename']} ({a['mime_type']}, {a['size']} bytes)]"
                    )
        txt_content = "\n".join(lines)
        from fastapi.responses import PlainTextResponse

        return PlainTextResponse(
            txt_content,
            headers={
                "Content-Disposition": f"attachment; filename=kbchat_{conv_id}.txt"
            },
        )
    else:
        return success_response(
            {
                "conversation": {
                    "id": conv.id,
                    "is_group": conv.is_group,
                    "title": conv.title,
                    "members": export_members,
                },
                "messages": export_msgs,
                "exported_at": datetime.now(timezone.utc).isoformat(),
                "total": total,
                "limit": limit,
                "truncated": truncated,
            }
        )


# Conversation mute
@router.post("/conversations/{conv_id}/mute")
def mute_conversation(
    conv_id: int,
    payload: dict = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    mem = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv_id, user_id=current_user.id)
        .first()
    )
    if not mem:
        raise HTTPException(status_code=403, detail="Not a member")
    data = payload or {}
    muted = data.get("muted", True)
    mem.is_muted = bool(muted)
    mem.muted_until = None
    if muted and data.get("duration"):
        from datetime import datetime, timedelta, timezone

        durations = {"1h": 1, "8h": 8, "24h": 24, "7d": 168}
        hours = durations.get(data["duration"], 0)
        if hours > 0:
            mem.muted_until = datetime.now(timezone.utc) + timedelta(hours=hours)
    db.commit()
    return success_response(
        {
            "is_muted": mem.is_muted,
            "muted_until": mem.muted_until.isoformat() if mem.muted_until else None,
        },
        "Mute updated",
    )


# Profile status
@router.post("/users/me/status")
def set_profile_status(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    status_msg = payload.get("status_message", "").strip()
    if len(status_msg) > 100:
        raise HTTPException(status_code=400, detail="Status too long")
    current_user.status_message = status_msg or None
    current_user.status_expires_at = None
    if payload.get("expires_in"):
        from datetime import datetime, timedelta, timezone

        expires_map = {"1h": 1, "today": 24, "7d": 168}
        hours = expires_map.get(payload["expires_in"], 0)
        if hours > 0:
            current_user.status_expires_at = datetime.now(timezone.utc) + timedelta(
                hours=hours
            )
    db.commit()
    return success_response(
        {
            "status_message": current_user.status_message,
            "status_expires_at": current_user.status_expires_at.isoformat()
            if current_user.status_expires_at
            else None,
        },
        "Status updated",
    )


# Favorites
@router.post("/contacts/{user_id}/favorite")
def toggle_favorite(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.conversation import ConversationMember, Conversation

    # Find 1-1 conversation between current user and target
    my_convs = [
        m.conversation_id
        for m in db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    ]
    target_convs = [
        m.conversation_id
        for m in db.query(ConversationMember).filter_by(user_id=user_id).all()
    ]
    shared = set(my_convs) & set(target_convs)
    conv = None
    for cid in shared:
        c = db.query(Conversation).filter_by(id=cid, is_group=False).first()
        if c:
            conv = c
            break
    if not conv:
        raise HTTPException(status_code=404, detail="No conversation found")
    mem = (
        db.query(ConversationMember)
        .filter_by(conversation_id=conv.id, user_id=current_user.id)
        .first()
    )
    mem.is_favorite = not mem.is_favorite
    db.commit()
    return success_response({"is_favorite": mem.is_favorite}, "Updated")


@router.get("/contacts/favorites")
def get_favorites(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    member_convs = [
        m.conversation_id
        for m in db.query(ConversationMember)
        .filter_by(user_id=current_user.id, is_favorite=True)
        .all()
    ]
    if not member_convs:
        return success_response([])
    other_members = (
        db.query(ConversationMember)
        .filter(
            ConversationMember.conversation_id.in_(member_convs),
            ConversationMember.user_id != current_user.id,
        )
        .all()
    )
    user_ids = list(set(m.user_id for m in other_members))
    users = db.query(User).filter(User.id.in_(user_ids)).all() if user_ids else []
    out = []
    presences = presence_for_viewers(db, viewer_id=current_user.id, targets=users)
    for u in users:
        presence = presences[u.id]
        out.append(
            {
                "id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "is_online": presence["is_online"],
            }
        )
    return success_response(out)


# Get contacts (all users that have had conversation with current user or all users)
@router.get("/contacts")
def get_contacts(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    # contacts = users who share a conversation
    member_convs = [
        m.conversation_id
        for m in db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    ]
    if not member_convs:
        return success_response([])
    other_members = (
        db.query(ConversationMember)
        .filter(
            ConversationMember.conversation_id.in_(member_convs),
            ConversationMember.user_id != current_user.id,
        )
        .all()
    )
    user_ids = list(set(m.user_id for m in other_members))
    users = db.query(User).filter(User.id.in_(user_ids)).all() if user_ids else []
    result = []
    presences = presence_for_viewers(db, viewer_id=current_user.id, targets=users)
    for u in users:
        presence = presences[u.id]
        result.append(
            {
                "id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_url": u.avatar_url,
                "about": u.about,
                "is_online": presence["is_online"],
                "last_seen": presence["last_seen"],
            }
        )
    return success_response(result)


# Mark notification read etc. For now simple
@router.post("/notifications/mark-read")
def mark_notifications_read(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    # In V1, just mark all convs as read
    for mem in db.query(ConversationMember).filter_by(user_id=current_user.id).all():
        last_msg = (
            db.query(Message)
            .filter_by(conversation_id=mem.conversation_id)
            .order_by(desc(Message.id))
            .first()
        )
        if last_msg:
            mem.last_read_message_id = last_msg.id
    db.commit()
    return success_response(None, "All marked read")


# Recently contacted
@router.get("/recently-contacted")
def recently_contacted(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    member_convs = db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    conv_ids = [m.conversation_id for m in member_convs]
    if not conv_ids:
        return success_response([])
    convs = (
        db.query(Conversation)
        .filter(Conversation.id.in_(conv_ids))
        .order_by(desc(Conversation.updated_at))
        .limit(10)
        .all()
    )
    conv_ids = [c.id for c in convs]
    # Batch: one members query + one users query instead of two per chat.
    first_other_by_conv = {}
    for m in (
        db.query(ConversationMember)
        .filter(
            ConversationMember.conversation_id.in_(conv_ids),
            ConversationMember.user_id != current_user.id,
        )
        .all()
    ):
        first_other_by_conv.setdefault(m.conversation_id, m.user_id)
    users = (
        {
            u.id: u
            for u in db.query(User)
            .filter(User.id.in_(set(first_other_by_conv.values())))
            .all()
        }
        if first_other_by_conv
        else {}
    )
    result = []
    seen_users = [
        u for c in convs for u in [users.get(first_other_by_conv.get(c.id))] if u
    ]
    presences = presence_for_viewers(db, viewer_id=current_user.id, targets=seen_users)
    for c in convs:
        u = users.get(first_other_by_conv.get(c.id))
        if u:
            presence = presences[u.id]
            result.append(
                {
                    "id": u.id,
                    "username": u.username,
                    "display_name": u.display_name,
                    "avatar_url": u.avatar_url,
                    "is_online": presence["is_online"],
                }
            )
    return success_response(result)


# Privacy center
@router.get("/privacy")
def get_privacy_settings(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    from app.models.settings import UserSettings

    settings = db.query(UserSettings).filter_by(user_id=current_user.id).first()
    if not settings:
        settings = UserSettings(user_id=current_user.id)
        db.add(settings)
        db.commit()
        db.refresh(settings)
    return success_response(
        {
            "last_seen_visible": getattr(settings, "last_seen_visible", "everyone"),
            "online_status_visible": getattr(
                settings, "online_status_visible", "everyone"
            ),
            "read_receipts": getattr(settings, "read_receipts", True),
            "profile_visibility": getattr(settings, "profile_visibility", "everyone"),
            "status_visibility": getattr(settings, "status_visibility", "contacts"),
            "who_can_contact": getattr(settings, "who_can_contact", "everyone"),
            "notification_previews": getattr(settings, "notification_previews", True),
            "silence_unknown_callers": bool(
                getattr(settings, "silence_unknown_callers", False) or False
            ),
            "group_add_privacy": getattr(settings, "group_add_privacy", "everyone")
            or "everyone",
            # Phase 26
            "profile_photo_visibility": getattr(settings, "profile_photo_visibility", None),
            "about_visibility": getattr(settings, "about_visibility", None),
            "typing_indicators": getattr(settings, "typing_indicators", True) is not False,
            "status_default_audience": getattr(settings, "status_default_audience", None) or "contacts",
        }
    )


@router.patch("/privacy")
def update_privacy_settings(
    payload: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.settings import UserSettings

    settings = db.query(UserSettings).filter_by(user_id=current_user.id).first()
    if not settings:
        settings = UserSettings(user_id=current_user.id)
        db.add(settings)
    # Validate enum fields against the shared allowlists in settings.py
    # (ENUM_FIELD_ALLOWLISTS) before mutating anything, so a rejected
    # PATCH applies nothing. Unknown scopes fall back to "everyone"
    # server-side, so storing a typo would silently widen visibility.
    updates = {}
    for key in [
        "last_seen_visible",
        "online_status_visible",
        "read_receipts",
        "profile_visibility",
        "status_visibility",
        "who_can_contact",
        "notification_previews",
        "silence_unknown_callers",
        "group_add_privacy",
        "profile_photo_visibility",
        "about_visibility",
        "typing_indicators",
        "status_default_audience",
    ]:
        if key in payload:
            v = payload[key]
            allowed = ENUM_FIELD_ALLOWLISTS.get(key)
            if allowed is not None and v is not None:
                v = str(v).lower()
                if v not in allowed:
                    raise HTTPException(
                        status_code=400,
                        detail=f"{key} must be one of: {', '.join(allowed)}",
                    )
            updates[key] = v
    for key, v in updates.items():
        setattr(settings, key, v)
    db.commit()
    return success_response(None, "Privacy updated")


# Storage dashboard
@router.get("/storage")
def storage_dashboard(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    member_convs = [
        m.conversation_id
        for m in db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    ]
    if not member_convs:
        return success_response(
            {"images": 0, "videos": 0, "files": 0, "audio": 0, "total": 0, "by_conversation": []}
        )
    from sqlalchemy import func

    msg_ids = [
        m.id
        for m in db.query(Message)
        .filter(
            Message.conversation_id.in_(member_convs),
            Message.sender_id == current_user.id,
        )
        .all()
    ]
    if not msg_ids:
        return success_response(
            {"images": 0, "videos": 0, "files": 0, "audio": 0, "total": 0, "by_conversation": []}
        )
    cats = {}
    for mime, cat in [
        ("image/%", "images"),
        ("video/%", "videos"),
        ("audio/%", "audio"),
    ]:
        result = (
            db.query(func.sum(Attachment.file_size))
            .filter(Attachment.message_id.in_(msg_ids), Attachment.mime_type.like(mime))
            .scalar()
        )
        cats[cat] = result or 0
    result = (
        db.query(func.sum(Attachment.file_size))
        .filter(
            Attachment.message_id.in_(msg_ids),
            ~Attachment.mime_type.like("image/%"),
            ~Attachment.mime_type.like("video/%"),
            ~Attachment.mime_type.like("audio/%"),
        )
        .scalar()
    )
    cats["files"] = result or 0
    cats["total"] = sum(cats.values())
    # Phase 26: same own-sent media, broken down by chat (largest first,
    # top 20) so "what is using my storage" has a real answer.
    rows = (
        db.query(
            Message.conversation_id,
            func.sum(Attachment.file_size),
            func.count(Attachment.id),
        )
        .join(Attachment, Attachment.message_id == Message.id)
        .filter(Message.id.in_(msg_ids))
        .group_by(Message.conversation_id)
        .order_by(func.sum(Attachment.file_size).desc())
        .limit(20)
        .all()
    )
    titles = {}
    if rows:
        for c in db.query(Conversation).filter(
            Conversation.id.in_([r[0] for r in rows])
        ).all():
            titles[c.id] = c.title
    cats["by_conversation"] = [
        {
            "conversation_id": cid,
            "title": titles.get(cid) or "Chat",
            "bytes": int(total or 0),
            "files": int(count or 0),
        }
        for cid, total, count in rows
    ]
    return success_response(cats)
