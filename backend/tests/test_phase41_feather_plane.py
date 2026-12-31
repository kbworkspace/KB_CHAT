"""Phase 41 Morning Feather + Paper Plane tests. Self-contained temp DB."""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase41_db_")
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


def _setup(suffix):
    names = {k: f"p41{k}{suffix}" for k in ("own", "pal", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    # own <-> pal are contacts; out shares no conversation with own.
    r = client.post(
        "/api/conversations", json={"participant_id": ids["pal"]}, headers=h["own"]
    )
    assert r.status_code == 200, r.text
    return names, ids, h, r.json()["data"]["id"]


def test_feather_today_deterministic_and_post_audience():
    names, ids, h, _cid = _setup(_s())
    r = client.get("/api/status/feather/today", headers=h["own"])
    assert r.status_code == 200, r.text
    today = r.json()["data"]
    assert today["prompt_en"] and today["prompt_id"] and "prompt_ta" not in today
    assert today["already_answered"] is False
    # Same prompt for everyone today.
    other = client.get("/api/status/feather/today", headers=h["pal"]).json()["data"]
    assert other["prompt_id"] == today["prompt_id"]
    # Deterministic rotation helper.
    from datetime import date

    from app.api.status import FEATHER_PROMPTS, feather_prompt_for_date

    d = date(2026, 12, 28)
    assert feather_prompt_for_date(d)["prompt_id"] == FEATHER_PROMPTS[d.toordinal() % len(FEATHER_PROMPTS)][0]
    assert feather_prompt_for_date(d) == feather_prompt_for_date(d)

    # Post feather (contacts audience): pal sees it with badge fields,
    # outsider does not.
    r = client.post(
        "/api/status/feather",
        json={"content": "Morning tea on the terrace", "prompt_id": today["prompt_id"]},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    st = r.json()["data"]
    assert st["kind"] == "feather" and st["prompt_id"] == today["prompt_id"]
    assert st["prompt_text"] == today["prompt_en"]
    feed_pal = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    seen = [s for s in feed_pal["recent"] + feed_pal["viewed"] if s["id"] == st["id"]]
    assert seen and seen[0]["kind"] == "feather"
    feed_out = client.get("/api/status/feed", headers=h["out"]).json()["data"]
    assert all(s["id"] != st["id"] for s in feed_out["recent"] + feed_out["viewed"])
    # Already answered + second feather for same prompt is a conflict.
    again = client.get("/api/status/feather/today", headers=h["own"]).json()["data"]
    assert again["already_answered"] is True and again["my_status_id"] == st["id"]
    r = client.post(
        "/api/status/feather",
        json={"content": "again", "prompt_id": today["prompt_id"]},
        headers=h["own"],
    )
    assert r.status_code == 409
    # Existing reactions/replies work on a feather.
    r = client.post(f"/api/status/{st['id']}/react", json={"emoji": "❤️"}, headers=h["pal"])
    assert r.status_code == 200, r.text
    r = client.post(f"/api/status/{st['id']}/reply", json={"content": "Lovely"}, headers=h["pal"])
    assert r.status_code == 200, r.text


def test_feather_privacy_selected_and_composer_kind():
    names, ids, h, _cid = _setup(_s())
    today = client.get("/api/status/feather/today", headers=h["own"]).json()["data"]
    # Phase 48: selected audience with nobody picked is a 400 (was a
    # silently nobody-visible 200); picking pal works and pal sees it.
    r = client.post(
        "/api/status/feather",
        json={"content": "just me", "prompt_id": today["prompt_id"],
              "privacy": "selected", "allowed_ids": []},
        headers=h["own"],
    )
    assert r.status_code == 400, r.text
    r = client.post(
        "/api/status/feather",
        json={"content": "just pal", "prompt_id": today["prompt_id"],
              "privacy": "selected", "allowed_ids": [ids["pal"]]},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    feed_pal = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    assert any(s["id"] == r.json()["data"]["id"] for s in feed_pal["recent"] + feed_pal["viewed"])
    feed_out = client.get("/api/status/feed", headers=h["out"]).json()["data"]
    assert all(s["id"] != r.json()["data"]["id"] for s in feed_out["recent"] + feed_out["viewed"])
    # Composer path: kind=feather form fields; spoofed kind dropped.
    r = client.post(
        "/api/status",
        data={"content": "via composer", "media_type": "text", "privacy": "contacts",
              "kind": "feather", "prompt_id": today["prompt_id"]},
        headers=h["pal"],
    )
    assert r.json()["data"]["kind"] == "feather"
    r = client.post(
        "/api/status",
        data={"content": "spoof", "media_type": "text", "kind": "plane"},
        headers=h["pal"],
    )
    assert r.json()["data"]["kind"] == "regular"
    # Unknown prompt rejected on the dedicated endpoint.
    r = client.post(
        "/api/status/feather",
        json={"content": "x", "prompt_id": "no-such-prompt"},
        headers=h["out"],
    )
    assert r.status_code == 400


def test_paper_plane_anonymous_no_leak_reply_thank():
    names, ids, h, cid = _setup(_s())
    r = client.post(
        "/api/status/paper-plane",
        json={"recipient_id": ids["pal"], "note": "You are doing great",
              "reveal_sender": False, "prompt": "One kind thing?"},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    plane_id = r.json()["data"]["id"]
    inbox = client.get("/api/status/paper-planes", headers=h["pal"]).json()["data"]
    assert len(inbox["inbox"]) == 1
    got = inbox["inbox"][0]
    assert got["note"] == "You are doing great" and got["prompt"] == "One kind thing?"
    assert got["sender"] is None and got["reveal_sender"] is False
    # No leak anywhere in the payload: sender id/name/username absent.
    raw = str(inbox)
    assert names["own"] not in raw
    assert f"'user_id': {ids['own']}" not in raw and f'"user_id": {ids["own"]}' not in raw
    # Thank flies back; sender sees it in sent list.
    r = client.post(f"/api/status/paper-planes/{plane_id}/thank",
                    json={"emoji": "🙏"}, headers=h["pal"])
    assert r.status_code == 200 and r.json()["data"]["thank_emoji"] == "🙏"
    # Anonymous reply stays on the plane (no chat, no identity leak).
    r = client.post(f"/api/status/paper-planes/{plane_id}/reply",
                    json={"content": "Thank you, whoever you are"}, headers=h["pal"])
    assert r.status_code == 200, r.text
    assert r.json()["data"]["conversation_id"] is None
    assert r.json()["data"]["sender"] is None
    sent = client.get("/api/status/paper-planes", headers=h["own"]).json()["data"]["sent"]
    assert sent[0]["reply_text"] == "Thank you, whoever you are"
    assert sent[0]["thank_emoji"] == "🙏"
    assert sent[0]["recipient"]["user_id"] == ids["pal"]
    # Second reply conflicts; outsider cannot touch the plane.
    assert client.post(f"/api/status/paper-planes/{plane_id}/reply",
                       json={"content": "again"}, headers=h["pal"]).status_code == 409
    assert client.post(f"/api/status/paper-planes/{plane_id}/thank",
                       json={"emoji": "❤️"}, headers=h["out"]).status_code == 404


def test_paper_plane_revealed_reply_starts_chat():
    names, ids, h, cid = _setup(_s())
    r = client.post(
        "/api/status/paper-plane",
        json={"recipient_id": ids["pal"], "note": "Coffee tomorrow?", "reveal_sender": True},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    plane_id = r.json()["data"]["id"]
    inbox = client.get("/api/status/paper-planes", headers=h["pal"]).json()["data"]["inbox"]
    assert inbox[0]["sender"]["user_id"] == ids["own"]
    r = client.post(f"/api/status/paper-planes/{plane_id}/reply",
                    json={"content": "Yes, 9am"}, headers=h["pal"])
    assert r.status_code == 200, r.text
    assert r.json()["data"]["conversation_id"] == cid
    msgs = client.get(f"/api/conversations/{cid}/messages", headers=h["own"]).json()["data"]
    items = msgs["messages"] if isinstance(msgs, dict) else msgs
    assert any("paper plane" in (m.get("content") or "") for m in items)


def test_paper_plane_guards_block_contact_rate_expiry():
    names, ids, h, _cid = _setup(_s())
    # Non-contact and self rejected.
    assert client.post("/api/status/paper-plane",
                       json={"recipient_id": ids["out"], "note": "hi"},
                       headers=h["own"]).status_code == 403
    assert client.post("/api/status/paper-plane",
                       json={"recipient_id": ids["own"], "note": "hi"},
                       headers=h["own"]).status_code == 400
    # Per-recipient daily rate limit (3).
    for i in range(3):
        r = client.post("/api/status/paper-plane",
                        json={"recipient_id": ids["pal"], "note": f"note {i}"},
                        headers=h["own"])
        assert r.status_code == 200, r.text
    assert client.post("/api/status/paper-plane",
                       json={"recipient_id": ids["pal"], "note": "one more"},
                       headers=h["own"]).status_code == 429
    # Block either way stops planes.
    from app.models.user import BlockedUser

    db = SessionLocal()
    try:
        db.add(BlockedUser(blocker_id=ids["pal"], blocked_id=ids["own"]))
        db.commit()
    finally:
        db.close()
    assert client.post("/api/status/paper-plane",
                       json={"recipient_id": ids["pal"], "note": "blocked"},
                       headers=h["own"]).status_code == 403
    # Expired plane disappears from inbox and cannot be answered.
    from app.models.status import PaperPlane

    db = SessionLocal()
    try:
        plane = db.query(PaperPlane).filter_by(recipient_id=ids["pal"]).first()
        plane.expires_at = datetime.now(timezone.utc) - timedelta(hours=1)
        plane.created_at = datetime.now(timezone.utc) - timedelta(hours=25)
        pid = plane.id
        db.commit()
    finally:
        db.close()
    inbox = client.get("/api/status/paper-planes", headers=h["pal"]).json()["data"]["inbox"]
    assert all(p["id"] != pid for p in inbox)
    assert client.post(f"/api/status/paper-planes/{pid}/reply",
                       json={"content": "late"}, headers=h["pal"]).status_code == 404


def test_feather_expiry_leaves_feed():
    names, ids, h, _cid = _setup(_s())
    today = client.get("/api/status/feather/today", headers=h["own"]).json()["data"]
    r = client.post("/api/status/feather",
                    json={"content": "short lived", "prompt_id": today["prompt_id"]},
                    headers=h["own"])
    sid = r.json()["data"]["id"]
    from app.models.status import Status

    db = SessionLocal()
    try:
        row = db.query(Status).filter_by(id=sid).first()
        row.expires_at = datetime.now(timezone.utc) - timedelta(hours=1)
        row.created_at = datetime.now(timezone.utc) - timedelta(hours=25)
        db.commit()
    finally:
        db.close()
    feed = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    assert all(s["id"] != sid for s in feed["recent"] + feed["viewed"])
    # Expired feather no longer counts as answered.
    again = client.get("/api/status/feather/today", headers=h["own"]).json()["data"]
    assert again["already_answered"] is False
