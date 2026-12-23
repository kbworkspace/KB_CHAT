"""Phase 27 Chat tests: scheduled-send completion, server reminders,
unread payload. Self-contained temp DB (phase26 pattern)."""

import asyncio
import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase27_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.reminder import MessageReminder  # noqa: E402
from app.models.scheduled import ScheduledMessage  # noqa: E402
from app.models.user import BlockedUser, User  # noqa: E402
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
        u = db.query(User).filter_by(username=username).first()
        u.email_verified = True
        db.commit()
        return u.id
    finally:
        db.close()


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


def _conv(member_ids, is_group=False, disappearing=None, updated_at=None):
    db = SessionLocal()
    try:
        c = Conversation(
            is_group=is_group,
            title="g" if is_group else None,
            disappearing_seconds=disappearing,
        )
        if updated_at is not None:
            c.updated_at = updated_at
        db.add(c)
        db.flush()
        for uid in member_ids:
            db.add(ConversationMember(conversation_id=c.id, user_id=uid))
        db.commit()
        return c.id
    finally:
        db.close()


def _schedule(conv_id, sender_id, content="hi later", when=None):
    db = SessionLocal()
    try:
        sm = ScheduledMessage(
            conversation_id=conv_id,
            sender_id=sender_id,
            content=content,
            scheduled_at=when or (datetime.now(timezone.utc) - timedelta(minutes=1)),
        )
        db.add(sm)
        db.commit()
        return sm.id
    finally:
        db.close()


def _run_checker(monkeypatch_push=None):
    from app.api.scheduled import check_scheduled_messages
    from app.utils import fcm

    pushes = []

    async def fake_notify(db, conv_id, msg, sender_id):
        pushes.append({"conv_id": conv_id, "msg": msg, "sender_id": sender_id})
        return 1

    real = fcm.notify_new_message
    fcm.notify_new_message = monkeypatch_push or fake_notify
    try:
        asyncio.run(check_scheduled_messages())
    finally:
        fcm.notify_new_message = real
    return pushes


# ── Scheduled send completion ────────────────────────────────────


def test_scheduled_due_sends_pushes_and_bumps_updated_at():
    a = _signup("p27sched_a")
    b = _signup("p27sched_b")
    old = datetime.now(timezone.utc) - timedelta(days=2)
    cid = _conv([a, b], disappearing=86400, updated_at=old)
    sm_id = _schedule(cid, a, "due hello")
    before = datetime.now(timezone.utc)
    pushes = _run_checker()
    db = SessionLocal()
    try:
        sm = db.query(ScheduledMessage).filter_by(id=sm_id).first()
        assert sm.sent is True
        msg = db.query(Message).filter_by(conversation_id=cid).first()
        assert msg is not None and msg.content == "due hello"
        # Disappearing timer keys off created_at (sweeper): stamped at
        # send time, so it vanishes 24h after delivery, not scheduling.
        created = msg.created_at
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        assert created >= before - timedelta(seconds=5)
        conv = db.query(Conversation).filter_by(id=cid).first()
        upd = conv.updated_at
        if upd.tzinfo is None:
            upd = upd.replace(tzinfo=timezone.utc)
        assert upd > old + timedelta(days=1)
    finally:
        db.close()
    assert len(pushes) == 1
    assert pushes[0]["conv_id"] == cid and pushes[0]["sender_id"] == a
    assert pushes[0]["msg"]["content"] == "due hello"
    # Second run: already sent, no double-send / double-push.
    pushes2 = _run_checker()
    assert pushes2 == []
    db = SessionLocal()
    try:
        assert db.query(Message).filter_by(conversation_id=cid).count() == 1
    finally:
        db.close()


def test_scheduled_blocked_pair_skipped_and_marked_sent():
    a = _signup("p27block_a")
    b = _signup("p27block_b")
    cid = _conv([a, b])
    db = SessionLocal()
    try:
        db.add(BlockedUser(blocker_id=b, blocked_id=a))
        db.commit()
    finally:
        db.close()
    sm_id = _schedule(cid, a, "should not land")
    pushes = _run_checker()
    assert pushes == []
    db = SessionLocal()
    try:
        assert db.query(ScheduledMessage).filter_by(id=sm_id).first().sent is True
        assert db.query(Message).filter_by(conversation_id=cid).count() == 0
    finally:
        db.close()


def test_scheduled_not_member_skipped_and_marked_sent():
    a = _signup("p27gone_a")
    b = _signup("p27gone_b")
    cid = _conv([b])  # a was removed / never a member at send time
    sm_id = _schedule(cid, a, "nobody home")
    pushes = _run_checker()
    assert pushes == []
    db = SessionLocal()
    try:
        assert db.query(ScheduledMessage).filter_by(id=sm_id).first().sent is True
        assert db.query(Message).filter_by(conversation_id=cid).count() == 0
    finally:
        db.close()


# ── Server reminders CRUD / ownership / cap ──────────────────────


