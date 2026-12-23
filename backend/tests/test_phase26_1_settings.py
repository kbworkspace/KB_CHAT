"""Phase 26.1 Settings deeper tests. Self-contained temp DB.

Covers: offline-push preview privacy, export security (deleted /
view-once withholding), full settings export/restore validation,
own-data export sections, export rate guard, media upload quality.
"""

import asyncio
import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase261_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.settings import UserSettings  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402
from app.api import backup as backup_api  # noqa: E402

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


def _export(headers):
    backup_api._reset_export_rate_guard()
    r = client.get("/api/backup/export", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]


# ── 1. Offline push preview privacy ──────────────────────────────


def test_push_previews_off_hides_sender_and_text(monkeypatch=None):
    uid = _signup("p261push")
    h = _headers("p261push")
    from app.models.push_token import DeviceToken
    from app.utils import fcm

    db = SessionLocal()
    try:
        db.add(DeviceToken(user_id=uid, token="tok-261", platform="web"))
        db.commit()
    finally:
        db.close()

    captured = []

    async def fake_send(token, title, body, data=None, high_priority=False):
        captured.append({"token": token, "title": title, "body": body, "data": data})
        return True

    real_send = fcm.send_to_token
    fcm.send_to_token = fake_send
    try:
        # Previews OFF: message + call pushes are generic, no sender/text.
        r = client.patch(
            "/api/settings", json={"notification_previews": False}, headers=h
        )
        assert r.status_code == 200, r.text
        db = SessionLocal()
        try:
            asyncio.run(
                fcm.notify_user_tokens(
                    db, uid, "Secret Sender", "secret message text",
                    data={"type": "message", "conversation_id": 7},
                    category="message",
                )
            )
            asyncio.run(
                fcm.notify_user_tokens(
                    db, uid, "Incoming voice call", "Secret Sender",
                    data={"type": "call", "call_id": 3},
                    category="call", high_priority=True,
                )
            )
        finally:
            db.close()
        assert captured[0]["title"] == "Kronizen"
        assert captured[0]["body"] == "New message"
        assert captured[1]["title"] == "Kronizen"
        assert captured[1]["body"] == "Incoming call"
        blob = str(captured)
        assert "Secret Sender" not in blob and "secret message text" not in blob
        # Data payload unchanged so taps still deep-link.
        assert captured[0]["data"] == {"type": "message", "conversation_id": 7}
        assert captured[1]["data"] == {"type": "call", "call_id": 3}

        # Previews ON (default behaviour): real title/body kept.
        captured.clear()
        client.patch("/api/settings", json={"notification_previews": True}, headers=h)
        db = SessionLocal()
        try:
            asyncio.run(
                fcm.notify_user_tokens(
                    db, uid, "Secret Sender", "hello there", category="message"
                )
            )
        finally:
            db.close()
        assert captured[0]["title"] == "Secret Sender"
        assert captured[0]["body"] == "hello there"
    finally:
        fcm.send_to_token = real_send


# ── 2. Export security: deleted / view-once withheld ─────────────


def test_export_withholds_deleted_and_other_view_once():
    alice_id = _signup("p261alice")
    bob_id = _signup("p261bob")
    h = _headers("p261alice")
    from app.models.conversation import Conversation, ConversationMember
    from app.models.message import Attachment, Message

    db = SessionLocal()
    try:
        conv = Conversation(is_group=False, created_by=alice_id)
        db.add(conv)
        db.flush()
        db.add(ConversationMember(conversation_id=conv.id, user_id=alice_id, role="member"))
        db.add(ConversationMember(conversation_id=conv.id, user_id=bob_id, role="member"))
        msgs = [
            Message(conversation_id=conv.id, sender_id=bob_id, content="normal hi"),
            Message(conversation_id=conv.id, sender_id=bob_id, content="deleted secret", is_deleted=True),
            Message(conversation_id=conv.id, sender_id=bob_id, content="view once secret", view_once=True, viewed_once=False),
            Message(conversation_id=conv.id, sender_id=bob_id, content="burned secret", view_once=True, viewed_once=True),
            Message(conversation_id=conv.id, sender_id=alice_id, content="my view once", view_once=True),
            Message(conversation_id=conv.id, sender_id=alice_id, content="my deleted", is_deleted=True),
            Message(conversation_id=conv.id, sender_id=bob_id, content="ciphertextblob", is_encrypted=True, nonce="abc123"),
        ]
        db.add_all(msgs)
        db.flush()
        # Attachment on the deleted message must be omitted too.
        db.add(
            Attachment(
                message_id=msgs[1].id, uploader_id=bob_id,
                filename="x.jpg", original_filename="secret.jpg",
                file_path="/tmp/x.jpg", file_size=10, mime_type="image/jpeg",
                cloudinary_url="https://cdn.example/secret.jpg",
            )
        )
        db.commit()
    finally:
        db.close()

    data = _export(h)
    exported = data["conversations"][0]["messages"]
    by_withheld = [(m["content"], m["content_withheld"]) for m in exported]
    assert ("normal hi", None) in by_withheld
    assert (None, "deleted") in by_withheld
    assert by_withheld.count((None, "view_once")) == 2  # unviewed + burned
    assert ("my view once", None) in by_withheld  # own view-once kept
    assert ("ciphertextblob", None) in by_withheld  # ciphertext kept
    blob = str(data)
    for secret in ("deleted secret", "view once secret", "burned secret",
                   "my deleted", "secret.jpg", "cdn.example/secret"):
        assert secret not in blob, secret
    deleted_row = next(m for m in exported if m["content_withheld"] == "deleted")
    assert deleted_row["attachments"] == []
    enc_row = next(m for m in exported if m["content"] == "ciphertextblob")
    assert enc_row["is_encrypted"] is True and enc_row["nonce"] == "abc123"
    assert any("device key" in n for n in data["notes"])
    assert any("withheld" in n for n in data["notes"])


