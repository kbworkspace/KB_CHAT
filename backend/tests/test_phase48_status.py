"""Phase 48 Status bug fixes: blocks, fail-closed privacy, limit-after-filter.
Self-contained temp DB."""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase48_status_db_")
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
    names = {k: f"p48{k}{suffix}" for k in ("own", "pal", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    # own <-> pal are contacts; out shares no conversation with own.
    r = client.post(
        "/api/conversations", json={"participant_id": ids["pal"]}, headers=h["own"]
    )
    assert r.status_code == 200, r.text
    return names, ids, h, r.json()["data"]["id"]


def _post(headers, **fields):
    data = {"content": "hello status", "media_type": "text", "privacy": "contacts"}
    data.update(fields)
    r = client.post("/api/status", data=data, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _feed_ids(headers):
    d = client.get("/api/status/feed", headers=headers).json()["data"]
    return [s["id"] for s in d["my_status"] + d["recent"] + d["viewed"] + d["muted"]]


def test_blocked_user_cannot_view_react_reply_or_be_mention_notified():
    names, ids, h, _cid = _setup(_s())
    st = _post(h["own"], content="before block")
    assert st["id"] in _feed_ids(h["pal"])
    # pal blocks own: own's statuses vanish for pal, pal cannot view/react.
    r = client.post(f"/api/contacts/{ids['own']}/block", headers=h["pal"])
    assert r.status_code == 200, r.text
    assert st["id"] not in _feed_ids(h["pal"])
    assert client.post(f"/api/status/{st['id']}/view", headers=h["pal"]).status_code == 404
    assert client.post(
        f"/api/status/{st['id']}/react", json={"emoji": "❤️"}, headers=h["pal"]
    ).status_code == 404
    assert client.post(
        f"/api/status/{st['id']}/reply", json={"content": "hi"}, headers=h["pal"]
    ).status_code == 404
    # Mentioning a blocked person must not notify them (unit-level: the
    # notify helper filters blocked ids before any WS/push fan-out).
    from app.api import status as status_mod
    from app.models.status import Status

    sent = []
    orig = status_mod._notify_status_users
    status_mod._notify_status_users = lambda db, targets, *a, **k: sent.extend(targets)
    try:
        db = SessionLocal()
        try:
            author = db.query(User).filter_by(id=ids["own"]).first()
            row = db.query(Status).filter_by(id=st["id"]).first()
            row.mentioned_user_ids = [ids["pal"]]
            db.commit()
            status_mod._notify_mentions(db, row, author)
        finally:
            db.close()
    finally:
        status_mod._notify_status_users = orig
    assert sent == []
    # Unblock restores visibility (valid flow unchanged).
    client.post(f"/api/contacts/{ids['own']}/unblock", headers=h["pal"])
    assert st["id"] in _feed_ids(h["pal"])
    # Reverse direction: author blocks viewer -> viewer loses access too.
    client.post(f"/api/contacts/{ids['pal']}/block", headers=h["own"])
    assert st["id"] not in _feed_ids(h["pal"])
    assert client.post(f"/api/status/{st['id']}/view", headers=h["pal"]).status_code == 404


def test_invalid_privacy_and_empty_selected_fail_closed():
    names, ids, h, _cid = _setup(_s())
    # Omitted/empty privacy keeps the documented "contacts" default;
    # any supplied unknown value is rejected.
    for bad in ("everyone", "public", "CONTACTS"):
        r = client.post(
            "/api/status",
            data={"content": "x", "privacy": bad},
            headers=h["own"],
        )
        assert r.status_code == 400, (bad, r.text)
    # Empty / unparseable selected audience is a 400, not a silent post.
    for allowed in (None, "", "[]", "abc"):
        data = {"content": "x", "privacy": "selected"}
        if allowed is not None:
            data["allowed_ids"] = allowed
        r = client.post("/api/status", data=data, headers=h["own"])
        assert r.status_code == 400, (allowed, r.text)
    # Feather endpoint same rules.
    today = client.get("/api/status/feather/today", headers=h["own"]).json()["data"]
    r = client.post(
        "/api/status/feather",
        json={"content": "x", "prompt_id": today["prompt_id"], "privacy": "everyone"},
        headers=h["own"],
    )
    assert r.status_code == 400
    r = client.post(
        "/api/status/feather",
        json={"content": "x", "prompt_id": today["prompt_id"],
              "privacy": "selected", "allowed_ids": []},
        headers=h["own"],
    )
    assert r.status_code == 400
    # Valid selected still works and only the picked person sees it.
    st = _post(h["own"], content="for pal", privacy="selected",
               allowed_ids=str(ids["pal"]))
    assert st["id"] in _feed_ids(h["pal"])
    assert st["id"] not in _feed_ids(h["out"])
    # A legacy row with unknown stored privacy is nobody-visible.
    from app.models.status import Status

    db = SessionLocal()
    try:
        row = Status(user_id=ids["own"], content="legacy", privacy="everyone",
                     expires_at=datetime.now(timezone.utc) + timedelta(hours=1))
        db.add(row)
        db.commit()
        legacy_id = row.id
    finally:
        db.close()
    assert legacy_id not in _feed_ids(h["pal"])
    assert client.post(f"/api/status/{legacy_id}/view", headers=h["pal"]).status_code == 404


def test_feed_limit_applies_after_privacy_filter():
    names, ids, h, _cid = _setup(_s())
    visible = _post(h["own"], content="visible oldest")
    # Newer invisible rows (nobody + selected-to-outsider) must not eat
    # the limit window: with limit=1 pal still gets the visible status.
    for i in range(5):
        _post(h["own"], content=f"nobody {i}", privacy="nobody")
    _post(h["own"], content="for out", privacy="selected",
          allowed_ids=str(ids["out"]))
    d = client.get("/api/status/feed?limit=1", headers=h["pal"]).json()["data"]
    got = [s["id"] for s in d["recent"] + d["viewed"]]
    assert got == [visible["id"]]


def test_my_and_archive_limits_apply_after_expiry_filter():
    names, ids, h, _cid = _setup(_s())
    from app.models.status import Status

    now = datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        # Newest rows expired, older row live: /my?limit=1 must return live.
        live = Status(user_id=ids["own"], content="live", privacy="contacts",
                      created_at=now - timedelta(hours=2),
                      expires_at=now + timedelta(hours=22))
        db.add(live)
        for i in range(3):
            db.add(Status(user_id=ids["own"], content=f"expired {i}",
                          privacy="contacts",
                          created_at=now - timedelta(minutes=30 - i),
                          expires_at=now - timedelta(minutes=1)))
        # Archive: newest rows live (above), older expired within 30d.
        arch = Status(user_id=ids["own"], content="archived", privacy="contacts",
                      created_at=now - timedelta(days=2),
                      expires_at=now - timedelta(days=1))
        db.add(arch)
        db.commit()
        live_id, arch_id = live.id, arch.id
    finally:
        db.close()
    mine = client.get("/api/status/my?limit=1", headers=h["own"]).json()["data"]
    assert [s["id"] for s in mine] == [live_id]
    archived = client.get("/api/status/archive?limit=1", headers=h["own"]).json()["data"]
    assert archived and archived[0]["id"] != live_id
    # The 30-day archived row is reachable once the window is big enough,
    # and live rows never appear in the archive.
    archived = client.get("/api/status/archive?limit=50", headers=h["own"]).json()["data"]
    arch_ids = [s["id"] for s in archived]
    assert arch_id in arch_ids and live_id not in arch_ids
