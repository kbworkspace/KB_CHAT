import json
import asyncio
import logging
import time
from datetime import datetime, timezone
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, Query
from starlette.concurrency import run_in_threadpool
from app.database.connection import SessionLocal
from app.auth.security import decode_token
from app.models.user import User
from app.models.conversation import ConversationMember
from app.websocket.manager import manager

logger = logging.getLogger(__name__)
router = APIRouter()

# Phase 46: session liveness for an established socket is re-checked at
# most this often (was: one DB query per inbound frame, ping included).
# Revocation sweeps (logout / device delete / password events) still close
# sockets immediately; this bound only covers revocations that happen
# without a sweep, which now land within ~30s + next frame instead of on
# the very next frame. The re-check also refreshes the sender identity
# snapshot used for message.send echoes.
SID_RECHECK_INTERVAL_S = 30.0
# message.send frames: content is capped at 5000 chars by schema; 64KB
# leaves generous room for attachment id lists and rejects abuse early.
MAX_SEND_FRAME_BYTES = 64 * 1024


def _get_user(token: str):
    """Validate the Bearer JWT and its session. Returns (user, sid-or-None).

    Legacy tokens (no sid) keep the old behavior. Sid-bound tokens additionally
    require a live session row owned by the token's subject.
    """
    payload = decode_token(token)
    if not payload or "sub" not in payload:
        return None, None
    try:
        uid = int(payload["sub"])
    except (ValueError, TypeError):
        return None, None
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.id == uid).first()
        if not user or not user.is_active:
            return None, None
        sid = payload.get("sid")
        if isinstance(sid, str) and sid:
            from app.services import auth_sessions as sessions

            if sessions.is_access_session_valid(db, sid, user.id) is not None:
                return None, None
            return user, sid
        return user, None
    finally:
        db.close()


@router.websocket("/ws/chat")
async def websocket_endpoint(websocket: WebSocket, token: str = Query(None)):
    await _handle_ws(websocket, token)


@router.websocket("/ws/chat/{conversation_id}")
async def websocket_endpoint_conversation(
    websocket: WebSocket, conversation_id: int, token: str = Query(None)
):
    await _handle_ws(websocket, token)


