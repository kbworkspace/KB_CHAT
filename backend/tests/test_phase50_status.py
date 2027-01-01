"""Phase 50 Status audience/mention detail: owner-only audience names,
viewer names for owner everywhere, mentioned_me, mention cap/dedupe.
Self-contained temp DB."""

import hashlib
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase50_status_db_")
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
    names = {k: f"p50{k}{suffix}" for k in ("own", "pal", "oth", "out")}
    ids = {k: _signup(v) for k, v in names.items()}
    h = {k: _headers(v) for k, v in names.items()}
    for k in ("pal", "oth"):
        r = client.post(
            "/api/conversations", json={"participant_id": ids[k]}, headers=h["own"]
        )
        assert r.status_code == 200, r.text
    return names, ids, h, None


def _post(headers, **fields):
    data = {"content": "hello status", "media_type": "text", "privacy": "contacts"}
    data.update(fields)
    r = client.post("/api/status", data=data, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _feed_ids(headers):
    d = client.get("/api/status/feed", headers=headers).json()["data"]
    return [s["id"] for s in d["my_status"] + d["recent"] + d["viewed"] + d["muted"]]



def _find(headers, sid):
    d = client.get("/api/status/feed", headers=headers).json()["data"]
    for s in d["my_status"] + d["recent"] + d["viewed"] + d["muted"]:
        if s["id"] == sid:
            return s
    return None


def test_selected_audience_detail_owner_only_and_viewers_in_feed():
    names, ids, h, _ = _setup(_s())
    st = _post(h["own"], content="selected hi", privacy="selected",
               allowed_ids=f'[{ids["pal"]}, {ids["oth"]}]',
               mentioned_ids=f'[{ids["pal"]}]')
    # Create response (owner) carries names/avatars + count.
    assert st["audience_count"] == 2
    assert [a["user_id"] for a in st["audience"]] == [ids["pal"], ids["oth"]]
    assert {a["display_name"] for a in st["audience"]} == {names["pal"], names["oth"]}
    assert all("avatar_url" in a and "username" in a for a in st["audience"])
    assert st["mentioned_me"] is False
    assert st["viewers"] == []

    # Selected viewer: badge facts only — no other names, no count,
    # no allowed ids, no viewer list; but mentioned_me is reliable.
    seen = _find(h["pal"], st["id"])
    assert seen is not None and seen["privacy"] == "selected"
    assert seen["audience"] == [] and seen["audience_count"] is None
    assert seen["allowed_user_ids"] == [] and seen["viewers"] is None
    assert seen["mentioned_me"] is True
    assert _find(h["out"], st["id"]) is None

    # After pal views, owner's FEED copy (not only /my) has viewer names.
    assert client.post(f"/api/status/{st['id']}/view", headers=h["pal"]).status_code == 200
    mine = _find(h["own"], st["id"])
    assert mine["view_count"] == 1
    assert [v["viewer_id"] for v in mine["viewers"]] == [ids["pal"]]
    assert mine["viewers"][0]["display_name"] == names["pal"]
    assert [a["user_id"] for a in mine["audience"]] == [ids["pal"], ids["oth"]]
    # /my agrees.
    my = client.get("/api/status/my", headers=h["own"]).json()["data"]
    row = next(s for s in my if s["id"] == st["id"])
    assert row["audience_count"] == 2 and len(row["viewers"]) == 1


def test_close_friends_snapshot_names_owner_only():
    names, ids, h, _ = _setup(_s())
    r = client.put("/api/status/close-friends",
                   json={"friend_ids": [ids["pal"]]}, headers=h["own"])
    assert r.status_code == 200, r.text
    st = _post(h["own"], content="cf hi", privacy="close_friends")
    assert st["audience_count"] == 1
    assert st["audience"][0]["display_name"] == names["pal"]
    seen = _find(h["pal"], st["id"])
    assert seen["privacy"] == "close_friends"
    assert seen["audience"] == [] and seen["audience_count"] is None
    assert _find(h["oth"], st["id"]) is None
    # Editing the list later does not rewrite the snapshot names.
    client.put("/api/status/close-friends",
               json={"friend_ids": [ids["oth"]]}, headers=h["own"])
    mine = _find(h["own"], st["id"])
    assert [a["user_id"] for a in mine["audience"]] == [ids["pal"]]


def test_contacts_and_nobody_audience_detail_and_mention_cleaning():
    names, ids, h, _ = _setup(_s())
    many = [ids["pal"], ids["pal"], ids["own"]] + [900000 + i for i in range(15)]
    st = _post(h["own"], content="contacts hi", privacy="contacts",
               mentioned_ids=str(many))
    assert st["audience"] == [] and st["audience_count"] == 0
    # Deduped, self dropped, capped at 10.
    mention_ids = [m["user_id"] for m in st["mentions"]]
    assert len(mention_ids) == 10 and mention_ids[0] == ids["pal"]
    assert ids["own"] not in mention_ids
    seen = _find(h["pal"], st["id"])
    assert seen["mentioned_me"] is True and seen["audience_count"] is None
    nobody = _post(h["own"], content="only me", privacy="nobody",
                   mentioned_ids=f'[{ids["pal"]}]')
    assert nobody["audience"] == [] and _find(h["pal"], nobody["id"]) is None
