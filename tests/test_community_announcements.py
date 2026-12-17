"""Community announcement thread: fan-out collapses into one WhatsApp-style thread."""

import hashlib
import os
import sys
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.main import app
from app.database.connection import SessionLocal, create_tables
from app.models.user import User
from app.models.verification import VerificationCode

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
    return str(int(time.time() * 1000))[-5:] + str(os.getpid() % 97)


def _setup(suffix):
    """Owner + member + outsider, two groups, one community with both linked."""
    owner, mem, out = f"cown{suffix}", f"cmem{suffix}", f"cout{suffix}"
    for u in (owner, mem, out):
        _signup(u, f"{u}@ex.com")
    ho = {"Authorization": f"Bearer {_token(owner)}"}
    hm = {"Authorization": f"Bearer {_token(mem)}"}
    hx = {"Authorization": f"Bearer {_token(out)}"}
    gids = []
    for title in ("G1", "G2"):
        r = client.post(
            "/api/conversations",
            json={"is_group": True, "title": title, "member_usernames": [mem]},
            headers=ho,
        )
        assert r.status_code == 200, r.text
        gids.append(r.json()["data"]["id"])
    r = client.post(
        "/api/communities", json={"name": "Club", "description": "d"}, headers=ho
    )
    assert r.status_code == 200, r.text
    cid = r.json()["data"]["id"]
    for gid in gids:
        r = client.post(
            f"/api/communities/{cid}/groups",
            json={"conversation_id": gid},
            headers=ho,
        )
        assert r.status_code == 200, r.text
    return cid, gids, ho, hm, hx


def test_announce_fans_out_and_thread_dedupes():
    cid, gids, ho, hm, hx = _setup(_s())
    r = client.post(
        f"/api/communities/{cid}/announce", json={"content": "Hello all"}, headers=ho
    )
    assert r.status_code == 200, r.text
    assert sorted(r.json()["data"]["reached"]) == sorted(gids)

    # One thread item (not one per group), prefix stripped, groups noted.
    r = client.get(f"/api/communities/{cid}/announcements", headers=ho)
    assert r.status_code == 200, r.text
    thread = r.json()["data"]
    assert len(thread) == 1, thread
    item = thread[0]
    assert item["text"] == "Hello all"
    assert "📢" not in item["text"]
    assert sorted(item["groups"]) == ["G1", "G2"]
    assert item["sender_username"] is not None

    # Member (non-owner) can read the same thread.
    r = client.get(f"/api/communities/{cid}/announcements", headers=hm)
    assert r.status_code == 200, r.text
    assert len(r.json()["data"]) == 1

    # Second announcement lands newest-last.
    r = client.post(
        f"/api/communities/{cid}/announce", json={"content": "Second"}, headers=ho
    )
    assert r.status_code == 200, r.text
    thread = client.get(f"/api/communities/{cid}/announcements", headers=ho).json()[
        "data"
    ]
    assert [t["text"] for t in thread] == ["Hello all", "Second"]


def test_announcements_limit_counts_deduped_items():
    cid, gids, ho, hm, hx = _setup(_s())
    for i in range(12):
        r = client.post(
            f"/api/communities/{cid}/announce", json={"content": f"msg-{i}"}, headers=ho
        )
        assert r.status_code == 200, r.text
    r = client.get(f"/api/communities/{cid}/announcements?limit=10", headers=ho)
    assert r.status_code == 200, r.text
    thread = r.json()["data"]
    # 12 announcements fanned out to 2 groups each (24 copies):
    # limit=10 must return the newest 10 distinct announcements.
    assert [t["text"] for t in thread] == [f"msg-{i}" for i in range(2, 12)]


def test_announcement_guards():
    cid, gids, ho, hm, hx = _setup(_s())
    # Outsider cannot read.
    r = client.get(f"/api/communities/{cid}/announcements", headers=hx)
    assert r.status_code == 403, r.text
    # Member cannot announce.
    r = client.post(
        f"/api/communities/{cid}/announce", json={"content": "hi"}, headers=hm
    )
    assert r.status_code == 403, r.text
    # Empty community reads as an empty thread, not an error.
    r = client.post("/api/communities", json={"name": "Empty"}, headers=ho)
    assert r.status_code == 200, r.text
    empty = r.json()["data"]["id"]
    r = client.get(f"/api/communities/{empty}/announcements", headers=ho)
    assert r.status_code == 200, r.text
    assert r.json()["data"] == []


def _get_community(cid, ho):
    r = client.get("/api/communities", headers=ho)
    assert r.status_code == 200, r.text
    for c in r.json()["data"]:
        if c["id"] == cid:
            return c
    raise AssertionError(f"community {cid} not listed")


