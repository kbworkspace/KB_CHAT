"""Phase 18 item 1: public Communities discover / join / leave.

Self-contained DB setup: this file lives under backend/tests/ (outside the
root tests/conftest.py), so point DATABASE_URL at a temp SQLite file before
any app import, unless a harness already configured one. Never touches the
development database.
"""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase18_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(_dir, 'test.db')}"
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


def _signup(username, email):
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": email,
            "display_name": username,
            "password": "password123",
            "confirm_password": "password123",
        },
    )
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        db.query(User).filter_by(email=email.lower()).first().email_verified = True
        db.commit()
    finally:
        db.close()


def _token(username):
    r = client.post(
        "/api/auth/login", json={"identifier": username, "password": "password123"}
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    if "access_token" in data:
        return data["access_token"]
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
    return r2.json()["data"]["access_token"]


def _s():
    return str(int(time.time() * 1000))[-6:] + str(os.getpid() % 97)


def _setup(suffix):
    """Owner + linked-group member + outsider; one private community with a
    linked group (owner+member) and one announcement already posted."""
    owner, mem, out = f"p18own{suffix}", f"p18mem{suffix}", f"p18out{suffix}"
    for u in (owner, mem, out):
        _signup(u, f"{u}@ex.com")
    ho = {"Authorization": f"Bearer {_token(owner)}"}
    hm = {"Authorization": f"Bearer {_token(mem)}"}
    hx = {"Authorization": f"Bearer {_token(out)}"}
    r = client.post(
        "/api/conversations",
        json={"is_group": True, "title": "Crew", "member_usernames": [mem]},
        headers=ho,
    )
    assert r.status_code == 200, r.text
    gid = r.json()["data"]["id"]
    r = client.post(
        "/api/communities",
        json={"name": f"Chess Circle {suffix}", "description": "Weekly boards"},
        headers=ho,
    )
    assert r.status_code == 200, r.text
    cid = r.json()["data"]["id"]
    assert r.json()["data"]["is_public"] is False  # private by default
    assert r.json()["data"]["role"] == "owner"
    r = client.post(
        f"/api/communities/{cid}/groups", json={"conversation_id": gid}, headers=ho
    )
    assert r.status_code == 200, r.text
    r = client.post(
        f"/api/communities/{cid}/announce", json={"content": "Meet Friday"}, headers=ho
    )
    assert r.status_code == 200, r.text
    return cid, ho, hm, hx


def _make_public(cid, ho):
    r = client.patch(f"/api/communities/{cid}", json={"is_public": True}, headers=ho)
    assert r.status_code == 200, r.text
    assert r.json()["data"]["is_public"] is True


def test_private_community_hidden_from_discover_detail_and_join():
    cid, ho, hm, hx = _setup(_s())
    r = client.get("/api/communities/discover", headers=hx)
    assert r.status_code == 200, r.text
    assert cid not in [c["id"] for c in r.json()["data"]]
    # Outsider: detail and join do not confirm it exists; announcements gated.
    assert client.get(f"/api/communities/{cid}", headers=hx).status_code == 404
    assert client.post(f"/api/communities/{cid}/join", headers=hx).status_code == 404
    assert (
        client.get(f"/api/communities/{cid}/announcements", headers=hx).status_code
        == 403
    )
    # Linked-group member still sees it, with the honest 'linked' role.
    rows = client.get("/api/communities", headers=hm).json()["data"]
    mine = [c for c in rows if c["id"] == cid]
    assert mine and mine[0]["role"] == "linked" and mine[0]["joined"] is False
    # Owner + linked member = 2 unique people.
    assert mine[0]["member_count"] == 2


def test_public_discover_search_and_announcement_gate_until_join():
    suffix = _s()
    cid, ho, hm, hx = _setup(suffix)
    _make_public(cid, ho)

    # Discoverable + searchable by name and description, case-insensitively.
    for q in ("chess", "WEEKLY", suffix):
        rows = client.get(
            f"/api/communities/discover?q={q}", headers=hx
        ).json()["data"]
        found = [c for c in rows if c["id"] == cid]
        assert found, (q, rows)
        assert found[0]["is_public"] is True
        assert found[0]["joined"] is False and found[0]["role"] is None
        # Metadata only for non-members: no linked groups leak.
        assert found[0]["groups"] == [] and found[0]["group_count"] == 1
        assert found[0]["member_count"] == 2
    rows = client.get("/api/communities/discover?q=no-such-thing-zzz", headers=hx).json()["data"]
    assert cid not in [c["id"] for c in rows]

    # Detail metadata readable, announcements gated until join.
    assert client.get(f"/api/communities/{cid}", headers=hx).status_code == 200
    r = client.get(f"/api/communities/{cid}/announcements", headers=hx)
    assert r.status_code == 403 and "Join" in r.json()["detail"]
    # Non-owner still cannot announce.
    assert (
        client.post(
            f"/api/communities/{cid}/announce", json={"content": "hi"}, headers=hx
        ).status_code
        == 403
    )


def test_join_leave_idempotent_and_list_membership():
    cid, ho, hm, hx = _setup(_s())
    _make_public(cid, ho)

    r = client.post(f"/api/communities/{cid}/join", headers=hx)
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["role"] == "member" and data["joined"] is True
    # Owner + linked member + joiner, each counted once.
    assert data["member_count"] == 3
    # Joining again is a no-op success, count unchanged.
    r = client.post(f"/api/communities/{cid}/join", headers=hx)
    assert r.status_code == 200 and r.json()["data"]["member_count"] == 3

    # Joined community appears in the member's own list; announcements open.
    rows = client.get("/api/communities", headers=hx).json()["data"]
    assert [c["role"] for c in rows if c["id"] == cid] == ["member"]
    thread = client.get(f"/api/communities/{cid}/announcements", headers=hx).json()["data"]
    assert [t["text"] for t in thread] == ["Meet Friday"]
    # Discover now flags it joined.
    rows = client.get("/api/communities/discover", headers=hx).json()["data"]
    assert [c["joined"] for c in rows if c["id"] == cid] == [True]

    # Leave (POST), then leave again (DELETE): both succeed.
    r = client.post(f"/api/communities/{cid}/leave", headers=hx)
    assert r.status_code == 200 and r.json()["data"]["joined"] is False
    assert r.json()["data"]["member_count"] == 2
    r = client.delete(f"/api/communities/{cid}/leave", headers=hx)
    assert r.status_code == 200, r.text
    rows = client.get("/api/communities", headers=hx).json()["data"]
    assert cid not in [c["id"] for c in rows]
    assert (
        client.get(f"/api/communities/{cid}/announcements", headers=hx).status_code
        == 403
    )


def test_owner_cannot_leave_and_owner_join_is_noop():
    cid, ho, hm, hx = _setup(_s())
    _make_public(cid, ho)
    r = client.post(f"/api/communities/{cid}/leave", headers=ho)
    assert r.status_code == 400, r.text
    assert "owner cannot leave" in r.json()["detail"].lower()
    assert client.delete(f"/api/communities/{cid}/leave", headers=ho).status_code == 400
    r = client.post(f"/api/communities/{cid}/join", headers=ho)
    assert r.status_code == 200 and r.json()["data"]["role"] == "owner"
    assert r.json()["data"]["member_count"] == 2  # no duplicate owner row


def test_only_owner_can_set_public_and_bool_validated():
    cid, ho, hm, hx = _setup(_s())
    # Linked member cannot flip visibility (403); outsider gets 404 so
    # a private community's existence is never confirmed (Phase 21).
    r = client.patch(
        f"/api/communities/{cid}", json={"is_public": True}, headers=hm
    )
    assert r.status_code == 403, r.text
    r = client.patch(
        f"/api/communities/{cid}", json={"is_public": True}, headers=hx
    )
    assert r.status_code == 404, r.text
    rows = client.get("/api/communities/discover", headers=hx).json()["data"]
    assert cid not in [c["id"] for c in rows]  # still private
    # Non-bool values rejected, nothing partially applies.
    for bad in ("true", 1, 0, []):
        r = client.patch(
            f"/api/communities/{cid}",
            json={"name": "ShouldNotStick", "is_public": bad},
            headers=ho,
        )
        assert r.status_code == 400, (bad, r.text)
    mine = [c for c in client.get("/api/communities", headers=ho).json()["data"] if c["id"] == cid][0]
    assert mine["is_public"] is False and "ShouldNotStick" not in mine["name"]
    # Owner can create public directly, and can make it private again.
    r = client.post(
        "/api/communities", json={"name": "Open Club", "is_public": True}, headers=ho
    )
    assert r.status_code == 200 and r.json()["data"]["is_public"] is True
    _make_public(cid, ho)
    r = client.patch(f"/api/communities/{cid}", json={"is_public": False}, headers=ho)
    assert r.status_code == 200 and r.json()["data"]["is_public"] is False
    rows = client.get("/api/communities/discover", headers=hx).json()["data"]
    assert cid not in [c["id"] for c in rows]