async def _handle_ws(websocket: WebSocket, token: str | None):
    if not token:
        await websocket.close(code=1008)
        return

    user, sid = _get_user(token)
    if not user:
        await websocket.close(code=1008)
        return

    if manager.socket_count(user.id) >= manager.MAX_SOCKETS_PER_USER:
        logger.warning(f"WS socket cap hit for user {user.id}")
        await websocket.close(code=1008)
        return

    await manager.connect(websocket, user.id, sid)

    from app.services.message_create import SenderIdentity

    sender = SenderIdentity.from_user(user)
    last_sid_check = time.monotonic()

    db = SessionLocal()
    try:
        db_user = db.query(User).filter(User.id == user.id).first()
        if db_user:
            db_user.is_online = True
            db.commit()
    except Exception as e:
        logger.error(f"Failed to set user online: {e}")
    finally:
        db.close()

    try:
        while True:
            try:
                data = await asyncio.wait_for(websocket.receive_text(), timeout=60)
            except asyncio.TimeoutError:
                try:
                    await websocket.close(code=1001)
                except Exception:
                    pass
                break

            # Session liveness: a revoked/expired session must not keep an
            # indefinitely authenticated socket. Phase 46: re-checked at
            # most every SID_RECHECK_INTERVAL_S (was per frame — a DB round
            # trip taxing every typing/ping/send frame). Explicit sweeps
            # (logout, device delete, password events) close sooner with
            # 4401; clients ping every 30s, so an unswept revocation still
            # lands within ~30-60s. The re-check refreshes the sender
            # identity snapshot so renames reach message echoes.
            if sid is not None and (
                time.monotonic() - last_sid_check >= SID_RECHECK_INTERVAL_S
            ):
                last_sid_check = time.monotonic()
                fresh_user, fresh_sid = _get_user(token)
                if not fresh_user or fresh_sid != sid:
                    try:
                        await websocket.close(code=4401)
                    except Exception:
                        pass
                    break
                sender = SenderIdentity.from_user(fresh_user)

            try:
                msg = json.loads(data)
            except (json.JSONDecodeError, ValueError):
                await websocket.send_text(
                    json.dumps(
                        {"type": "error", "payload": {"message": "Invalid JSON"}}
                    )
                )
                continue

            mtype = msg.get("type")
            payload = msg.get("payload", {})

            if mtype == "typing.start":
                await _handle_typing(user.id, payload, True)
            elif mtype == "typing.stop":
                await _handle_typing(user.id, payload, False)
            elif mtype == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "payload": {}}))
            elif mtype == "message.read":
                await _handle_read_receipt(user.id, payload)
            elif mtype in ("message.send", "message.create"):
                await _handle_message_send(websocket, sender, msg, data)
            elif mtype in ("call.offer", "call.answer", "call.ice_candidate"):
                await _handle_call_signaling(user.id, mtype, payload)
            elif mtype == "call.chat":
                await _handle_call_chat(user.id, payload)
            elif mtype == "call.reaction":
                await _handle_call_reaction(user.id, payload)
            elif mtype == "group_call.chat":
                await _handle_group_call_chat(user.id, payload)
            elif mtype in ("group_call.reaction", "group_call.hand"):
                await _handle_group_call_signal(user.id, mtype, payload)
            elif mtype in (
                "group_call.join",
                "group_call.leave",
                "group_call.mute",
                "group_call.caption",
            ):
                await _handle_group_call(user.id, mtype, payload)
            else:
                await websocket.send_text(
                    json.dumps(
                        {
                            "type": "error",
                            "payload": {"message": f"Unknown type {mtype}"},
                        }
                    )
                )

    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.error(f"WS error: {e}")
    finally:
        await manager.disconnect(websocket, user.id)
        db = SessionLocal()
        try:
            if not manager.is_online(user.id):
                db_user = db.query(User).filter(User.id == user.id).first()
                if db_user:
                    db_user.is_online = False
                    db_user.last_seen = datetime.now(timezone.utc)
                    db.commit()
        except Exception as e:
            logger.error(f"Failed to set user offline: {e}")
        finally:
            db.close()

async def _send_message_error(
    websocket: WebSocket,
    client_id,
    conversation_id,
    code: str,
    detail: str,
    retryable: bool = False,
    retry_after=None,
):
    body = {
        "client_id": client_id,
        "conversation_id": conversation_id,
        "error": detail,
        "code": code,
        "retryable": retryable,
        "retry_after": retry_after,
    }
    await websocket.send_text(
        json.dumps({"type": "message.error", **body, "payload": body})
    )


def _create_via_ws(sender, conv_id: int, payload, origin_socket):
    """Sync worker (threadpool): one session, shared service, close.

    The socket was authenticated at connect and session liveness is
    re-checked in the receive loop, so no per-message auth query here —
    that is the round trip this path exists to remove.
    """
    from app.services.message_create import create_message

    db = SessionLocal()
    try:
        return create_message(
            db,
            sender,
            conv_id,
            payload,
            origin_socket=origin_socket,
            defer_fanout=True,
        )
    finally:
        db.close()


