"""Phase 32 part A: leaderboard (real counts, ties, period/scope/category,
opt-out, privacy masking, blocks) + Secret Santa routes removed.
Self-contained temp DB (phase28 pattern)."""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase32_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message, MessageReaction  # noqa: E402
from app.models.settings import UserSettings  # noqa: E402
from app.models.user import BlockedUser, User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)
NOW = lambda: datetime.now(timezone.utc)  # noqa: E731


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
                expires_at=NOW() + timedelta(minutes=10),
            )
        )
        db.commit()
    finally:
        db.close()
    r2 = client.post("/api/auth/verify-login", json={"email": email, "code": "123456"})
    return {"Authorization": f"Bearer {r2.json()['data']['access_token']}"}


def _set_user(user_id, **kw):
    db = SessionLocal()
    try:
        u = db.query(User).filter_by(id=user_id).first()
        for k, v in kw.items():
            setattr(u, k, v)
        db.commit()
    finally:
        db.close()


def _set_settings(user_id, **kw):
    db = SessionLocal()
    try:
        s = db.query(UserSettings).filter_by(user_id=user_id).first()
        if s is None:
            s = UserSettings(user_id=user_id)
            db.add(s)
        for k, v in kw.items():
            setattr(s, k, v)
        db.commit()
    finally:
        db.close()


def _conv(member_ids, is_group=False, title=None):
    db = SessionLocal()
    try:
        c = Conversation(is_group=is_group, title=title)
        db.add(c)
        db.flush()
        for uid in member_ids:
            db.add(ConversationMember(conversation_id=c.id, user_id=uid))
        db.commit()
        return c.id
    finally:
        db.close()


def _msg(conv_id, sender_id, *, when=None, deleted=False, mtype="text"):
    db = SessionLocal()
    try:
        m = Message(
            conversation_id=conv_id,
            sender_id=sender_id,
            content="hi",
            message_type=mtype,
            is_deleted=deleted,
        )
        if when is not None:
            m.created_at = when
        db.add(m)
        db.commit()
        return m.id
    finally:
        db.close()


def _react(message_id, user_id, emoji="❤️"):
    db = SessionLocal()
    try:
        db.add(MessageReaction(message_id=message_id, user_id=user_id, emoji=emoji))
        db.commit()
    finally:
        db.close()


