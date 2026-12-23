"""Phase 27.1 Polls tests: AI/uploaded option + cover images, anonymous
voting, deadline validation, image-URL allowlist. Self-contained temp DB
(phase27 pattern)."""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase271_db_")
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
    a = _signup(f"p271{tag}_a")
    b = _signup(f"p271{tag}_b")
    cid = _conv([a, b])
    return a, b, cid, _headers(f"p271{tag}_a"), _headers(f"p271{tag}_b")


def test_create_with_ai_option_images_and_cover():
    a, b, cid, ha, hb = _setup("img")
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={
            "question": "Dinner?",
            "cover_image_url": AI_IMG,
            "options": [
                {"text": "Pizza", "image_url": AI_IMG},
                {"text": "Sushi", "image_url": CDN_IMG},
                {"text": "", "image_url": "/uploads/photo1.jpg"},
            ],
        },
    )
    assert r.status_code == 200, r.text
    poll = r.json()["data"]
    assert poll["cover_image_url"] == AI_IMG
    assert poll["is_anonymous"] is False
    assert [o["image_url"] for o in poll["options"]] == [
        AI_IMG,
        CDN_IMG,
        "/uploads/photo1.jpg",
    ]
    # Other member sees the same images in the list.
    r2 = client.get(f"/api/conversations/{cid}/polls", headers=hb)
    listed = [p for p in r2.json()["data"] if p["id"] == poll["id"]][0]
    assert listed["options"][0]["image_url"] == AI_IMG
    assert listed["cover_image_url"] == AI_IMG


def test_legacy_string_options_still_work():
    a, b, cid, ha, hb = _setup("legacy")
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Tea or coffee?", "options": ["Tea", "Coffee"]},
    )
    assert r.status_code == 200, r.text
    assert [o["text"] for o in r.json()["data"]["options"]] == ["Tea", "Coffee"]
    assert r.json()["data"]["options"][0]["image_url"] is None


def test_image_url_allowlist_rejects_arbitrary_and_data_uris():
    a, b, cid, ha, hb = _setup("allow")
    for bad in (
        "https://evil.example.com/tracker.png",
        "http://image.pollinations.ai/prompt/x",
        "data:image/png;base64,iVBORw0KGgo=",
        "https://user:pass@res.cloudinary.com/x.jpg",
        "/uploads/../secret.jpg",
        "https://169.254.169.254/latest/meta-data/",
    ):
        r = client.post(
            f"/api/conversations/{cid}/polls",
            headers=ha,
            json={
                "question": "Q?",
                "options": [{"text": "A", "image_url": bad}, {"text": "B"}],
            },
        )
        assert r.status_code == 400, (bad, r.text)
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={
            "question": "Q?",
            "cover_image_url": "https://evil.example.com/c.png",
            "options": ["A", "B"],
        },
    )
    assert r.status_code == 400, r.text


def test_anonymous_poll_hides_voters_but_not_counts_or_own_vote():
    a, b, cid, ha, hb = _setup("anon")
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Secret?", "options": ["Yes", "No"], "is_anonymous": True},
    )
    assert r.status_code == 200, r.text
    poll = r.json()["data"]
    assert poll["is_anonymous"] is True
    opt_id = poll["options"][0]["id"]

    rv = client.post(
        f"/api/polls/{poll['id']}/vote", headers=hb, json={"option_ids": [opt_id]}
    )
    assert rv.status_code == 200, rv.text
    voted = rv.json()["data"]
    # Voter sees own vote; count is real.
    assert voted["options"][0]["vote_count"] == 1
    assert voted["options"][0]["voter_ids"] == [b]

    # Creator (and anyone else) sees the count, never who.
    r2 = client.get(f"/api/conversations/{cid}/polls", headers=ha)
    listed = [p for p in r2.json()["data"] if p["id"] == poll["id"]][0]
    assert listed["options"][0]["vote_count"] == 1
    assert listed["options"][0]["voter_ids"] == []

    # Non-anonymous polls still expose voter ids as before.
    r3 = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Open?", "options": ["Yes", "No"]},
    )
    open_poll = r3.json()["data"]
    client.post(
        f"/api/polls/{open_poll['id']}/vote",
        headers=hb,
        json={"option_ids": [open_poll["options"][0]["id"]]},
    )
    r4 = client.get(f"/api/conversations/{cid}/polls", headers=ha)
    listed_open = [p for p in r4.json()["data"] if p["id"] == open_poll["id"]][0]
    assert listed_open["options"][0]["voter_ids"] == [b]


def test_deadline_must_be_future_and_valid():
    a, b, cid, ha, hb = _setup("deadline")
    past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Q?", "options": ["A", "B"], "closes_at": past},
    )
    assert r.status_code == 400, r.text
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Q?", "options": ["A", "B"], "closes_at": "not-a-date"},
    )
    assert r.status_code == 400, r.text
    future = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ha,
        json={"question": "Q?", "options": ["A", "B"], "closes_at": future},
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"]["closes_at"] is not None


def test_create_validation_lengths_and_empty_options():
    a, b, cid, ha, hb = _setup("valid")
    cases = [
        {"question": "x" * 501, "options": ["A", "B"]},
        {"question": "Q?", "options": [{"text": "y" * 501}, {"text": "B"}]},
        {"question": "Q?", "options": [{"text": "  "}, {"text": "B"}]},
        {"question": "Q?", "options": "nope"},
        {"question": "Q?", "options": [123, "B"]},
    ]
    for payload in cases:
        r = client.post(f"/api/conversations/{cid}/polls", headers=ha, json=payload)
        assert r.status_code == 400, (payload, r.text)


def test_non_member_cannot_create_poll_with_images():
    a, b, cid, ha, hb = _setup("member")
    _signup("p271member_out")
    ho = _headers("p271member_out")
    r = client.post(
        f"/api/conversations/{cid}/polls",
        headers=ho,
        json={
            "question": "Q?",
            "options": [{"text": "A", "image_url": AI_IMG}, {"text": "B"}],
        },
    )
    assert r.status_code == 403, r.text