async def _handle_message_send(websocket: WebSocket, sender, msg: dict, raw: str):
    """Phase 46 WS send: {type:'message.send', conversation_id, client_id,
    content, ...} (fields may also be nested under 'payload', like other
    frame types; flat fields win). Replies on the same socket with
    message.ack / message.error; delivery to other members (and the
    sender's other devices) is the existing message.new broadcast,
    excluding only this socket. Sends from one socket are processed
    sequentially, so ack order matches send order."""
    nested = msg.get("payload") if isinstance(msg.get("payload"), dict) else {}
    fields = {**nested, **{k: v for k, v in msg.items() if k not in ("type", "payload")}}
    client_id = fields.get("client_id")
    if not isinstance(client_id, str) or not client_id.strip():
        client_id = None
    try:
        conv_id = int(fields.get("conversation_id"))
    except (TypeError, ValueError):
        conv_id = None

    if len(raw.encode("utf-8", "ignore")) > MAX_SEND_FRAME_BYTES:
        await _send_message_error(
            websocket, client_id, conv_id, "frame_too_large", "Message frame too large"
        )
        return
    if conv_id is None:
        await _send_message_error(
            websocket,
            client_id,
            None,
            "bad_request",
            "conversation_id is required",
        )
        return
    if client_id is None:
        # client_id is the idempotency key that makes a lost ack safe to
        # retry; without it a WS send cannot be made duplicate-safe.
        await _send_message_error(
            websocket,
            None,
            conv_id,
            "bad_request",
            "client_id is required for WebSocket sends",
        )
        return

    allowed, retry_after = manager.message_send_allowed(sender.id)
    if not allowed:
        await _send_message_error(
            websocket,
            client_id,
            conv_id,
            "rate_limited",
            "Too many messages, slow down",
            retryable=True,
            retry_after=retry_after,
        )
        return

    from pydantic import ValidationError

    from app.schemas.message import MessageCreate
    from app.services.message_create import MessageSendError

    try:
        payload = MessageCreate(
            **{k: fields[k] for k in MessageCreate.model_fields if k in fields}
        )
    except ValidationError as e:
        first = e.errors()[0] if e.errors() else {}
        detail = first.get("msg", "Invalid message payload")
        await _send_message_error(
            websocket, client_id, conv_id, "bad_request", str(detail)
        )
        return

    try:
        result = await run_in_threadpool(
            _create_via_ws, sender, conv_id, payload, websocket
        )
    except MessageSendError as e:
        await _send_message_error(
            websocket,
            client_id,
            conv_id,
            e.code,
            e.detail,
            retryable=e.retryable,
            retry_after=e.retry_after,
        )
        return
    except Exception as e:
        logger.error(f"WS message.send failed: {e}")
        await _send_message_error(
            websocket,
            client_id,
            conv_id,
            "server_error",
            "Could not send message, retry",
            retryable=True,
        )
        return

    # Fan-out scheduled here, on the event loop (the DB worker thread has
    # none); backgrounded so recipients never delay the ack.
    if result.fanout:
        from app.services.message_create import _schedule_fanout

        _schedule_fanout(**result.fanout)
    message = result.message
    await websocket.send_text(
        json.dumps(
            {
                "type": "message.ack",
                "client_id": client_id,
                "conversation_id": conv_id,
                "message_id": message["id"],
                "id": message["id"],
                "status": message.get("status", "sent"),
                "replayed": result.replayed,
                "message": message,
                "payload": message,
            }
        )
    )




async def _handle_typing(user_id: int, payload: dict, is_typing: bool):
    conv_id = payload.get("conversation_id")
    if not conv_id:
        return
    if is_typing and not manager.typing_allowed(user_id, conv_id):
        # Flood coalescing: drop redundant starts before any DB work.
        # Stops always pass so indicators never stick on.
        return
    db = SessionLocal()
    try:
        member = (
            db.query(ConversationMember)
            .filter_by(conversation_id=conv_id, user_id=user_id)
            .first()
        )
        if not member:
            return
        # Phase 26: typing privacy is server-enforced, not just a client
        # preference — off means no typing.start ever leaves the server.
        # typing.stop still passes so indicators never stick on.
        if is_typing:
            from app.utils.privacy import typing_allowed_for

            if not typing_allowed_for(db, user_id):
                return
        member_ids = [
            m.user_id
            for m in db.query(ConversationMember)
            .filter_by(conversation_id=conv_id)
            .all()
        ]
        await manager.send_typing(conv_id, user_id, is_typing, member_ids)
    except Exception as e:
        logger.error(f"Failed to handle typing: {e}")
    finally:
        db.close()


