"""Phase 24 Calls: call links (create/preview/join/revoke/expiry/block)
and WS reaction + raise-hand validation. Self-contained temp DB.
"""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase24_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)


def _signup(username):
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": f"{username}@ex.com",
            "display_name": username,
            "password": "password123",
            "confirm_password": "password123",
        },
    )
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        db.query(User).filter_by(email=f"{username}@ex.com").first().email_verified = True
        db.commit()
        uid = db.query(User).filter_by(username=username).first().id
    finally:
        db.close()
    return uid


def _headers(username):
    r = client.post(
        "/api/auth/login", json={"identifier": username, "password": "password123"}
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    if "access_token" in data:
        return {"Authorization": f"Bearer {data['access_token']}"}
    email = data["email"]
    db = SessionLocal()
    try:
        user = db.query(User).filter_by(email=email).first()
        db.query(VerificationCode).filter_by(
            code_hash=hashlib.sha256(b"123456").hexdigest()
        ).delete()
        db.add(
            VerificationCode(
                user_id=user.id,
                email=email,
                code_hash=hashlib.sha256(b"123456").hexdigest(),
                expires_at=datetime.now(timezone.utc) + timedelta(minutes=10),
            )
        )
        db.commit()
    finally:
        db.close()
    r2 = client.post("/api/auth/verify-login", json={"email": email, "code": "123456"})
    return {"Authorization": f"Bearer {r2.json()['data']['access_token']}"}


def _s():
    return str(int(time.time() * 1000))[-6:] + str(os.getpid() % 97)


def _s():
    return str(int(time.time() * 1000))[-6:] + str(os.getpid() % 97)


def _setup(suffix):
    names = {k: f"p24{k}{suffix}" for k in ("host", "vis", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    return names, ids, h


def _create_link(headers, call_type="video", expiry=168):
    r = client.post(
        "/api/calls/links",
        json={"call_type": call_type, "expires_in_hours": expiry},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]


def test_call_link_lifecycle_and_join():
    names, ids, h = _setup(_s())
    # Bad type / expiry rejected.
    assert client.post(
        "/api/calls/links", json={"call_type": "hologram"}, headers=h["host"]
    ).status_code == 400
    assert client.post(
        "/api/calls/links",
        json={"call_type": "voice", "expires_in_hours": 5},
        headers=h["host"],
    ).status_code == 400
    # Unauthenticated create/list refused.
    assert client.post("/api/calls/links", json={}).status_code in (401, 403)
    assert client.get("/api/calls/links").status_code in (401, 403)

    link = _create_link(h["host"])
    assert link["state"] == "active" and link["call_type"] == "video"
    assert link["expires_at"] and link["use_count"] == 0

    # Public preview: host + type, no ids, rings nobody.
    r = client.get(f"/api/calls/links/{link['token']}")
    assert r.status_code == 200, r.text
    prev = r.json()["data"]
    assert prev["host"]["username"] == names["host"]
    assert prev["state"] == "active" and "id" not in prev
    assert client.get("/api/calls/links/nope-nope").status_code == 404

    # Own link cannot ring yourself.
    assert client.post(
        f"/api/calls/links/{link['token']}/join", headers=h["host"]
    ).status_code == 400

    # Visitor joins: one ongoing call to the host, use counted once.
    r = client.post(f"/api/calls/links/{link['token']}/join", headers=h["vis"])
    assert r.status_code == 200, r.text
    call = r.json()["data"]
    assert call["status"] == "ongoing" and call["call_type"] == "video"
    assert call["host"]["id"] == ids["host"]
    # Double-tap reuses the same ringing call, no second ring/use.
    r2 = client.post(f"/api/calls/links/{link['token']}/join", headers=h["vis"])
    assert r2.json()["data"]["id"] == call["id"]
    mine = client.get("/api/calls/links", headers=h["host"]).json()["data"]
    assert mine[0]["use_count"] == 1
    # History shows it for both parties.
    hist = client.get("/api/calls/history", headers=h["host"]).json()["data"]
    assert any(c["id"] == call["id"] and c["caller_id"] == ids["vis"] for c in hist)

    # Only the owner can revoke; revoked link previews + refuses join.
    assert client.delete(
        f"/api/calls/links/{link['id']}", headers=h["vis"]
    ).status_code == 403
    r = client.delete(f"/api/calls/links/{link['id']}", headers=h["host"])
    assert r.status_code == 200 and r.json()["data"]["state"] == "revoked"
    assert client.get(f"/api/calls/links/{link['token']}").json()["data"]["state"] == "revoked"
    assert client.post(
        f"/api/calls/links/{link['token']}/join", headers=h["out"]
    ).status_code == 410


def test_call_link_expiry_block_and_cap():
    names, ids, h = _setup(_s())
    link = _create_link(h["host"], call_type="voice", expiry=24)
    # Expire it in the DB: preview says expired, join 410.
    from app.models.call import CallLink

    db = SessionLocal()
    try:
        row = db.query(CallLink).filter_by(id=link["id"]).first()
        row.expires_at = datetime.now(timezone.utc) - timedelta(hours=1)
        db.commit()
    finally:
        db.close()
    assert client.get(f"/api/calls/links/{link['token']}").json()["data"]["state"] == "expired"
    assert client.post(
        f"/api/calls/links/{link['token']}/join", headers=h["vis"]
    ).status_code == 410

    # Blocked visitor cannot ring through a fresh link.
    link2 = _create_link(h["host"], call_type="voice", expiry=None)
    assert link2["expires_at"] is None
    from app.models.user import BlockedUser

    db = SessionLocal()
    try:
        db.add(BlockedUser(blocker_id=ids["host"], blocked_id=ids["vis"]))
        db.commit()
    finally:
        db.close()
    assert client.post(
        f"/api/calls/links/{link2['token']}/join", headers=h["vis"]
    ).status_code == 403
    # Someone else still can.
    assert client.post(
        f"/api/calls/links/{link2['token']}/join", headers=h["out"]
    ).status_code == 200

    # Active-link cap: fill to 10 active, next create refused.
    db = SessionLocal()
    try:
        for i in range(9):
            db.add(
                CallLink(
                    token=f"cap-{ids['host']}-{i}-{_s()}",
                    host_id=ids["host"],
                    call_type="voice",
                    use_count=0,
                    created_at=datetime.now(timezone.utc),
                )
            )
        db.commit()
    finally:
        db.close()
    assert client.post(
        "/api/calls/links",
        json={"call_type": "voice", "expires_in_hours": 24},
        headers=h["host"],
    ).status_code == 400


def test_ws_reactions_and_raise_hand_validation():
    import asyncio

    names, ids, h = _setup(_s())
    link = _create_link(h["host"], call_type="voice")
    call = client.post(
        f"/api/calls/links/{link['token']}/join", headers=h["vis"]
    ).json()["data"]

    from app.websocket import chat as ws_chat

    sent = []

    async def fake_send(user_id, data):
        sent.append((user_id, data))

    orig = ws_chat.manager.send_to_user
    ws_chat.manager.send_to_user = fake_send
    try:
        # Party reaction relays to the other party only.
        asyncio.run(
            ws_chat._handle_call_reaction(
                ids["vis"], {"callId": call["id"], "emoji": "👏"}
            )
        )
        assert len(sent) == 1 and sent[0][0] == ids["host"]
        assert sent[0][1]["type"] == "call.reaction"
        assert sent[0][1]["payload"]["emoji"] == "👏"
        # Non-allowlisted emoji and stranger sender relay nothing.
        sent.clear()
        asyncio.run(
            ws_chat._handle_call_reaction(
                ids["vis"], {"callId": call["id"], "emoji": "💩"}
            )
        )
        asyncio.run(
            ws_chat._handle_call_reaction(
                ids["out"], {"callId": call["id"], "emoji": "👏"}
            )
        )
        assert sent == []

        # Group room: host+visitor in a group, live session, roster joined.
        r = client.post(
            "/api/conversations",
            json={"is_group": True, "title": "Crew", "member_usernames": [names["vis"], names["out"]]},
            headers=h["host"],
        )
        assert r.status_code == 200, r.text
        gid = r.json()["data"]["id"]
        r = client.post(
            "/api/group-calls/start",
            json={"conversation_id": gid, "call_type": "video"},
            headers=h["host"],
        )
        assert r.status_code == 200, r.text
        session_id = r.json()["data"]["id"]
        ws_chat._group_call_roster[session_id] = {ids["host"], ids["vis"]}
        try:
            sent.clear()
            asyncio.run(
                ws_chat._handle_group_call_signal(
                    ids["vis"],
                    "group_call.hand",
                    {"conversation_id": gid, "session_id": session_id, "raised": True},
                )
            )
            assert len(sent) == 1 and sent[0][0] == ids["host"]
            assert sent[0][1]["payload"]["raised"] is True
            # Member who never joined the room cannot signal into it.
            sent.clear()
            asyncio.run(
                ws_chat._handle_group_call_signal(
                    ids["out"],
                    "group_call.reaction",
                    {"conversation_id": gid, "session_id": session_id, "emoji": "🎉"},
                )
            )
            assert sent == []
            # Joined reaction relays with rebuilt payload.
            asyncio.run(
                ws_chat._handle_group_call_signal(
                    ids["host"],
                    "group_call.reaction",
                    {"conversation_id": gid, "session_id": session_id, "emoji": "🎉", "evil": 1},
                )
            )
            assert len(sent) == 1 and sent[0][0] == ids["vis"]
            assert "evil" not in sent[0][1]["payload"]
        finally:
            ws_chat._group_call_roster.pop(session_id, None)
    finally:
        ws_chat.manager.send_to_user = orig