def _board(headers, **params):
    r = client.get("/api/users/leaderboard", headers=headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _names(data):
    return [u["username"] for u in data["users"]]


def test_messages_real_counts_ties_and_exclusions():
    a = _signup("p32alice")
    b = _signup("p32bob")
    c = _signup("p32cara")
    conv = _conv([a, b, c], is_group=True, title="p32")
    for _ in range(3):
        _msg(conv, a)
    for _ in range(3):
        _msg(conv, b)
    _msg(conv, c)
    _msg(conv, c, deleted=True)  # deleted never counts
    _msg(conv, c, mtype="system")  # system never counts
    _msg(conv, c, when=NOW() - timedelta(days=40))  # outside week+month

    weekly = _board(_headers("p32alice"), period="weekly", scope="global")
    mine = [u for u in weekly["users"] if u["username"] in ("p32alice", "p32bob", "p32cara")]
    assert [u["message_count"] for u in mine] == [3, 3, 1]
    assert mine[0]["rank"] == mine[1]["rank"]  # tie shares rank
    assert mine[2]["rank"] >= mine[0]["rank"] + 2  # competition ranking (shared DB may hold other ranked users between)
    assert weekly["me"]["rank"] == mine[0]["rank"]
    assert weekly["me"]["message_count"] == 3
    assert weekly["me"]["hidden"] is False

    all_time = _board(_headers("p32cara"), period="all", scope="global")
    cara = [u for u in all_time["users"] if u["username"] == "p32cara"][0]
    assert cara["message_count"] == 2  # old message counts all-time only


def test_reactions_category_excludes_self_reactions():
    a = _signup("p32reacta")
    b = _signup("p32reactb")
    conv = _conv([a, b])
    m1 = _msg(conv, a)
    _react(m1, b)
    _react(m1, a, emoji="🔥")  # self-reaction must not count
    data = _board(_headers("p32reactb"), period="weekly", category="reactions")
    alice = [u for u in data["users"] if u["username"] == "p32reacta"]
    assert alice and alice[0]["reaction_count"] == 1 and alice[0]["count"] == 1
    assert "p32reactb" not in _names(data)  # zero reactions -> unranked
    assert data["me"]["rank"] is None and data["me"]["count"] == 0


def test_friends_scope_and_invalid_params():
    a = _signup("p32frienda")
    b = _signup("p32friendb")
    _signup("p32stranger")
    conv = _conv([a, b])
    _msg(conv, a)
    _msg(conv, b)
    db = SessionLocal()
    try:
        stranger = db.query(User).filter_by(username="p32stranger").first()
        sid = stranger.id
    finally:
        db.close()
    sconv = _conv([sid])
    for _ in range(5):
        _msg(sconv, sid)

    friends = _board(_headers("p32frienda"), period="weekly", scope="friends")
    assert "p32stranger" not in _names(friends)
    assert "p32friendb" in _names(friends)
    glob = _board(_headers("p32frienda"), period="weekly", scope="global")
    assert "p32stranger" in _names(glob)

    h = _headers("p32frienda")
    for params in ({"period": "daily"}, {"scope": "city"}, {"category": "likes"}):
        r = client.get("/api/users/leaderboard", headers=h, params=params)
        assert r.status_code == 400, (params, r.text)


def test_opt_out_hides_everywhere_and_unhide_restores():
    a = _signup("p32hidea")
    b = _signup("p32hideb")
    conv = _conv([a, b])
    for _ in range(4):
        _msg(conv, a)
    _msg(conv, b)

    ha = _headers("p32hidea")
    r = client.patch(
        "/api/users/leaderboard/visibility", headers=ha, json={"hidden": True}
    )
    assert r.status_code == 200, r.text
    assert r.json()["data"]["hidden"] is True

    other = _board(_headers("p32hideb"), period="weekly")
    assert "p32hidea" not in _names(other)
    own = _board(ha, period="weekly")
    assert "p32hidea" not in _names(own)  # hidden even from self list
    assert own["me"]["hidden"] is True
    assert own["me"]["rank"] is None
    assert own["me"]["message_count"] == 4  # own counts still honest

    r = client.patch(
        "/api/users/leaderboard/visibility", headers=ha, json={"hidden": False}
    )
    assert r.status_code == 200, r.text
    other = _board(_headers("p32hideb"), period="weekly")
    assert "p32hidea" in _names(other)


def test_privacy_masking_avatar_presence_and_blocks():
    a = _signup("p32priva")
    b = _signup("p32privb")
    conv = _conv([a, b])
    for _ in range(2):
        _msg(conv, a)
    _msg(conv, b)
    _set_user(a, avatar_url="https://img.example/a.png", is_online=True, last_seen=NOW())
    _set_settings(
        a,
        profile_photo_visibility="nobody",
        online_status_visible="nobody",
        last_seen_visible="nobody",
    )
    data = _board(_headers("p32privb"), period="weekly")
    alice = [u for u in data["users"] if u["username"] == "p32priva"][0]
    assert alice["avatar_url"] is None
    assert alice["is_online"] is False
    assert alice["last_seen"] is None

    # Block either direction removes them from the viewer's board.
    db = SessionLocal()
    try:
        db.add(BlockedUser(blocker_id=b, blocked_id=a))
        db.commit()
    finally:
        db.close()
    data = _board(_headers("p32privb"), period="weekly")
    assert "p32priva" not in _names(data)
    data = _board(_headers("p32priva"), period="weekly")
    assert "p32privb" not in _names(data)


def test_secret_santa_routes_gone():
    _signup("p32gone")
    h = _headers("p32gone")
    for method, path in (
        ("get", "/api/groups/1/secret-santa"),
        ("post", "/api/groups/1/secret-santa/draw"),
        ("post", "/api/groups/1/secret-santa/reveal"),
    ):
        r = getattr(client, method)(path, headers=h)
        assert r.status_code in (404, 405), (path, r.status_code)
