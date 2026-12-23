"""Phase 23 Channels: admins, post edit/pin, unread, search, insights,
notification targets. Self-contained temp DB like Phase 21 tests.
"""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase23_db_")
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
    """Owner + admin-to-be + follower + outsider; one channel, one post."""
    names = {k: f"p23{k}{suffix}" for k in ("own", "adm", "fol", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    r = client.post(
        "/api/channels",
        json={"name": f"Daily Notes {suffix}", "description": "Notes", "category": "tech"},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    cid = r.json()["data"]["id"]
    r = client.post(
        f"/api/channels/{cid}/posts",
        json={"content": "Welcome to the channel"},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    return cid, names, ids, h


def _row(cid, headers):
    rows = client.get("/api/channels", headers=headers).json()["data"]
    return next(c for c in rows if c["id"] == cid)


def test_admin_lifecycle_and_permissions():
    cid, names, ids, h = _setup(_s())
    # Only owner manages admins; unknown user 404; owner-as-admin 400.
    assert client.post(
        f"/api/channels/{cid}/admins", json={"username": names["adm"]}, headers=h["fol"]
    ).status_code == 403
    assert client.post(
        f"/api/channels/{cid}/admins", json={"username": "nope-nope"}, headers=h["own"]
    ).status_code == 404
    assert client.post(
        f"/api/channels/{cid}/admins", json={"username": names["own"]}, headers=h["own"]
    ).status_code == 400
    r = client.post(
        f"/api/channels/{cid}/admins",
        json={"username": f"@{names['adm']}"},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"]["user_id"] == ids["adm"]
    # Duplicate rejected.
    assert client.post(
        f"/api/channels/{cid}/admins", json={"username": names["adm"]}, headers=h["own"]
    ).status_code == 400
    # Admin flags in list; admin does not inflate followers.
    row = _row(cid, h["adm"])
    assert row["is_admin"] is True and row["admin_count"] == 1
    assert row["follower_count"] == 0 and row["unread_count"] == 0
    # Admin reads without following, posts, and creates polls.
    assert client.get(f"/api/channels/{cid}/posts", headers=h["adm"]).status_code == 200
    r = client.post(
        f"/api/channels/{cid}/posts", json={"content": "Admin update"}, headers=h["adm"]
    )
    assert r.status_code == 200, r.text
    admin_post = r.json()["data"]["id"]
    r = client.post(
        f"/api/channels/{cid}/polls",
        json={"question": "Next topic?", "options": ["A", "B"]},
        headers=h["adm"],
    )
    assert r.status_code == 200, r.text
    poll_id = r.json()["data"]["id"]
    # Admin cannot edit the channel or delete the owner's post.
    assert client.patch(
        f"/api/channels/{cid}", json={"name": "Hijack"}, headers=h["adm"]
    ).status_code == 403
    owner_post = client.get(f"/api/channels/{cid}/posts", headers=h["own"]).json()["data"][0]
    assert client.delete(
        f"/api/channels/{cid}/posts/{owner_post['id']}", headers=h["adm"]
    ).status_code == 403
    # Admin closes own poll; follower cannot close it (already closed -> creator path).
    assert client.post(
        f"/api/channels/{cid}/polls/{poll_id}/close", json={}, headers=h["adm"]
    ).status_code == 200
    # Roster visible to a follower, not to an outsider.
    client.post(f"/api/channels/{cid}/follow", headers=h["fol"])
    admins = client.get(f"/api/channels/{cid}/admins", headers=h["fol"]).json()["data"]
    assert [a["username"] for a in admins] == [names["adm"]]
    assert client.get(f"/api/channels/{cid}/admins", headers=h["out"]).status_code == 403
    # Removal: admin loses posting immediately.
    assert client.delete(
        f"/api/channels/{cid}/admins/{ids['adm']}", headers=h["own"]
    ).status_code == 200
    assert client.post(
        f"/api/channels/{cid}/posts", json={"content": "Nope"}, headers=h["adm"]
    ).status_code == 403
    assert client.delete(
        f"/api/channels/{cid}/admins/{ids['adm']}", headers=h["own"]
    ).status_code == 404
    assert admin_post  # silence linter-style unused


def test_post_edit_pin_search_and_unread():
    cid, names, ids, h = _setup(_s())
    client.post(f"/api/channels/{cid}/follow", headers=h["fol"])
    # Baseline: history before following is not unread.
    assert _row(cid, h["fol"])["unread_count"] == 0
    r = client.post(
        f"/api/channels/{cid}/posts",
        json={"content": "Exam timetable is out"},
        headers=h["own"],
    )
    post_id = r.json()["data"]["id"]
    client.post(
        f"/api/channels/{cid}/posts", json={"content": "Holiday notice"}, headers=h["own"]
    )
    assert _row(cid, h["fol"])["unread_count"] == 2
    assert _row(cid, h["own"])["unread_count"] == 0
    # Mark read clears; outsider cannot.
    assert client.post(f"/api/channels/{cid}/read", headers=h["out"]).status_code == 403
    r = client.post(f"/api/channels/{cid}/read", headers=h["fol"])
    assert r.json()["data"]["unread_count"] == 0
    # Search matches content case-insensitively, reader-only.
    rows = client.get(
        f"/api/channels/{cid}/posts?q=TIMETABLE", headers=h["fol"]
    ).json()["data"]
    assert [p["id"] for p in rows] == [post_id]
    assert client.get(
        f"/api/channels/{cid}/posts?q=x", headers=h["out"]
    ).status_code == 403
    # Edit: author ok with edited_at; follower forbidden; empty rejected.
    r = client.patch(
        f"/api/channels/{cid}/posts/{post_id}",
        json={"content": "Exam timetable updated"},
        headers=h["own"],
    )
    assert r.status_code == 200 and r.json()["data"]["edited_at"], r.text
    assert client.patch(
        f"/api/channels/{cid}/posts/{post_id}",
        json={"content": "Hijack"},
        headers=h["fol"],
    ).status_code == 403
    assert client.patch(
        f"/api/channels/{cid}/posts/{post_id}", json={"content": "  "}, headers=h["own"]
    ).status_code == 400
    # Pin/unpin: owner ok, follower forbidden, bad payload 400.
    r = client.post(
        f"/api/channels/{cid}/posts/{post_id}/pin",
        json={"pinned": True},
        headers=h["own"],
    )
    assert r.json()["data"]["is_pinned"] is True
    assert client.post(
        f"/api/channels/{cid}/posts/{post_id}/pin",
        json={"pinned": False},
        headers=h["fol"],
    ).status_code == 403
    assert client.post(
        f"/api/channels/{cid}/posts/{post_id}/pin",
        json={"pinned": "yes"},
        headers=h["own"],
    ).status_code == 400
    rows = client.get(f"/api/channels/{cid}/posts", headers=h["fol"]).json()["data"]
    assert next(p for p in rows if p["id"] == post_id)["is_pinned"] is True


def test_insights_real_counts_and_notification_targets():
    cid, names, ids, h = _setup(_s())
    client.post(f"/api/channels/{cid}/follow", headers=h["fol"])
    client.post(
        f"/api/channels/{cid}/admins", json={"username": names["adm"]}, headers=h["own"]
    )
    post_id = client.get(f"/api/channels/{cid}/posts", headers=h["own"]).json()["data"][0]["id"]
    client.post(
        f"/api/channels/{cid}/posts/{post_id}/reactions",
        json={"emoji": "❤️"},
        headers=h["fol"],
    )
    r = client.post(
        f"/api/channels/{cid}/polls",
        json={"question": "Ok?", "options": ["Yes", "No"]},
        headers=h["own"],
    )
    poll = r.json()["data"]
    client.post(
        f"/api/channels/{cid}/polls/{poll['id']}/vote",
        json={"option_ids": [poll["options"][0]["id"]]},
        headers=h["fol"],
    )
    # Follower/outsider cannot see insights; owner and admin can.
    assert client.get(f"/api/channels/{cid}/insights", headers=h["fol"]).status_code == 403
    assert client.get(f"/api/channels/{cid}/insights", headers=h["out"]).status_code == 403
    ins = client.get(f"/api/channels/{cid}/insights", headers=h["adm"]).json()["data"]
    assert ins["followers"] == 1 and ins["posts"] == 1 and ins["polls"] == 1
    assert ins["reactions"] == 1 and ins["poll_votes"] == 1 and ins["admins"] == 1
    assert ins["new_followers_7d"] == 1 and ins["posts_7d"] == 1
    assert ins["top_post"]["post_id"] == post_id and ins["top_post"]["reactions"] == 1
    assert "views" not in ins
    # Notification targets: unmuted follower + admin + owner, minus sender;
    # muted follower excluded.
    from app.database.connection import SessionLocal as SL
    from app.services import channels as svc

    db = SL()
    try:
        c = svc.get_channel(db, cid)
        assert svc.notification_targets(db, c, ids["own"]) == sorted(
            [ids["adm"], ids["fol"]]
        )
    finally:
        db.close()
    client.post(f"/api/channels/{cid}/mute", json={"muted": True}, headers=h["fol"])
    db = SL()
    try:
        c = svc.get_channel(db, cid)
        assert svc.notification_targets(db, c, ids["own"]) == [ids["adm"]]
        # Admin posting notifies owner (and not themselves).
        assert svc.notification_targets(db, c, ids["adm"]) == [ids["own"]]
    finally:
        db.close()


def test_forward_post_real_count_and_permissions():
    """Phase 23.1: forward pill count increments only on a real forward
    into a chat/group the actor belongs to; label is honest."""
    cid, names, ids, h = _setup(_s())
    client.post(f"/api/channels/{cid}/follow", headers=h["fol"])
    post = client.get(f"/api/channels/{cid}/posts", headers=h["fol"]).json()["data"][0]
    assert post["forward_count"] == 0
    # Follower's group (fol + out) and a group fol is NOT in (own + out).
    r = client.post(
        "/api/conversations",
        json={"is_group": True, "title": "Crew", "member_usernames": [names["out"]]},
        headers=h["fol"],
    )
    assert r.status_code == 200, r.text
    gid = r.json()["data"]["id"]
    r = client.post(
        "/api/conversations",
        json={"is_group": True, "title": "Not mine", "member_usernames": [names["out"]]},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    other_gid = r.json()["data"]["id"]

    def fwd(headers, targets):
        return client.post(
            f"/api/channels/{cid}/posts/{post['id']}/forward",
            json={"conversation_ids": targets},
            headers=headers,
        )

    # Outsider (not a reader) cannot forward; count does not move.
    assert fwd(h["out"], [gid]).status_code == 403
    # Empty / invalid targets rejected; count does not move.
    assert fwd(h["fol"], []).status_code == 400
    assert fwd(h["fol"], ["x"]).status_code == 400
    # Only non-member targets: nothing created, count does not move.
    assert fwd(h["fol"], [other_gid]).status_code == 403
    row = client.get(f"/api/channels/{cid}/posts", headers=h["fol"]).json()["data"][0]
    assert row["forward_count"] == 0
    # Real forward into own group (+ duplicate id + non-member id mixed):
    # exactly one message, count +1, honest label in the group.
    r = fwd(h["fol"], [gid, gid, other_gid])
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["forwarded_to"] == [gid] and data["forward_count"] == 1
    msgs = client.get(
        f"/api/conversations/{gid}/messages", headers=h["out"]
    ).json()["data"]
    items = msgs["messages"] if isinstance(msgs, dict) else msgs
    assert len(items) == 1
    assert items[0]["content"].startswith("↪ Forwarded from Daily Notes")
    assert "Welcome to the channel" in items[0]["content"]
    # Second real forward increments again; insights report the total.
    assert fwd(h["fol"], [gid]).json()["data"]["forward_count"] == 2
    ins = client.get(f"/api/channels/{cid}/insights", headers=h["own"]).json()["data"]
    assert ins["forwards"] == 2
    # Unknown post 404s without touching the count.
    assert client.post(
        f"/api/channels/{cid}/posts/999999/forward",
        json={"conversation_ids": [gid]},
        headers=h["fol"],
    ).status_code == 404
