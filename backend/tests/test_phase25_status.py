"""Phase 25 Status tests. Self-contained temp DB."""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase25_db_")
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



def _setup(suffix):
    names = {k: f"p25{k}{suffix}" for k in ("own", "pal", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    # own <-> pal are contacts (share a 1:1 conversation); out is not.
    r = client.post(
        "/api/conversations",
        json={"participant_id": ids["pal"]},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    return names, ids, h, r.json()["data"]["id"]


def _post(headers, **fields):
    data = {"content": "hello status", "media_type": "text", "privacy": "contacts"}
    data.update(fields)
    r = client.post("/api/status", data=data, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def test_reactions_toggle_aggregate_and_privacy():
    names, ids, h, _cid = _setup(_s())
    st = _post(h["own"], link_url="https://example.com/x", font_style="serif",
               mentioned_ids=str(ids["pal"]))
    assert st["link_url"] == "https://example.com/x"
    assert st["font_style"] == "serif"
    assert st["mentions"][0]["user_id"] == ids["pal"]
    # Bad link rejected; bad font dropped.
    r = client.post("/api/status", data={"content": "x", "link_url": "javascript:alert(1)"}, headers=h["own"])
    assert r.status_code == 400
    # Outsider cannot react (not a contact); owner cannot react to own.
    assert client.post(f"/api/status/{st['id']}/react", json={"emoji": "❤️"}, headers=h["out"]).status_code == 404
    assert client.post(f"/api/status/{st['id']}/react", json={"emoji": "❤️"}, headers=h["own"]).status_code == 400
    assert client.post(f"/api/status/{st['id']}/react", json={"emoji": "💩"}, headers=h["pal"]).status_code == 400
    r = client.post(f"/api/status/{st['id']}/react", json={"emoji": "❤️"}, headers=h["pal"])
    assert r.json()["data"]["my_reaction"] == "❤️"
    # Change, then toggle off, then on again: always one row.
    r = client.post(f"/api/status/{st['id']}/react", json={"emoji": "🔥"}, headers=h["pal"])
    assert r.json()["data"]["my_reaction"] == "🔥"
    mine = client.get("/api/status/my", headers=h["own"]).json()["data"]
    row = next(x for x in mine if x["id"] == st["id"])
    assert row["reaction_counts"] == {"🔥": 1} and row["reaction_count"] == 1
    assert row["reactions"][0]["user_id"] == ids["pal"]
    assert row["view_count"] == 1  # reacting marked viewed
    # Non-owner feed hides totals but shows my_reaction.
    feed = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    seen = feed["recent"] + feed["viewed"]
    prow = next(x for x in seen if x["id"] == st["id"])
    assert prow["my_reaction"] == "🔥" and prow["reaction_counts"] == {}
    r = client.post(f"/api/status/{st['id']}/react", json={"emoji": "🔥"}, headers=h["pal"])
    assert r.json()["data"]["my_reaction"] is None
    mine = client.get("/api/status/my", headers=h["own"]).json()["data"]
    assert next(x for x in mine if x["id"] == st["id"])["reaction_count"] == 0


def test_close_friends_snapshot_and_list():
    names, ids, h, _cid = _setup(_s())
    # Empty list cannot post to Close Friends.
    r = client.post("/api/status", data={"content": "cf", "privacy": "close_friends"}, headers=h["own"])
    assert r.status_code == 400
    r = client.put("/api/status/close-friends", json={"friend_ids": [ids["pal"], ids["own"], 999999]}, headers=h["own"])
    assert r.json()["data"]["friend_ids"] == [ids["pal"]]
    got = client.get("/api/status/close-friends", headers=h["own"]).json()["data"]
    assert got["friends"][0]["username"] == names["pal"]
    st = _post(h["own"], content="for close friends", privacy="close_friends")
    assert st["privacy"] == "close_friends"
    feed = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    assert any(x["id"] == st["id"] for x in feed["recent"] + feed["viewed"])
    feed_out = client.get("/api/status/feed", headers=h["out"]).json()["data"]
    assert not any(x["id"] == st["id"] for x in feed_out["recent"] + feed_out["viewed"])
    # Removing pal afterwards does not widen/narrow the posted snapshot,
    # but the next Close Friends post is blocked (empty list).
    client.put("/api/status/close-friends", json={"friend_ids": []}, headers=h["own"])
    feed = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    assert any(x["id"] == st["id"] for x in feed["recent"] + feed["viewed"])
    r = client.post("/api/status", data={"content": "cf2", "privacy": "close_friends"}, headers=h["own"])
    assert r.status_code == 400


def test_archive_repost_and_quoted_reply():
    names, ids, h, cid = _setup(_s())
    st = _post(h["own"], content="archive me please")
    # Quoted reply lands in the existing 1:1 with honest preview.
    r = client.post(f"/api/status/{st['id']}/reply", json={"content": "nice one"}, headers=h["pal"])
    assert r.status_code == 200, r.text
    assert r.json()["data"]["conversation_id"] == cid
    msgs = client.get(f"/api/conversations/{cid}/messages", headers=h["own"]).json()["data"]
    items = msgs["messages"] if isinstance(msgs, dict) else msgs
    assert any("Replied to your status" in (m.get("content") or "") and "archive me please" in m["content"] and "nice one" in m["content"] for m in items)
    # Outsider / own / empty replies rejected.
    assert client.post(f"/api/status/{st['id']}/reply", json={"content": "hi"}, headers=h["out"]).status_code == 404
    assert client.post(f"/api/status/{st['id']}/reply", json={"content": "hi"}, headers=h["own"]).status_code == 400
    assert client.post(f"/api/status/{st['id']}/reply", json={"content": "  "}, headers=h["pal"]).status_code == 400
    # Expire it in DB: archive lists it, feed/my do not, repost revives.
    from app.models.status import Status

    db = SessionLocal()
    try:
        row = db.query(Status).filter_by(id=st["id"]).first()
        row.expires_at = datetime.now(timezone.utc) - timedelta(hours=1)
        row.created_at = datetime.now(timezone.utc) - timedelta(hours=25)
        db.commit()
    finally:
        db.close()
    arch = client.get("/api/status/archive", headers=h["own"]).json()["data"]
    assert [x["id"] for x in arch] == [st["id"]]
    assert arch[0]["view_count"] == 1
    assert client.get("/api/status/archive", headers=h["pal"]).json()["data"] == []
    assert client.post(f"/api/status/{st['id']}/repost", headers=h["pal"]).status_code == 403
    r = client.post(f"/api/status/{st['id']}/repost", headers=h["own"])
    assert r.status_code == 200, r.text
    clone = r.json()["data"]
    assert clone["id"] != st["id"] and clone["content"] == "archive me please"
    assert clone["view_count"] == 0 and clone["reaction_count"] == 0
    feed = client.get("/api/status/feed", headers=h["pal"]).json()["data"]
    assert any(x["id"] == clone["id"] for x in feed["recent"])