async def _handle_read_receipt(user_id: int, payload: dict):
    conv_id = payload.get("conversation_id")
    message_id = payload.get("message_id")
    if not conv_id or not message_id:
        return
    db = SessionLocal()
    try:
        from app.utils.privacy import receipts_allowed

        if not receipts_allowed(db, user_id):
            # Opted out: never store or broadcast read cursors.
            return
        member = (
            db.query(ConversationMember)
            .filter_by(conversation_id=conv_id, user_id=user_id)
            .first()
        )
        if member:
            old_read = member.last_read_message_id
            if old_read is None or message_id > old_read:
                member.last_read_message_id = message_id
            # Seeing a message implies it reached this device.
            if (member.last_delivered_message_id or 0) < message_id:
                member.last_delivered_message_id = message_id
            db.commit()
            member_ids = [
                m.user_id
                for m in db.query(ConversationMember)
                .filter_by(conversation_id=conv_id)
                .all()
            ]
            await manager.broadcast_to_conversation(
                conv_id,
                {
                    "type": "message.read",
                    "payload": {
                        "conversation_id": conv_id,
                        "message_id": message_id,
                        "user_id": user_id,
                    },
                },
                member_ids=member_ids,
            )
            from app.utils.receipts import broadcast_status_upgrades

            await broadcast_status_upgrades(
                db, conv_id, user_id, old_read, message_id, member_ids
            )
    except Exception as e:
        logger.error(f"Failed to handle read receipt: {e}")
    finally:
        db.close()


async def _handle_call_signaling(user_id: int, mtype: str, payload: dict):
    to_user = (
        payload.get("to_user_id")
        or payload.get("to")
        or payload.get("callee_id")
        or payload.get("caller_id")
    )
    db = SessionLocal()
    try:
        from app.models.call import CallHistory
        from app.models.conversation import ConversationMember

        if not to_user and payload.get("callId"):
            try:
                call = (
                    db.query(CallHistory)
                    .filter_by(id=int(payload.get("callId")))
                    .first()
                )
            except (TypeError, ValueError):
                call = None
            if not call:
                return
            # Only a party of the call may use its id as a relay path.
            if user_id not in (call.caller_id, call.callee_id):
                return
            to_user = call.callee_id if user_id == call.caller_id else call.caller_id

        if to_user:
            try:
                other = int(to_user)
            except (TypeError, ValueError):
                return
            if other == user_id:
                return
            # Strangers must not be able to ring each other: require a shared
            # conversation or an existing call row between the two parties.
            my_convs = [
                c[0]
                for c in db.query(ConversationMember.conversation_id)
                .filter_by(user_id=user_id)
                .all()
            ]
            shares_chat = (
                (
                    db.query(ConversationMember)
                    .filter(
                        ConversationMember.user_id == other,
                        ConversationMember.conversation_id.in_(my_convs),
                    )
                    .first()
                    is not None
                )
                if my_convs
                else False
            )
            if not shares_chat:
                known = (
                    db.query(CallHistory)
                    .filter(
                        (
                            (CallHistory.caller_id == user_id)
                            & (CallHistory.callee_id == other)
                        )
                        | (
                            (CallHistory.caller_id == other)
                            & (CallHistory.callee_id == user_id)
                        )
                    )
                    .first()
                    is not None
                )
                if not known:
                    return
            await manager.send_to_user(
                other,
                {"type": mtype, "payload": {**payload, "from_user_id": user_id}},
            )
        else:
            conv_id = payload.get("conversation_id")
            if conv_id:
                try:
                    cid = int(conv_id)
                except (TypeError, ValueError):
                    return
                member = (
                    db.query(ConversationMember)
                    .filter_by(conversation_id=cid, user_id=user_id)
                    .first()
                )
                if not member:
                    return
                await manager.broadcast_to_conversation(
                    cid,
                    {"type": mtype, "payload": {**payload, "from_user_id": user_id}},
                    exclude_user=user_id,
                )
    except Exception as e:
        logger.error(f"Failed to handle call signaling: {e}")
    finally:
        db.close()