def test_community_description_length_bound():
    cid, gids, ho, hm, hx = _setup(_s())

    # Create: exactly 500 chars is accepted, 501 is rejected with 400.
    r = client.post(
        "/api/communities",
        json={"name": "BoundOK", "description": "x" * 500},
        headers=ho,
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"]["description"] == "x" * 500
    r = client.post(
        "/api/communities",
        json={"name": "BoundBad", "description": "x" * 501},
        headers=ho,
    )
    assert r.status_code == 400, r.text
    assert "too long" in r.json()["detail"]

    # Update: 500 accepted, 501 rejected and the stored value is unchanged.
    r = client.patch(
        f"/api/communities/{cid}", json={"description": "y" * 500}, headers=ho
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"]["description"] == "y" * 500
    r = client.patch(
        f"/api/communities/{cid}", json={"description": "y" * 501}, headers=ho
    )
    assert r.status_code == 400, r.text
    assert _get_community(cid, ho)["description"] == "y" * 500

    # A rejected update must not partially apply a valid sibling field.
    r = client.patch(
        f"/api/communities/{cid}",
        json={"name": "ShouldNotStick", "description": "y" * 501},
        headers=ho,
    )
    assert r.status_code == 400, r.text
    assert _get_community(cid, ho)["name"] == "Club"

    # Legacy over-limit stored description: still readable, and a patch that
    # does not touch description succeeds; rewriting it over the bound fails.
    from app.models.community import Community

    db = SessionLocal()
    try:
        db.query(Community).filter_by(id=cid).first().description = "L" * 600
        db.commit()
    finally:
        db.close()
    r = client.patch(f"/api/communities/{cid}", json={"name": "Renamed"}, headers=ho)
    assert r.status_code == 200, r.text
    assert r.json()["data"]["description"] == "L" * 600
    r = client.patch(
        f"/api/communities/{cid}", json={"description": "L" * 600}, headers=ho
    )
    assert r.status_code == 400, r.text


def test_community_non_string_fields_400_not_500():
    cid, gids, ho, hm, hx = _setup(_s())
    bad_values = [123, True, ["x"], {"x": 1}]

    # Create: non-string name/description -> 400 (was 500 via .strip()).
    for bad in bad_values:
        r = client.post(
            "/api/communities", json={"name": bad, "description": "d"}, headers=ho
        )
        assert r.status_code == 400, (bad, r.text)
        r = client.post(
            "/api/communities", json={"name": "Ok", "description": bad}, headers=ho
        )
        assert r.status_code == 400, (bad, r.text)

    # Update: non-string name/description -> 400 (was silently str()-coerced).
    for bad in bad_values:
        r = client.patch(f"/api/communities/{cid}", json={"name": bad}, headers=ho)
        assert r.status_code == 400, (bad, r.text)
        r = client.patch(
            f"/api/communities/{cid}", json={"description": bad}, headers=ho
        )
        assert r.status_code == 400, (bad, r.text)
    assert _get_community(cid, ho)["name"] == "Club"
    assert _get_community(cid, ho)["description"] == "d"

    # Announce: non-string content -> 400 (was 500 via .strip()).
    for bad in bad_values:
        r = client.post(
            f"/api/communities/{cid}/announce", json={"content": bad}, headers=ho
        )
        assert r.status_code == 400, (bad, r.text)
    # None/missing content still reads as the original "required" 400.
    r = client.post(f"/api/communities/{cid}/announce", json={}, headers=ho)
    assert r.status_code == 400, r.text


def test_community_list_limit_applies_after_visibility_filter():
    cid, gids, ho, hm, hx = _setup(_s())
    # The newest communities globally are hx's (invisible to ho/hm). The
    # limit must window the *visible* list, not the global newest-first
    # list: applying it first made older owned/member communities vanish
    # from the panel once enough newer invisible communities existed.
    for i in range(3):
        r = client.post("/api/communities", json={"name": f"Other{i}"}, headers=hx)
        assert r.status_code == 200, r.text

    # Owner: cid is ho's only visible community; limit=1 must return it,
    # not [] (the single newest global row, Other2, is invisible to ho).
    r = client.get("/api/communities?limit=1", headers=ho)
    assert r.status_code == 200, r.text
    assert [c["id"] for c in r.json()["data"]] == [cid], r.text

    # Member: visibility via linked-group membership behaves the same.
    r = client.get("/api/communities?limit=1", headers=hm)
    assert r.status_code == 200, r.text
    assert [c["id"] for c in r.json()["data"]] == [cid], r.text

    # The bound still applies after filtering, newest visible first.
    r = client.get("/api/communities?limit=2", headers=hx)
    assert r.status_code == 200, r.text
    assert [c["name"] for c in r.json()["data"]] == ["Other2", "Other1"], r.text
