"""Phase 26 Settings tests. Self-contained temp DB."""

import asyncio
import hashlib
from datetime import timedelta
import os
import sys
import tempfile
from datetime import datetime, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase26_db_")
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
from app.utils.notifications import category_allowed, in_quiet_hours  # noqa: E402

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


def _settings(**kw):
    s = UserSettings(user_id=1)
    for k, v in kw.items():
        setattr(s, k, v)
    return s


def test_quiet_hours_wrap_and_offset():
    # 22:00-07:00 IST (+330): 17:00 UTC = 22:30 IST -> quiet; 10:00 UTC = 15:30 -> not.
    s = _settings(quiet_hours_enabled=True, quiet_start="22:00", quiet_end="07:00", quiet_utc_offset=330)
    assert in_quiet_hours(s, datetime(2026, 12, 23, 17, 0, tzinfo=timezone.utc))
    assert in_quiet_hours(s, datetime(2026, 12, 23, 1, 0, tzinfo=timezone.utc))  # 06:30 IST
    assert not in_quiet_hours(s, datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc))
    # zero-length window never quiet; disabled never quiet
    s2 = _settings(quiet_hours_enabled=True, quiet_start="22:00", quiet_end="22:00", quiet_utc_offset=0)
    assert not in_quiet_hours(s2, datetime(2026, 12, 23, 22, 30, tzinfo=timezone.utc))
    assert not in_quiet_hours(_settings(quiet_hours_enabled=False))


def test_category_rules():
    now = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
    assert category_allowed(_settings(), "group", now)
    assert not category_allowed(_settings(notif_groups=False), "group", now)
    # mention still alerts with groups off; master off silences mention too
    assert category_allowed(_settings(notif_groups=False), "mention", now)
    assert not category_allowed(_settings(message_notifications=False), "mention", now)
    assert not category_allowed(_settings(notif_mentions=False), "mention", now)
    # DND silences calls; quiet hours do not
    assert not category_allowed(_settings(is_muted=True), "call", now)
    q = _settings(quiet_hours_enabled=True, quiet_start="00:00", quiet_end="23:59", quiet_utc_offset=0)
    assert not category_allowed(q, "channel", now)
    assert category_allowed(q, "call", now)
    assert category_allowed(None, "group", now)


def test_settings_roundtrip_and_validation():
    _signup("p26alice")
    h = _headers("p26alice")
    r = client.patch(
        "/api/settings",
        json={
            "notif_groups": False,
            "quiet_hours_enabled": True,
            "quiet_start": "22:30",
            "quiet_end": "6:45",
            "quiet_utc_offset": 330,
            "typing_indicators": False,
            "status_default_audience": "close_friends",
            "profile_photo_visibility": "nobody",
            "data_saver": True,
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["notif_groups"] is False and d["quiet_start"] == "22:30"
    assert d["quiet_end"] == "06:45" and d["quiet_utc_offset"] == 330
    assert d["typing_indicators"] is False
    assert d["status_default_audience"] == "close_friends"
    assert d["profile_photo_visibility"] == "nobody" and d["data_saver"] is True
    assert d["notif_calls"] is True  # untouched default
    for bad in ({"quiet_start": "25:00"}, {"quiet_utc_offset": 9999},
                {"status_default_audience": "everyone"}, {"about_visibility": "friends"}):
        r = client.patch("/api/settings", json=bad, headers=h)
        assert r.status_code == 400, (bad, r.text)


def test_push_gate_blocks_category():
    uid = _signup("p26bob")
    h = _headers("p26bob")
    client.patch("/api/settings", json={"notif_channels": False}, headers=h)
    from app.utils import fcm

    db = SessionLocal()
    try:
        # No tokens registered: gate must return 0 before fan-out either way,
        # so assert via push_allowed + a token row would be sent if allowed.
        from app.utils.notifications import push_allowed

        assert not push_allowed(db, uid, "channel")
        assert push_allowed(db, uid, "community")
        sent = asyncio.run(
            fcm.notify_user_tokens(db, uid, "t", "b", category="channel")
        )
        assert sent == 0
    finally:
        db.close()


def test_split_profile_visibility_and_typing_gate():
    _signup("p26carol")
    _signup("p26dave")
    hc = _headers("p26carol")
    hd = _headers("p26dave")
    # photo nobody, about everyone (inherit), typing off
    r = client.patch(
        "/api/privacy",
        json={"profile_photo_visibility": "nobody", "typing_indicators": False},
        headers=hc,
    )
    assert r.status_code == 200, r.text
    r = client.get("/api/users/p26carol", headers=hd)
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["avatar_url"] is None
    # self still sees own photo field (None only because none uploaded)
    r = client.get("/api/privacy", headers=hc)
    d = r.json()["data"]
    assert d["profile_photo_visibility"] == "nobody"
    assert d["typing_indicators"] is False
    db = SessionLocal()
    try:
        from app.utils.privacy import typing_allowed_for

        carol = db.query(User).filter_by(username="p26carol").first()
        dave = db.query(User).filter_by(username="p26dave").first()
        assert not typing_allowed_for(db, carol.id)
        assert typing_allowed_for(db, dave.id)
    finally:
        db.close()


def test_storage_by_conversation_shape():
    _signup("p26erin")
    h = _headers("p26erin")
    r = client.get("/api/storage", headers=h)
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["by_conversation"] == [] and d["total"] == 0