# ── 3. Settings roundtrip + restore validation ───────────────────


def test_settings_export_restore_roundtrip_and_validation():
    _signup("p261set")
    h = _headers("p261set")
    # Media upload quality: default standard, original saves, junk 400s.
    r = client.get("/api/settings", headers=h)
    assert r.json()["data"]["media_upload_quality"] == "standard"
    r = client.patch(
        "/api/settings",
        json={
            "media_upload_quality": "original",
            "notif_groups": False,
            "quiet_hours_enabled": True,
            "quiet_start": "23:15",
            "quiet_end": "06:30",
            "quiet_utc_offset": 330,
            "typing_indicators": False,
            "status_default_audience": "close_friends",
            "profile_photo_visibility": "nobody",
            "about_visibility": "contacts",
            "data_saver": True,
            "notification_previews": False,
            "profile_visibility": "contacts",
            "status_visibility": "nobody",
            "who_can_contact": "contacts",
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    r = client.patch(
        "/api/settings", json={"media_upload_quality": "tiny"}, headers=h
    )
    assert r.status_code == 400, r.text

    data = _export(h)
    s = data["settings"]
    for k in backup_api.SETTINGS_FIELDS:
        assert k in s, k
    assert s["media_upload_quality"] == "original"
    assert s["quiet_start"] == "23:15" and s["quiet_utc_offset"] == 330
    assert s["notif_groups"] is False and s["data_saver"] is True

    # Restore with a mix: valid changes apply, invalid fields are skipped
    # (not the whole restore), export-only sections are ignored safely.
    payload = {
        "app": "kronizen",
        "version": 1,
        "conversations": [],
        "my_statuses": [{"content": "ignore me"}],
        "channels": [{"name": "ignore"}],
        "communities": [{"name": "ignore"}],
        "call_history": [{"peer_username": "ignore"}],
        "settings": {
            "media_upload_quality": "standard",          # valid
            "notif_groups": True,                        # valid
            "status_default_audience": "everyone",       # invalid enum
            "profile_visibility": "friends",             # invalid enum
            "data_saver": "false",                       # bool must be bool
            "typing_indicators": 0,                      # bool must be bool
            "quiet_start": "9:99",                       # strict HH:MM
            "quiet_end": "25:00",                        # strict HH:MM
            "quiet_utc_offset": 9999,                    # out of range
            "quiet_hours_enabled": False,                # valid
        },
    }
    r = client.post("/api/backup/restore", json=payload, headers=h)
    assert r.status_code == 200, r.text
    d = client.get("/api/settings", headers=h).json()["data"]
    assert d["media_upload_quality"] == "standard"
    assert d["notif_groups"] is True
    assert d["quiet_hours_enabled"] is False
    # Invalid ones kept their previous values.
    assert d["status_default_audience"] == "close_friends"
    assert d["profile_visibility"] == "contacts"
    assert d["data_saver"] is True
    assert d["typing_indicators"] is False
    assert d["quiet_start"] == "23:15" and d["quiet_end"] == "06:30"
    assert d["quiet_utc_offset"] == 330


# ── 4. Own-data sections ─────────────────────────────────────────


def test_export_own_data_sections_only_own():
    me_id = _signup("p261me")
    other_id = _signup("p261other")
    h = _headers("p261me")
    from app.models.call import CallHistory
    from app.models.channel import Channel, ChannelFollow
    from app.models.community import Community, CommunityMember
    from app.models.status import Status, StatusReaction, StatusViewer

    now = datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        mine = Status(user_id=me_id, content="hello status", media_type="text",
                      expires_at=now + timedelta(hours=5))
        archived = Status(user_id=me_id, content="old status", caption="cap",
                          media_type="image", media_url="https://cdn.example/a.jpg",
                          created_at=now - timedelta(days=2),
                          expires_at=now - timedelta(days=1))
        theirs = Status(user_id=other_id, content="other status",
                        expires_at=now + timedelta(hours=5))
        db.add_all([mine, archived, theirs])
        db.flush()
        db.add(StatusViewer(status_id=mine.id, viewer_id=other_id))
        db.add(StatusReaction(status_id=mine.id, user_id=other_id, emoji="❤️"))

        owned_ch = Channel(owner_id=me_id, name="My Channel")
        followed_ch = Channel(owner_id=other_id, name="Followed Channel")
        other_ch = Channel(owner_id=other_id, name="Other Channel")
        db.add_all([owned_ch, followed_ch, other_ch])
        db.flush()
        db.add(ChannelFollow(channel_id=followed_ch.id, user_id=me_id, is_muted=True))

        owned_cm = Community(owner_id=me_id, name="My Community")
        joined_cm = Community(owner_id=other_id, name="Joined Community")
        other_cm = Community(owner_id=other_id, name="Other Community")
        db.add_all([owned_cm, joined_cm, other_cm])
        db.flush()
        db.add(CommunityMember(community_id=joined_cm.id, user_id=me_id,
                               role="admin", status="active"))

        db.add_all([
            CallHistory(caller_id=me_id, callee_id=other_id, call_type="video",
                        status="ended", duration_seconds=95,
                        started_at=now - timedelta(hours=2)),
            CallHistory(caller_id=other_id, callee_id=me_id, call_type="voice",
                        status="missed", duration_seconds=0,
                        started_at=now - timedelta(hours=1)),
            CallHistory(caller_id=other_id, callee_id=other_id, call_type="voice",
                        status="ended", duration_seconds=10,
                        started_at=now),
        ])
        db.commit()
    finally:
        db.close()

    data = _export(h)
    statuses = {s["content"]: s for s in data["my_statuses"]}
    assert set(statuses) == {"hello status", "old status"}
    assert statuses["hello status"]["archived"] is False
    assert statuses["hello status"]["view_count"] == 1
    assert statuses["hello status"]["reaction_count"] == 1
    assert statuses["old status"]["archived"] is True
    assert statuses["old status"]["caption"] == "cap"

    channels = {c["name"]: c for c in data["channels"]}
    assert set(channels) == {"My Channel", "Followed Channel"}
    assert channels["My Channel"]["role"] == "owner"
    assert channels["Followed Channel"]["role"] == "follower"
    assert channels["Followed Channel"]["is_muted"] is True

    communities = {c["name"]: c for c in data["communities"]}
    assert set(communities) == {"My Community", "Joined Community"}
    assert communities["My Community"]["role"] == "owner"
    assert communities["Joined Community"]["role"] == "admin"

    calls = data["call_history"]
    assert len(calls) == 2
    assert {c["direction"] for c in calls} == {"outgoing", "incoming"}
    assert all(c["peer_username"] == "p261other" for c in calls)
    outgoing = next(c for c in calls if c["direction"] == "outgoing")
    assert outgoing["call_type"] == "video" and outgoing["duration_seconds"] == 95

    assert data["counts"]["my_statuses"] == 2
    assert data["counts"]["channels"] == 2
    assert data["counts"]["communities"] == 2
    assert data["counts"]["call_history"] == 2
    assert "other status" not in str(data)


# ── 5. Export rate guard ─────────────────────────────────────────


def test_export_rate_guard_429():
    _signup("p261rate")
    h = _headers("p261rate")
    backup_api._reset_export_rate_guard()
    r = client.get("/api/backup/export", headers=h)
    assert r.status_code == 200, r.text
    r = client.get("/api/backup/export", headers=h)
    assert r.status_code == 429, r.text
    assert "Try again" in r.json()["detail"]
    # Resettable (tests / ops) and per-user: another user is unaffected.
    _signup("p261rate2")
    h2 = _headers("p261rate2")
    r = client.get("/api/backup/export", headers=h2)
    assert r.status_code == 200, r.text
    backup_api._reset_export_rate_guard()
    r = client.get("/api/backup/export", headers=h)
    assert r.status_code == 200, r.text