async def _handle_group_call(user_id: int, mtype: str, payload: dict):
    """Relay group-call roster events (join/leave/mute) to the conversation.

    Only conversation members may speak, and only for a live room of that
    conversation. Clients address peers with the existing 1-1
    ``call.offer/answer/ice_candidate`` path (``to_user_id``); this channel
    carries presence only, so the payload is relayed verbatim + sender id.
    """
    try:
        conv_id = payload.get("conversation_id")
        session_id = payload.get("session_id") or payload.get("callId")
        try:
            cid = int(conv_id)
        except (TypeError, ValueError):
            return
        db = SessionLocal()
        try:
            member = (
                db.query(ConversationMember)
                .filter_by(conversation_id=cid, user_id=user_id)
                .first()
            )
            if not member:
                return
            if session_id is not None:
                from app.models.group_call import GroupCallSession

                try:
                    s = (
                        db.query(GroupCallSession)
                        .filter_by(id=int(session_id), conversation_id=cid)
                        .first()
                    )
                except (TypeError, ValueError):
                    s = None
                if not s or s.status != "ongoing":
                    return
                # Phase 18: remember who is actually in the room so
                # in-call chat can be limited to participants, not
                # every conversation member. In-memory only (single
                # instance); a restart mid-call means chat resumes
                # after the next join event.
                if mtype == "group_call.join":
                    _group_call_roster.setdefault(int(session_id), set()).add(user_id)
                elif mtype == "group_call.leave":
                    room = _group_call_roster.get(int(session_id))
                    if room is not None:
                        room.discard(user_id)
                        if not room:
                            _group_call_roster.pop(int(session_id), None)
            await manager.broadcast_to_conversation(
                cid,
                {"type": mtype, "payload": {**payload, "from_user_id": user_id}},
                exclude_user=user_id,
            )
        finally:
            db.close()
    except Exception as e:
        logger.error(f"Failed to handle group call event: {e}")


# Phase 18 in-call chat: ephemeral by design. Messages are relayed over
# the existing socket and never written to the database — they exist only
# in each participant's call screen and disappear when the call ends.
# The client labels this honestly ("Call chat — messages disappear when
# call ends"). Length is capped server-side regardless of client limits.
CALL_CHAT_MAX_CHARS = 500

# session_id -> user ids currently in the room (from group_call.join/leave).
_group_call_roster: dict[int, set[int]] = {}


def _clean_call_chat_text(payload: dict) -> str | None:
    text = payload.get("text")
    if not isinstance(text, str):
        return None
    text = text.strip()[:CALL_CHAT_MAX_CHARS].strip()
    return text or None


def _sender_name(db, user_id: int) -> str | None:
    u = db.query(User).filter_by(id=user_id).first()
    if not u:
        return None
    return u.display_name or u.username


async def _handle_call_chat(user_id: int, payload: dict):
    """Relay one ephemeral 1-1 in-call chat message to the other party.

    The call row is the authority: the sender must be a party of a live
    (ongoing/accepted) call, and the recipient is derived from the row —
    a client-supplied recipient is never trusted, so this cannot be used
    to message strangers or to keep chatting after the call ends.
    """
    text = _clean_call_chat_text(payload)
    if not text:
        return
    try:
        call_id = int(payload.get("callId") or payload.get("call_id"))
    except (TypeError, ValueError):
        return
    db = SessionLocal()
    try:
        from app.models.call import CallHistory

        call = db.query(CallHistory).filter_by(id=call_id).first()
        if not call or call.status not in ("ongoing", "accepted"):
            return
        if user_id not in (call.caller_id, call.callee_id):
            return
        other = call.callee_id if user_id == call.caller_id else call.caller_id
        if not other or other == user_id:
            return
        await manager.send_to_user(
            other,
            {
                "type": "call.chat",
                "payload": {
                    "callId": call_id,
                    "text": text,
                    "from_user_id": user_id,
                    "from_name": _sender_name(db, user_id),
                    "at": datetime.now(timezone.utc).isoformat(),
                },
            },
        )
    except Exception as e:
        logger.error(f"Failed to handle call chat: {e}")
    finally:
        db.close()


