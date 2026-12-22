"""Phase 17 backend slice: presence masking, duplicate storage route,
profile/contact privacy, channel mute, muted statuses, self-deletion."""

import itertools
import os
import sys
import time
from datetime import datetime, timezone

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.main import app  # noqa: E402
from app.models.ban import EmailBan  # noqa: E402
from app.models.settings import UserSettings  # noqa: E402
from app.models.user import User  # noqa: E402

create_tables()
client = TestClient(app, raise_server_exceptions=False)
_counter = itertools.count(1)
PASSWORD = "password123"


def _user(prefix):
    n = next(_counter)
    username = f"p17{prefix}{str(int(time.time() * 1000))[-6:]}{n}"
    email = f"{username}@example.com"
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": email,
            "display_name": username,
            "password": PASSWORD,
            "confirm_password": PASSWORD,
        },
    )
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        u = db.query(User).filter_by(email=email).first()
        u.email_verified = True
        db.commit()
        uid = u.id
    finally:
        db.close()
    return {
        "id": uid,
        "username": username,
        "email": email,
        "headers": {"Authorization": f"Bearer {r.json()['data']['access_token']}"},
    }


def _set_settings(uid, **fields):
    db = SessionLocal()
    try:
        s = db.query(UserSettings).filter_by(user_id=uid).first()
        if s is None:
            s = UserSettings(user_id=uid)
            db.add(s)
        for k, v in fields.items():
            setattr(s, k, v)
        db.commit()
    finally:
        db.close()


def _set_user(uid, **fields):
    db = SessionLocal()
    try:
        u = db.query(User).filter_by(id=uid).first()
        for k, v in fields.items():
            setattr(u, k, v)
        db.commit()
    finally:
        db.close()


