"""Phase 18 items 2-3: ephemeral in-call chat relay + group-call invite.

Handlers are exercised directly with the WS manager monkeypatched to
capture sends; rows are created in the suite's temp DB (conftest).
Call chat must never persist a Message row.
"""

import asyncio
import os
import sys
import uuid
from datetime import datetime, timezone

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.call import CallHistory  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.group_call import GroupCallSession  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.user import User  # noqa: E402
from app.websocket import chat as ws_chat  # noqa: E402

create_tables()


def _user(db, name):
    tag = uuid.uuid4().hex[:10]
    u = User(
        username=f"p18{tag}",
        email=f"p18{tag}@ex.com",
        display_name=name,
        hashed_password="x",
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


@pytest.fixture()
def sent(monkeypatch):
    box = {"to_user": [], "broadcast": []}

    async def fake_send_to_user(user_id, data):
        box["to_user"].append((user_id, data))

    async def fake_broadcast(conv_id, data, exclude_user=None, member_ids=None):
        box["broadcast"].append((conv_id, data, exclude_user))

    monkeypatch.setattr(ws_chat.manager, "send_to_user", fake_send_to_user)
    monkeypatch.setattr(
        ws_chat.manager, "broadcast_to_conversation", fake_broadcast
    )
    return box


def _run(coro):
    asyncio.get_event_loop_policy().new_event_loop().run_until_complete(coro)


def test_call_chat_relays_to_other_party_only(sent):
    db = SessionLocal()
    try:
        a, b, stranger = _user(db, "Alice"), _user(db, "Bob"), _user(db, "Eve")
        call = CallHistory(caller_id=a.id, callee_id=b.id, status="accepted")
        db.add(call)
        db.commit()
        db.refresh(call)
        before = db.query(Message).count()

        _run(ws_chat._handle_call_chat(a.id, {"callId": call.id, "text": "  hi  "}))
        assert len(sent["to_user"]) == 1
        target, data = sent["to_user"][0]
        assert target == b.id
        assert data["type"] == "call.chat"
        assert data["payload"]["text"] == "hi"
        assert data["payload"]["from_user_id"] == a.id
        assert data["payload"]["from_name"] == "Alice"

        # A stranger cannot use the call id as a relay path.
        _run(ws_chat._handle_call_chat(stranger.id, {"callId": call.id, "text": "x"}))
        assert len(sent["to_user"]) == 1

        # Client-supplied recipient is ignored; length is capped.
        _run(
            ws_chat._handle_call_chat(
                b.id,
                {"callId": call.id, "to_user_id": stranger.id, "text": "y" * 900},
            )
        )
        target, data = sent["to_user"][1]
        assert target == a.id
        assert len(data["payload"]["text"]) == ws_chat.CALL_CHAT_MAX_CHARS

        # Ended calls no longer relay; nothing was persisted.
        call.status = "ended"
        db.commit()
        _run(ws_chat._handle_call_chat(a.id, {"callId": call.id, "text": "late"}))
        assert len(sent["to_user"]) == 2
        assert db.query(Message).count() == before
    finally:
        db.close()


def _group(db, members):
    conv = Conversation(is_group=True, title="P18 group", created_by=members[0].id)
    db.add(conv)
    db.commit()
    db.refresh(conv)
    for m in members:
        db.add(ConversationMember(conversation_id=conv.id, user_id=m.id))
    session = GroupCallSession(
        conversation_id=conv.id,
        started_by=members[0].id,
        call_type="voice",
        status="ongoing",
        started_at=datetime.now(timezone.utc),
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return conv, session


def test_group_call_chat_requires_member_and_live_session(sent):
    db = SessionLocal()
    try:
        a, b, outsider = _user(db, "Alice"), _user(db, "Bob"), _user(db, "Eve")
        conv, session = _group(db, [a, b])
        payload = {
            "conversation_id": conv.id,
            "session_id": session.id,
            "text": "hello room",
            "spoofed": "dropped",
        }
        # Member who never joined the room cannot send call chat.
        _run(ws_chat._handle_group_call_chat(a.id, payload))
        assert sent["to_user"] == []

        join = {"conversation_id": conv.id, "session_id": session.id}
        _run(ws_chat._handle_group_call(a.id, "group_call.join", join))
        _run(ws_chat._handle_group_call(b.id, "group_call.join", join))
        sent["to_user"].clear()
        _run(ws_chat._handle_group_call_chat(a.id, payload))
        assert len(sent["to_user"]) == 1
        target, data = sent["to_user"][0]
        assert target == b.id
        assert data["type"] == "group_call.chat"
        assert "spoofed" not in data["payload"]

        _run(ws_chat._handle_group_call_chat(outsider.id, payload))
        assert len(sent["to_user"]) == 1

        # After leaving, a participant can no longer send.
        _run(ws_chat._handle_group_call(a.id, "group_call.leave", join))
        _run(ws_chat._handle_group_call_chat(a.id, payload))
        assert len(sent["to_user"]) == 1

        session.status = "ended"
        db.commit()
        _run(ws_chat._handle_group_call_chat(b.id, payload))
        assert len(sent["to_user"]) == 1
    finally:
        db.close()


def test_group_call_invite_member_only(sent, monkeypatch):
    from fastapi import HTTPException

    from app.api import group_calls

    async def fake_send_to_user(user_id, data):
        sent["to_user"].append((user_id, data))

    import app.websocket.manager as manager_mod

    monkeypatch.setattr(manager_mod.manager, "send_to_user", fake_send_to_user)

    db = SessionLocal()
    try:
        a, b, outsider = _user(db, "Alice"), _user(db, "Bob"), _user(db, "Eve")
        conv, session = _group(db, [a, b])

        result = asyncio.new_event_loop().run_until_complete(
            group_calls.invite_to_group_call(
                session.id, {"user_id": b.id}, db=db, current_user=a
            )
        )
        assert result["data"]["invited_user_id"] == b.id
        target, data = sent["to_user"][-1]
        assert target == b.id
        assert data["type"] == "group_call.invite"
        assert data["payload"]["id"] == session.id
        assert data["payload"]["invited_by"] == a.id

        # Non-members cannot be invited into a conversation-scoped room.
        with pytest.raises(HTTPException) as exc:
            asyncio.new_event_loop().run_until_complete(
                group_calls.invite_to_group_call(
                    session.id, {"user_id": outsider.id}, db=db, current_user=a
                )
            )
        assert exc.value.status_code == 403

        # Ended room: no invites.
        session.status = "ended"
        db.commit()
        with pytest.raises(HTTPException) as exc:
            asyncio.new_event_loop().run_until_complete(
                group_calls.invite_to_group_call(
                    session.id, {"user_id": b.id}, db=db, current_user=a
                )
            )
        assert exc.value.status_code == 409
    finally:
        db.close()