async def _handle_group_call_chat(user_id: int, payload: dict):
    """Relay one ephemeral group in-call chat message to the room.

    Stricter than presence events: a live session of that conversation is
    mandatory, the sender must be a conversation member, and the relayed
    payload is rebuilt server-side (no verbatim client fields).
    """
    text = _clean_call_chat_text(payload)
    if not text:
        return
    try:
        cid = int(payload.get("conversation_id"))
        session_id = int(payload.get("session_id") or payload.get("callId"))
    except (TypeError, ValueError):
        return
    db = SessionLocal()
    try:
        member = (
            db.query(ConversationMember)
            .filter_by(conversation_id=cid, user_id=user_id)
            .first()
        )
        if not member:
            return
        from app.models.group_call import GroupCallSession

        session = (
            db.query(GroupCallSession)
            .filter_by(id=session_id, conversation_id=cid)
            .first()
        )
        if not session or session.status != "ongoing":
            return
        # Participants only: group members who never joined the call
        # neither send nor receive call chat.
        room = _group_call_roster.get(session_id, set())
        if user_id not in room:
            return
        data = {
            "type": "group_call.chat",
            "payload": {
                "conversation_id": cid,
                "session_id": session_id,
                "text": text,
                "from_user_id": user_id,
                "from_name": _sender_name(db, user_id),
                "at": datetime.now(timezone.utc).isoformat(),
            },
        }
        for peer_id in list(room):
            if peer_id != user_id:
                await manager.send_to_user(peer_id, data)
    except Exception as e:
        logger.error(f"Failed to handle group call chat: {e}")
    finally:
        db.close()


# Phase 24 in-call reactions + raise hand: ephemeral like call chat,
# validated against the live call/room, allowlisted emoji only, and
# never persisted.
CALL_REACTIONS = ("❤️", "👍", "👏", "😂", "😮", "🎉")


def _clean_call_reaction(payload: dict) -> str | None:
    emoji = payload.get("emoji")
    return emoji if emoji in CALL_REACTIONS else None


async def _handle_call_reaction(user_id: int, payload: dict):
    """Relay one reaction to the other party of a live 1-1 call."""
    emoji = _clean_call_reaction(payload)
    if not emoji:
        return
    try:
        call_id = int(payload.get("callId") or payload.get("call_id"))
    except (TypeError, ValueError):
        return
    db = SessionLocal()
    try:
        from app.models.call import CallHistory

        call = db.query(CallHistory).filter_by(id=call_id).first()
        if not call or call.status not in ("ongoing", "accepted"):
            return
        if user_id not in (call.caller_id, call.callee_id):
            return
        other = call.callee_id if user_id == call.caller_id else call.caller_id
        if not other or other == user_id:
            return
        await manager.send_to_user(
            other,
            {
                "type": "call.reaction",
                "payload": {
                    "callId": call_id,
                    "emoji": emoji,
                    "from_user_id": user_id,
                    "from_name": _sender_name(db, user_id),
                },
            },
        )
    except Exception as e:
        logger.error(f"Failed to handle call reaction: {e}")
    finally:
        db.close()


async def _handle_group_call_signal(user_id: int, mtype: str, payload: dict):
    """Relay a reaction / raise-hand to the other people in the room.

    Same authority as group call chat: live session, conversation
    member, and actually joined to the room (roster). The payload is
    rebuilt server-side; hand state is a strict bool.
    """
    emoji = _clean_call_reaction(payload) if mtype == "group_call.reaction" else None
    if mtype == "group_call.reaction" and not emoji:
        return
    try:
        cid = int(payload.get("conversation_id"))
        session_id = int(payload.get("session_id") or payload.get("callId"))
    except (TypeError, ValueError):
        return
    db = SessionLocal()
    try:
        member = (
            db.query(ConversationMember)
            .filter_by(conversation_id=cid, user_id=user_id)
            .first()
        )
        if not member:
            return
        from app.models.group_call import GroupCallSession

        session = (
            db.query(GroupCallSession)
            .filter_by(id=session_id, conversation_id=cid)
            .first()
        )
        if not session or session.status != "ongoing":
            return
        room = _group_call_roster.get(session_id, set())
        if user_id not in room:
            return
        body = {
            "conversation_id": cid,
            "session_id": session_id,
            "from_user_id": user_id,
            "from_name": _sender_name(db, user_id),
        }
        if mtype == "group_call.reaction":
            body["emoji"] = emoji
        else:
            body["raised"] = payload.get("raised") is True
        data = {"type": mtype, "payload": body}
        for peer_id in list(room):
            if peer_id != user_id:
                await manager.send_to_user(peer_id, data)
    except Exception as e:
        logger.error(f"Failed to handle group call signal: {e}")
    finally:
        db.close()
