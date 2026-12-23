"""Phase 21 Communities: categories/tags/rules/avatar, invites, roles,
join approval, roster, mute, report, announcement pin/edit/react.

Self-contained temp DB like Phase 18 tests.
"""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase21_db_")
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


def _setup(suffix, public=True, join_mode="open"):
    """Owner + member + outsider + second outsider; one community."""
    names = {k: f"p21{k}{suffix}" for k in ("own", "mem", "out", "two")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    r = client.post(
        "/api/communities",
        json={
            "name": f"Study Hub {suffix}",
            "description": "Notes and revision",
            "is_public": public,
            "join_mode": join_mode,
            "category": "study",
            "tags": ["#Exams", "notes", "exams"],
            "rules": "Be kind. No spam.",
            "avatar_theme": "ocean",
        },
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["category"] == "Study"
    assert data["tags"] == ["exams", "notes"]
    assert data["rules"] == "Be kind. No spam."
    assert data["avatar_theme"] == "ocean"
    return data["id"], ids, h


def test_discover_category_tag_sort_and_validation():
    cid, ids, h = _setup(_s())
    rows = client.get(
        "/api/communities/discover?category=Study&tag=exams", headers=h["out"]
    ).json()["data"]
    assert cid in [c["id"] for c in rows]
    rows = client.get(
        "/api/communities/discover?category=Gaming", headers=h["out"]
    ).json()["data"]
    assert cid not in [c["id"] for c in rows]
    rows = client.get(
        "/api/communities/discover?q=notes&sort=members", headers=h["out"]
    ).json()["data"]
    assert cid in [c["id"] for c in rows]
    assert client.get(
        "/api/communities/discover?sort=trending", headers=h["out"]
    ).status_code == 400
    # Bad profile values rejected without partial apply.
    for payload in (
        {"tags": ["x" * 25]},
        {"tags": [str(i) for i in range(9)]},
        {"avatar_url": "javascript:alert(1)"},
        {"avatar_theme": "neon"},
        {"join_mode": "secret"},
        {"rules": "x" * 2001},
    ):
        r = client.patch(f"/api/communities/{cid}", json=payload, headers=h["own"])
        assert r.status_code == 400, (payload, r.text)


def test_invite_private_join_expiry_limit_revoke_and_secrecy():
    cid, ids, h = _setup(_s(), public=False)
    # Private: not discoverable, detail 404 for outsider.
    assert client.get(f"/api/communities/{cid}", headers=h["out"]).status_code == 404
    # Only owner manages invite.
    assert client.post(f"/api/communities/{cid}/invite", json={}, headers=h["out"]).status_code == 404
    r = client.post(
        f"/api/communities/{cid}/invite",
        json={"expires_days": 7, "max_uses": 1},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    code = r.json()["data"]["code"]
    assert code and r.json()["data"]["active"] is True
    # Preview works, code not echoed, groups hidden.
    prev = client.get(f"/api/communities/invite/{code}", headers=h["out"]).json()["data"]
    assert prev["id"] == cid and prev["invite_code"] is None and prev["groups"] == []
    # Member view never contains the code.
    r = client.post(f"/api/communities/invite/{code}/join", headers=h["out"])
    assert r.status_code == 200 and r.json()["data"]["role"] == "member"
    assert r.json()["data"]["invite_code"] is None
    # Use limit reached for the next person.
    assert client.post(f"/api/communities/invite/{code}/join", headers=h["two"]).status_code == 410
    # Existing member re-opening does not consume / error.
    assert client.post(f"/api/communities/invite/{code}/join", headers=h["out"]).status_code == 200
    # Regenerate invalidates old code; revoke kills the new one.
    r = client.post(f"/api/communities/{cid}/invite", json={}, headers=h["own"])
    code2 = r.json()["data"]["code"]
    assert code2 != code
    assert client.get(f"/api/communities/invite/{code}", headers=h["two"]).status_code == 404
    assert client.delete(f"/api/communities/{cid}/invite", headers=h["own"]).status_code == 200
    assert client.post(f"/api/communities/invite/{code2}/join", headers=h["two"]).status_code == 404
    # Invalid limits rejected.
    assert client.post(
        f"/api/communities/{cid}/invite", json={"max_uses": 0}, headers=h["own"]
    ).status_code == 400


def test_join_approval_flow():
    cid, ids, h = _setup(_s(), public=True, join_mode="approval")
    r = client.post(f"/api/communities/{cid}/join", headers=h["out"])
    assert r.status_code == 200 and r.json()["data"]["role"] == "pending"
    assert r.json()["data"]["joined"] is False
    assert r.json()["data"]["member_count"] == 1  # pending not counted
    # No access while pending.
    assert client.get(f"/api/communities/{cid}/announcements", headers=h["out"]).status_code == 403
    assert client.get(f"/api/communities/{cid}/members", headers=h["out"]).status_code == 403
    # Owner sees pending in roster; member-count pending_count.
    roster = client.get(f"/api/communities/{cid}/members", headers=h["own"]).json()["data"]
    assert [p["user_id"] for p in roster["pending"]] == [ids["out"]]
    mine = [c for c in client.get("/api/communities", headers=h["own"]).json()["data"] if c["id"] == cid][0]
    assert mine["pending_count"] == 1
    # Reject, re-request, approve.
    assert client.post(f"/api/communities/{cid}/members/{ids['out']}/reject", headers=h["own"]).status_code == 200
    client.post(f"/api/communities/{cid}/join", headers=h["out"])
    assert client.post(f"/api/communities/{cid}/members/{ids['out']}/approve", headers=h["own"]).status_code == 200
    assert client.get(f"/api/communities/{cid}/announcements", headers=h["out"]).status_code == 200
    roster = client.get(f"/api/communities/{cid}/members", headers=h["out"]).json()["data"]
    assert roster["total"] == 2 and roster["pending"] == []


def test_roles_promote_remove_transfer():
    cid, ids, h = _setup(_s())
    client.post(f"/api/communities/{cid}/join", headers=h["mem"])
    client.post(f"/api/communities/{cid}/join", headers=h["out"])
    # Member cannot promote; owner can.
    assert client.patch(
        f"/api/communities/{cid}/members/{ids['out']}", json={"role": "admin"}, headers=h["mem"]
    ).status_code == 403
    assert client.patch(
        f"/api/communities/{cid}/members/{ids['mem']}", json={"role": "admin"}, headers=h["own"]
    ).status_code == 200
    # Admin can announce + edit + remove plain member, not other admin/owner.
    assert client.post(
        f"/api/communities/{cid}/announce", json={"content": "Admin note"}, headers=h["mem"]
    ).status_code == 200
    assert client.delete(f"/api/communities/{cid}/members/{ids['own']}", headers=h["mem"]).status_code == 400
    assert client.delete(f"/api/communities/{cid}/members/{ids['out']}", headers=h["mem"]).status_code == 200
    # Transfer to admin; old owner becomes admin, new owner controls invite.
    r = client.post(
        f"/api/communities/{cid}/transfer", json={"user_id": ids["mem"]}, headers=h["own"]
    )
    assert r.status_code == 200 and r.json()["data"]["role"] == "admin"
    assert r.json()["data"]["owner_id"] == ids["mem"]
    assert client.post(f"/api/communities/{cid}/invite", json={}, headers=h["mem"]).status_code == 200
    assert client.post(f"/api/communities/{cid}/invite", json={}, headers=h["own"]).status_code == 403
    # New owner can demote old owner; roster roles honest.
    assert client.patch(
        f"/api/communities/{cid}/members/{ids['own']}", json={"role": "member"}, headers=h["mem"]
    ).status_code == 200
    roster = client.get(f"/api/communities/{cid}/members", headers=h["mem"]).json()["data"]
    roles = {m["user_id"]: m["role"] for m in roster["members"]}
    assert roles[ids["mem"]] == "owner" and roles[ids["own"]] == "member"


def test_roster_search_mute_report():
    cid, ids, h = _setup(_s())
    client.post(f"/api/communities/{cid}/join", headers=h["mem"])
    roster = client.get(f"/api/communities/{cid}/members?q=p21mem", headers=h["own"]).json()["data"]
    assert [m["user_id"] for m in roster["members"]] == [ids["mem"]]
    assert roster["total"] == 2  # total before search filter
    # Outsider cannot read roster of public community before joining.
    assert client.get(f"/api/communities/{cid}/members", headers=h["out"]).status_code == 403
    # Mute syncs in dict; invalid rejected.
    r = client.post(f"/api/communities/{cid}/mute", json={"muted": True}, headers=h["mem"])
    assert r.json()["data"]["muted"] is True
    assert client.post(f"/api/communities/{cid}/mute", json={"muted": "yes"}, headers=h["mem"]).status_code == 400
    r = client.post(f"/api/communities/{cid}/mute", json={"muted": False}, headers=h["mem"])
    assert r.json()["data"]["muted"] is False
    # Report community + member, deduped; bad reason/self rejected.
    r = client.post(f"/api/communities/{cid}/report", json={"reason": "spam"}, headers=h["mem"])
    assert r.status_code == 200
    r2 = client.post(f"/api/communities/{cid}/report", json={"reason": "spam"}, headers=h["mem"])
    assert r2.json()["data"]["id"] == r.json()["data"]["id"]
    assert client.post(
        f"/api/communities/{cid}/report",
        json={"reason": "harassment", "target_user_id": ids["own"]},
        headers=h["mem"],
    ).status_code == 200
    assert client.post(
        f"/api/communities/{cid}/report",
        json={"reason": "spam", "target_user_id": ids["mem"]},
        headers=h["mem"],
    ).status_code == 400
    assert client.post(
        f"/api/communities/{cid}/report", json={"reason": "rude"}, headers=h["mem"]
    ).status_code == 400


def test_announcement_pin_edit_delete_react_media():
    cid, ids, h = _setup(_s())
    client.post(f"/api/communities/{cid}/join", headers=h["mem"])
    r = client.post(
        f"/api/communities/{cid}/announce",
        json={"content": "Exam Friday", "media_url": "https://example.com/a.png"},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    ann_id = r.json()["data"]["announcement_id"]
    assert r.json()["data"]["notified_members"] == 1  # joined member, no groups
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    assert len(thread) == 1 and thread[0]["kind"] == "announcement"
    assert thread[0]["media_type"] == "image"
    # React toggle.
    r = client.post(
        f"/api/communities/{cid}/announcements/{ann_id}/reactions",
        json={"emoji": "❤️"}, headers=h["mem"],
    )
    assert r.json()["data"] == {"emoji": "❤️", "count": 1, "mine": True}
    assert client.post(
        f"/api/communities/{cid}/announcements/{ann_id}/reactions",
        json={"emoji": "💩"}, headers=h["mem"],
    ).status_code == 400
    # Pin owner only; edit sender only.
    assert client.post(f"/api/communities/{cid}/announcements/{ann_id}/pin", json={"pinned": True}, headers=h["mem"]).status_code == 403
    assert client.post(f"/api/communities/{cid}/announcements/{ann_id}/pin", json={"pinned": True}, headers=h["own"]).status_code == 200
    assert client.patch(
        f"/api/communities/{cid}/announcements/{ann_id}",
        json={"content": "Hacked"}, headers=h["mem"],
    ).status_code == 403
    assert client.patch(
        f"/api/communities/{cid}/announcements/{ann_id}",
        json={"content": "Exam Saturday"}, headers=h["own"],
    ).status_code == 200
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    assert thread[0]["text"] == "Exam Saturday"
    assert thread[0]["is_pinned"] is True and thread[0]["is_edited"] is True
    assert thread[0]["reactions"][0]["count"] == 1
    # Delete removes from thread.
    assert client.delete(f"/api/communities/{cid}/announcements/{ann_id}", headers=h["own"]).status_code == 200
    assert client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"] == []


def test_announcement_document_media_name_size():
    """Phase 22.1 file cards: filename/size stored and returned honestly."""
    cid, ids, h = _setup(_s())
    client.post(f"/api/communities/{cid}/join", headers=h["mem"])
    r = client.post(
        f"/api/communities/{cid}/announce",
        json={
            "content": "Marks sheet",
            "media_url": "https://example.com/marks.xlsx",
            "media_type": "file",
            "media_name": "marks.xlsx",
            "media_size": 20480,
        },
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    assert thread[0]["media_type"] == "file"
    assert thread[0]["media_name"] == "marks.xlsx"
    assert thread[0]["media_size"] == 20480
    # Invalid size rejected; name without media is not stored.
    assert client.post(
        f"/api/communities/{cid}/announce",
        json={"content": "Bad", "media_url": "https://example.com/a.pdf",
              "media_type": "file", "media_size": -1},
        headers=h["own"],
    ).status_code == 400
    r = client.post(
        f"/api/communities/{cid}/announce",
        json={"content": "Plain", "media_name": "ghost.pdf", "media_size": 10},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    plain = [t for t in thread if t["text"] == "Plain"][0]
    assert plain["media_name"] is None and plain["media_size"] is None


def test_announcement_not_forwarded_to_linked_groups():
    """Phase 22.2: announcements stay in the community area only.

    With a linked group, a new announcement creates zero group
    messages (so no group unread/badge bump), while everyone with
    community access — joined member and linked-group-only member —
    still gets the community.announcement event; a community-muted
    member and the sender do not. Edit/pin/react/delete never touch
    group messages, and an old 📢 group message stays untouched and
    still shows as a legacy announcement.
    """
    from app.api import messages as messages_api
    from app.models.message import Message

    cid, ids, h = _setup(_s())
    client.post(f"/api/communities/{cid}/join", headers=h["mem"])
    client.post(f"/api/communities/{cid}/join", headers=h["out"])
    # out mutes the community: no announcement notification.
    client.post(f"/api/communities/{cid}/mute", json={"muted": True}, headers=h["out"])
    # Linked group: owner + two (two never joins explicitly, so
    # their only access is through the group).
    db = SessionLocal()
    try:
        two_name = db.query(User).filter_by(id=ids["two"]).first().username
    finally:
        db.close()
    r = client.post(
        "/api/conversations",
        json={"is_group": True, "title": "Crew", "member_usernames": [two_name]},
        headers=h["own"],
    )
    assert r.status_code == 200, r.text
    gid = r.json()["data"]["id"]
    r = client.post(
        f"/api/communities/{cid}/groups", json={"conversation_id": gid}, headers=h["own"]
    )
    assert r.status_code == 200, r.text
    # An old 📢 group message from before Phase 22.2.
    db = SessionLocal()
    try:
        db.add(Message(conversation_id=gid, sender_id=ids["own"],
                       content="📢 Old news", message_type="text",
                       created_at=datetime.now(timezone.utc) - timedelta(days=3)))
        db.commit()
        before = [(m.id, m.content, m.is_deleted) for m in
                  db.query(Message).filter_by(conversation_id=gid).all()]
    finally:
        db.close()
    assert len(before) == 1

    broadcasts = []
    original = messages_api._broadcast_soon
    messages_api._broadcast_soon = (
        lambda conv_id, event, member_ids: broadcasts.append((conv_id, event, list(member_ids)))
    )
    try:
        r = client.post(
            f"/api/communities/{cid}/announce",
            json={"content": "Only here"}, headers=h["own"],
        )
    finally:
        messages_api._broadcast_soon = original
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["reached"] == []  # no group received it
    # mem (joined) + two (linked group only); not sender, not muted out.
    assert data["notified_members"] == 2
    assert len(broadcasts) == 1
    _, event, targets = broadcasts[0]
    assert event["type"] == "community.announcement"
    assert sorted(targets) == sorted([ids["mem"], ids["two"]])

    def group_messages():
        db = SessionLocal()
        try:
            return [(m.id, m.content, m.is_deleted) for m in
                    db.query(Message).filter_by(conversation_id=gid).all()]
        finally:
            db.close()

    # Zero new group messages; the old 📢 one is untouched.
    assert group_messages() == before
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["two"]).json()["data"]
    assert [(t["kind"], t["text"]) for t in thread] == [
        ("legacy", "Old news"), ("announcement", "Only here"),
    ]
    assert thread[1]["groups"] == []

    ann_id = data["announcement_id"]
    # Pin/react/edit/delete: announcements area only, groups untouched.
    assert client.post(f"/api/communities/{cid}/announcements/{ann_id}/pin",
                       json={"pinned": True}, headers=h["own"]).status_code == 200
    assert client.post(f"/api/communities/{cid}/announcements/{ann_id}/reactions",
                       json={"emoji": "👍"}, headers=h["two"]).status_code == 200
    assert client.patch(f"/api/communities/{cid}/announcements/{ann_id}",
                        json={"content": "Only here, updated"}, headers=h["own"]).status_code == 200
    assert group_messages() == before
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    assert [t["text"] for t in thread] == ["Old news", "Only here, updated"]
    assert client.delete(f"/api/communities/{cid}/announcements/{ann_id}",
                         headers=h["own"]).status_code == 200
    assert group_messages() == before
    thread = client.get(f"/api/communities/{cid}/announcements", headers=h["mem"]).json()["data"]
    assert [(t["kind"], t["text"]) for t in thread] == [("legacy", "Old news")]
