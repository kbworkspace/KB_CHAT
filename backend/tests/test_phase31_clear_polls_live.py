"""Phase 31: clear-chat polls watermark + live location session."""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase31_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)

AI_IMG = "https://image.pollinations.ai/prompt/pizza?width=768&height=768&seed=1&model=flux&nologo=true"
CDN_IMG = "https://res.cloudinary.com/demo/image/upload/dish.jpg"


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


def _conv(member_ids):
    db = SessionLocal()
    try:
        c = Conversation(is_group=True, title="g")
        db.add(c)
        db.flush()
        for uid in member_ids:
            db.add(ConversationMember(conversation_id=c.id, user_id=uid))
        db.commit()
        return c.id
    finally:
        db.close()


def _setup(tag):
    a = _signup(f"p31{tag}_a")
    b = _signup(f"p31{tag}_b")
    cid = _conv([a, b])
    return a, b, cid, _headers(f"p31{tag}_a"), _headers(f"p31{tag}_b")


def _poll(cid, h, q="Old?"):
    r = client.post(f"/api/conversations/{cid}/polls", headers=h,
                    json={"question": q, "options": ["A", "B"]})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _listed(cid, h):
    r = client.get(f"/api/conversations/{cid}/polls", headers=h)
    assert r.status_code == 200, r.text
    return [p["id"] for p in r.json()["data"]]


def test_clear_hides_old_polls_for_clearer_only_new_poll_visible():
    a, b, cid, ha, hb = _setup("clear")
    old = _poll(cid, ha)
    assert old["id"] in _listed(cid, hb)
    r = client.post(f"/api/conversations/{cid}/clear", headers=hb)
    assert r.status_code == 200, r.text
    assert r.json()["data"]["cleared_polls_before_id"] >= old["id"]
    # Clearer no longer sees it; creator still does (per-user clear).
    assert old["id"] not in _listed(cid, hb)
    assert old["id"] in _listed(cid, ha)
    # Extras endpoint (chat flow) respects it too.
    rx = client.get(f"/api/conversations/{cid}/extras", headers=hb)
    assert old["id"] not in [p["id"] for p in rx.json()["data"]["polls"]]
    # Stale vote on cleared poll is refused, not resurrected.
    rv = client.post(f"/api/polls/{old['id']}/vote", headers=hb,
                     json={"option_ids": [old["options"][0]["id"]]})
    assert rv.status_code == 404, rv.text
    # New poll after clear shows for everyone.
    new = _poll(cid, ha, "New?")
    assert new["id"] in _listed(cid, hb)
    assert old["id"] not in _listed(cid, hb)


def test_clear_all_deletes_polls_for_everyone():
    a, b, cid, ha, hb = _setup("all")
    # Make A owner (setup creates plain members).
    db = SessionLocal()
    try:
        m = db.query(ConversationMember).filter_by(conversation_id=cid, user_id=a).first()
        m.role = "owner"; db.commit()
    finally:
        db.close()
    old = _poll(cid, ha)
    # Non-owner scope=all refused before mutation.
    r = client.post(f"/api/conversations/{cid}/clear?scope=all", headers=hb)
    assert r.status_code == 403, r.text
    assert old["id"] in _listed(cid, ha)
    r = client.post(f"/api/conversations/{cid}/clear?scope=all", headers=ha)
    assert r.status_code == 200, r.text
    assert r.json()["data"]["deleted_polls"] == 1
    assert _listed(cid, ha) == [] and _listed(cid, hb) == []


def test_live_location_session_roundtrip_member_only():
    a, b, cid, ha, hb = _setup("live")
    r = client.post("/api/live-location/start", headers=ha, json={
        "conversation_id": cid, "lat": 13.0827, "lon": 80.2707,
        "accuracy": 12, "duration_minutes": 60})
    assert r.status_code == 200, r.text
    s = r.json()["data"]
    assert s["active"] is True and s["lat"] == 13.0827
    # Other member can fetch the card session; stop flips active off.
    rg = client.get(f"/api/live-location/{s['id']}", headers=hb)
    assert rg.status_code == 200 and rg.json()["data"]["active"] is True
    rs = client.post(f"/api/live-location/{s['id']}/stop", headers=ha)
    assert rs.json()["data"]["active"] is False
    assert rs.json()["data"]["stopped_at"]