def test_reminders_crud_ownership_and_validation():
    a = _signup("p27rem_a")
    b = _signup("p27rem_b")
    ha, hb = _headers("p27rem_a"), _headers("p27rem_b")
    cid = _conv([a, b])
    future = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

    r = client.post(
        "/api/reminders",
        json={
            "conversation_id": cid,
            "conv_title": "Bob",
            "sender_name": "Bob",
            "snippet": "bring water",
            "fire_at": future,
        },
        headers=ha,
    )
    assert r.status_code == 200, r.text
    rid = r.json()["data"]["id"]

    # Own list only.
    mine = client.get("/api/reminders", headers=ha).json()["data"]
    assert [x["id"] for x in mine] == [rid]
    assert client.get("/api/reminders", headers=hb).json()["data"] == []

    # Cannot cancel someone else's.
    assert client.delete(f"/api/reminders/{rid}", headers=hb).status_code == 404
    # Past time rejected; non-member conversation rejected.
    past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    assert (
        client.post("/api/reminders", json={"fire_at": past}, headers=ha).status_code
        == 400
    )
    other_cid = _conv([b])
    assert (
        client.post(
            "/api/reminders",
            json={"conversation_id": other_cid, "fire_at": future},
            headers=ha,
        ).status_code
        == 403
    )
    # Owner cancel works and it leaves the list.
    assert client.delete(f"/api/reminders/{rid}", headers=ha).status_code == 200
    assert client.get("/api/reminders", headers=ha).json()["data"] == []


def test_reminders_pending_cap():
    a = _signup("p27cap_a")
    ha = _headers("p27cap_a")
    db = SessionLocal()
    try:
        for i in range(50):
            db.add(
                MessageReminder(
                    user_id=a,
                    snippet=f"r{i}",
                    fire_at=datetime.now(timezone.utc) + timedelta(hours=2),
                )
            )
        db.commit()
    finally:
        db.close()
    future = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    r = client.post("/api/reminders", json={"fire_at": future}, headers=ha)
    assert r.status_code == 400, r.text


# ── Reminder firing: once, WS + push, preview privacy ────────────


def test_reminder_due_fires_once_ws_and_push_preview_off_generic():
    uid = _signup("p27fire_a")
    h = _headers("p27fire_a")
    # Previews off: lock-screen push must be generic.
    r = client.patch(
        "/api/settings", json={"notification_previews": False}, headers=h
    )
    assert r.status_code == 200, r.text
    from app.models.push_token import DeviceToken
    from app.utils import fcm
    from app.api import reminders as reminders_api

    db = SessionLocal()
    try:
        db.add(DeviceToken(user_id=uid, token="p27-token", platform="web"))
        rem = MessageReminder(
            user_id=uid,
            conv_title="Secret Chat",
            sender_name="Secret Sender",
            snippet="secret snippet",
            fire_at=datetime.now(timezone.utc) - timedelta(minutes=1),
        )
        db.add(rem)
        db.commit()
        rid = rem.id
    finally:
        db.close()

    sent_pushes = []
    ws_events = []

    async def fake_send(token, title, body, data=None, high_priority=False):
        sent_pushes.append({"title": title, "body": body, "data": data})
        return True

    async def fake_ws(user_id, data):
        ws_events.append((user_id, data))

    real_send = fcm.send_to_token
    real_ws = reminders_api.manager.send_to_user
    real_online = reminders_api.manager.is_online
    fcm.send_to_token = fake_send
    reminders_api.manager.send_to_user = fake_ws
    reminders_api.manager.is_online = lambda user_id: False
    try:
        asyncio.run(reminders_api.check_due_reminders())
        # Fires once: second checker run is a no-op.
        asyncio.run(reminders_api.check_due_reminders())
    finally:
        fcm.send_to_token = real_send
        reminders_api.manager.send_to_user = real_ws
        reminders_api.manager.is_online = real_online

    assert len(ws_events) == 1
    assert ws_events[0][0] == uid
    assert ws_events[0][1]["type"] == "reminder.fired"
    assert ws_events[0][1]["payload"]["id"] == rid
    assert len(sent_pushes) == 1
    assert sent_pushes[0]["title"] == "Kronizen"
    assert sent_pushes[0]["body"] == "New message"
    assert "Secret" not in str(sent_pushes)
    db = SessionLocal()
    try:
        assert db.query(MessageReminder).filter_by(id=rid).first().fired is True
    finally:
        db.close()
    # Fired reminders leave the pending list.
    assert client.get("/api/reminders", headers=h).json()["data"] == []


# ── Unread payload ───────────────────────────────────────────────


def test_conversation_payload_exposes_last_read_message_id():
    a = _signup("p27unread_a")
    b = _signup("p27unread_b")
    ha = _headers("p27unread_a")
    cid = _conv([a, b])
    db = SessionLocal()
    try:
        m1 = Message(conversation_id=cid, sender_id=b, content="one")
        db.add(m1)
        db.flush()
        m2 = Message(conversation_id=cid, sender_id=b, content="two")
        db.add(m2)
        db.flush()
        mem = (
            db.query(ConversationMember)
            .filter_by(conversation_id=cid, user_id=a)
            .first()
        )
        mem.last_read_message_id = m1.id
        db.commit()
        m1_id, m2_id = m1.id, m2.id
    finally:
        db.close()
    rows = client.get("/api/conversations", headers=ha).json()["data"]
    row = next(x for x in rows if x["id"] == cid)
    assert row["last_read_message_id"] == m1_id
    assert row["unread_count"] == 1
    assert m2_id > m1_id