def _dm(a, b):
    r = client.post(
        "/api/conversations",
        json={"participant_username": b["username"]},
        headers=a["headers"],
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def test_conversation_and_leaderboard_presence_masked():
    a, b = _user("pa"), _user("pb")
    conv_id = _dm(a, b)
    _set_user(
        a["id"], is_online=True, last_seen=datetime.now(timezone.utc)
    )
    _set_user(
        b["id"], is_online=True, last_seen=datetime.now(timezone.utc)
    )
    _set_settings(
        b["id"], online_status_visible="nobody", last_seen_visible="nobody"
    )

    # List serializer: b masked, self unmasked, last_seen key present.
    r = client.get("/api/conversations", headers=a["headers"])
    assert r.status_code == 200, r.text
    conv = next(c for c in r.json()["data"] if c["id"] == conv_id)
    members = {m["user_id"]: m for m in conv["members"]}
    assert members[b["id"]]["is_online"] is False
    assert members[b["id"]]["last_seen"] is None
    assert members[a["id"]]["is_online"] is True
    assert members[a["id"]]["last_seen"] is not None

    # Detail serializer agrees.
    r = client.get(f"/api/conversations/{conv_id}", headers=a["headers"])
    members = {m["user_id"]: m for m in r.json()["data"]["members"]}
    assert members[b["id"]]["is_online"] is False
    assert members[b["id"]]["last_seen"] is None

    # Leaderboard (friends scope keeps b in-window): masked too.
    r = client.post(
        f"/api/conversations/{conv_id}/messages",
        json={"content": "hi"},
        headers=b["headers"],
    )
    assert r.status_code == 200, r.text
    r = client.get(
        "/api/users/leaderboard?scope=friends", headers=a["headers"]
    )
    assert r.status_code == 200, r.text
    row = next(u for u in r.json()["data"]["users"] if u["user_id"] == b["id"])
    assert row["is_online"] is False
    assert row["last_seen"] is None

    # Everyone scope: real presence flows again in the list serializer.
    _set_settings(
        b["id"], online_status_visible="everyone", last_seen_visible="everyone"
    )
    r = client.get("/api/conversations", headers=a["headers"])
    conv = next(c for c in r.json()["data"] if c["id"] == conv_id)
    member_b = next(m for m in conv["members"] if m["user_id"] == b["id"])
    assert member_b["is_online"] is True
    assert member_b["last_seen"] is not None


def test_single_storage_route_keeps_reachable_shape():
    routes = [
        r
        for r in app.routes
        if getattr(r, "path", None) == "/api/storage"
        and "GET" in (getattr(r, "methods", None) or set())
    ]
    assert len(routes) == 1
    a = _user("st")
    r = client.get("/api/storage", headers=a["headers"])
    assert r.status_code == 200, r.text
    # extended.py's handler was the reachable one (no "items" key).
    assert set(r.json()["data"]) == {"images", "videos", "files", "audio", "total"}


def test_profile_visibility_hides_about_and_avatar():
    target, stranger, contact = _user("pt"), _user("ps"), _user("pc")
    _set_user(target["id"], about="secret about", avatar_url="/x.png")
    _dm(contact, target)

    _set_settings(target["id"], profile_visibility="contacts")
    r = client.get(f"/api/users/{target['username']}", headers=stranger["headers"])
    assert r.json()["data"]["about"] is None
    assert r.json()["data"]["avatar_url"] is None
    r = client.get(f"/api/users/{target['username']}", headers=contact["headers"])
    assert r.json()["data"]["about"] == "secret about"
    assert r.json()["data"]["avatar_url"] == "/x.png"
    r = client.get(f"/api/users/{target['username']}", headers=target["headers"])
    assert r.json()["data"]["about"] == "secret about"

    _set_settings(target["id"], profile_visibility="nobody")
    r = client.get(f"/api/users/{target['username']}", headers=contact["headers"])
    assert r.json()["data"]["about"] is None
    assert r.json()["data"]["avatar_url"] is None
    r = client.get(f"/api/users/{target['username']}", headers=target["headers"])
    assert r.json()["data"]["about"] == "secret about"

    _set_settings(target["id"], profile_visibility="everyone")
    r = client.get(f"/api/users/{target['username']}", headers=stranger["headers"])
    assert r.json()["data"]["about"] == "secret about"


def test_who_can_contact_gates_new_dms_only():
    target, stranger, existing = _user("wt"), _user("ws"), _user("we")
    existing_conv = _dm(existing, target)

    _set_settings(target["id"], who_can_contact="nobody")
    r = client.post(
        "/api/conversations",
        json={"participant_username": target["username"]},
        headers=stranger["headers"],
    )
    assert r.status_code == 403, r.text
    # Existing DM is never taken away.
    r = client.post(
        "/api/conversations",
        json={"participant_username": target["username"]},
        headers=existing["headers"],
    )
    assert r.status_code == 200 and r.json()["data"]["id"] == existing_conv

    _set_settings(target["id"], who_can_contact="contacts")
    r = client.post(
        "/api/conversations",
        json={"participant_username": target["username"]},
        headers=stranger["headers"],
    )
    assert r.status_code == 403, r.text
    # A shared group makes them contacts for a new DM.
    r = client.post(
        "/api/conversations",
        json={
            "is_group": True,
            "title": "shared",
            "member_ids": [target["id"], stranger["id"]],
        },
        headers=existing["headers"],
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/api/conversations",
        json={"participant_username": target["username"]},
        headers=stranger["headers"],
    )
    assert r.status_code == 200, r.text


def test_channel_mute_follower_only():
    owner, follower, stranger = _user("co"), _user("cf"), _user("cs")
    r = client.post(
        "/api/channels", json={"name": "MuteMe"}, headers=owner["headers"]
    )
    assert r.status_code == 200, r.text
    cid = r.json()["data"]["id"]
    assert r.json()["data"]["muted"] is False

    # Non-followers (owner included) cannot mute.
    for h in (follower["headers"], owner["headers"], stranger["headers"]):
        r = client.post(
            f"/api/channels/{cid}/mute", json={"muted": True}, headers=h
        )
        assert r.status_code == 403, r.text

    r = client.post(f"/api/channels/{cid}/follow", headers=follower["headers"])
    assert r.status_code == 200 and r.json()["data"]["muted"] is False

    # Shape validation.
    for body in ({}, {"muted": "yes"}, {"muted": 1}):
        r = client.post(
            f"/api/channels/{cid}/mute", json=body, headers=follower["headers"]
        )
        assert r.status_code == 400, r.text

    r = client.post(
        f"/api/channels/{cid}/mute",
        json={"muted": True},
        headers=follower["headers"],
    )
    assert r.status_code == 200 and r.json()["data"]["muted"] is True, r.text
    r = client.get("/api/channels", headers=follower["headers"])
    row = next(c for c in r.json()["data"] if c["id"] == cid)
    assert row["muted"] is True
    # Mute is per-follower: owner still sees muted=False.
    r = client.get("/api/channels", headers=owner["headers"])
    row = next(c for c in r.json()["data"] if c["id"] == cid)
    assert row["muted"] is False

    r = client.post(
        f"/api/channels/{cid}/mute",
        json={"muted": False},
        headers=follower["headers"],
    )
    assert r.status_code == 200 and r.json()["data"]["muted"] is False
    r = client.post(
        "/api/channels/999999999/mute",
        json={"muted": True},
        headers=follower["headers"],
    )
    assert r.status_code == 404


def test_muted_statuses_bucket():
    author, viewer = _user("sa"), _user("sv")
    _dm(viewer, author)  # contacts, so the status is visible
    r = client.post(
        "/api/status",
        data={"content": "hello status", "privacy": "contacts"},
        headers=author["headers"],
    )
    assert r.status_code == 200, r.text
    sid = r.json()["data"]["id"]

    def feed():
        r = client.get("/api/status/feed", headers=viewer["headers"])
        assert r.status_code == 200, r.text
        return r.json()["data"]

    data = feed()
    assert any(s["id"] == sid for s in data["recent"])
    assert data["muted"] == [] and data["muted_user_ids"] == []

    # Guards.
    assert (
        client.post(
            f"/api/status/mute/{viewer['id']}", headers=viewer["headers"]
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/status/mute/999999999", headers=viewer["headers"]
        ).status_code
        == 404
    )

    r = client.post(
        f"/api/status/mute/{author['id']}", headers=viewer["headers"]
    )
    assert r.status_code == 200 and r.json()["data"]["muted"] is True
    # Idempotent.
    assert (
        client.post(
            f"/api/status/mute/{author['id']}", headers=viewer["headers"]
        ).status_code
        == 200
    )
    data = feed()
    assert any(s["id"] == sid for s in data["muted"])
    assert not any(s["id"] == sid for s in data["recent"] + data["viewed"])
    assert data["muted_user_ids"] == [author["id"]]

    # Even after viewing, muted stays in the muted bucket, not viewed.
    assert (
        client.post(
            f"/api/status/{sid}/view", headers=viewer["headers"]
        ).status_code
        == 200
    )
    data = feed()
    assert any(s["id"] == sid for s in data["muted"])
    assert not any(s["id"] == sid for s in data["viewed"])

    r = client.delete(
        f"/api/status/mute/{author['id']}", headers=viewer["headers"]
    )
    assert r.status_code == 200 and r.json()["data"]["muted"] is False
    assert (
        client.delete(
            f"/api/status/mute/{author['id']}", headers=viewer["headers"]
        ).status_code
        == 200
    )
    data = feed()
    assert data["muted"] == [] and data["muted_user_ids"] == []
    assert any(s["id"] == sid for s in data["viewed"])


def _delete_me(user, body):
    return client.request(
        "DELETE", "/api/users/me", json=body, headers=user["headers"]
    )


def test_self_delete_local_requires_password_and_does_not_ban():
    victim, bystander = _user("dv"), _user("db")

    assert client.request("DELETE", "/api/users/me", json={}).status_code == 401
    for body in ({}, {"confirmation": victim["username"]},
                 {"password": "wrong-password",
                  "confirmation": victim["username"]}):
        r = _delete_me(victim, body)
        assert r.status_code == 403, r.text
    # Failed attempts changed nothing.
    assert (
        client.get("/api/users/me/profile", headers=victim["headers"]).status_code
        == 200
    )

    r = _delete_me(
        victim, {"password": PASSWORD, "confirmation": victim["username"]}
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"] == {"deleted": True, "user_id": victim["id"]}
    assert "kb_refresh=" in r.headers.get("set-cookie", "")

    db = SessionLocal()
    try:
        u = db.query(User).filter_by(id=victim["id"]).first()
        assert u.is_active is False and u.is_online is False
        assert u.username == f"deleted_user_{victim['id']}"
        # Self-deletion must not ban the email.
        assert (
            db.query(EmailBan).filter_by(email=victim["email"]).first() is None
        )
        other = db.query(User).filter_by(id=bystander["id"]).first()
        assert other.is_active is True
        assert other.username == bystander["username"]
    finally:
        db.close()
    # Old token is dead.
    assert (
        client.get("/api/users/me/profile", headers=victim["headers"]).status_code
        == 401
    )


def test_self_delete_oauth_requires_username_confirmation():
    victim = _user("do")
    _set_user(victim["id"], auth_provider="google")

    for body in ({}, {"confirmation": "not-my-username"},
                 {"password": PASSWORD}):
        r = _delete_me(victim, body)
        assert r.status_code == 403, r.text
    assert (
        client.get("/api/users/me/profile", headers=victim["headers"]).status_code
        == 200
    )

    r = _delete_me(victim, {"confirmation": victim["username"]})
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        u = db.query(User).filter_by(id=victim["id"]).first()
        assert u.is_active is False
        assert (
            db.query(EmailBan).filter_by(email=victim["email"]).first() is None
        )
    finally:
        db.close()
