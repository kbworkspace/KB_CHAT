"""Phase 28 Contact Info / profile tests: enriched GET /api/users/{username}
(privacy gates, block-minimal profile, status audience count, common
groups/communities/channels, DM pointer), search avatar gate, and
GET /api/conversations/{id}/media-summary. Self-contained temp DB
(phase27 pattern)."""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase28_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.channel import Channel, ChannelAdmin, ChannelFollow  # noqa: E402
from app.models.community import Community, CommunityMember  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Attachment, Message  # noqa: E402
from app.models.settings import UserSettings  # noqa: E402
from app.models.status import Status  # noqa: E402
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


def _profile(headers, username):
    r = client.get(f"/api/users/{username}", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def test_privacy_nobody_photo_about_lastseen_and_status_message():
    target = _signup("p28privtarget")
    _signup("p28privviewer")
    _set_user(
        target,
        avatar_url="https://img.example/a.png",
        about="secret about",
        status_message="busy building",
        status_expires_at=NOW() + timedelta(hours=2),
        is_online=True,
        last_seen=NOW(),
    )
    _set_settings(
        target,
        profile_photo_visibility="nobody",
        about_visibility="nobody",
        last_seen_visible="nobody",
        online_status_visible="nobody",
    )
    d = _profile(_headers("p28privviewer"), "p28privtarget")
    assert d["avatar_url"] is None
    assert d["about"] is None
    assert d["status_message"] is None  # gated like about
    assert d["last_seen"] is None
    assert d["is_online"] is False
    assert d["is_self"] is False
    assert d["blocked_by_me"] is False and d["has_blocked_me"] is False
    assert d["conversation_id"] is None
    assert d["active_status_count"] == 0
    assert d["common_groups"] == []
    assert d["common_communities"] == []
    assert d["common_channels"] == []
    assert "email" not in d and "phone" not in d

    # Self always sees own fields.
    me = _profile(_headers("p28privtarget"), "p28privtarget")
    assert me["is_self"] is True
    assert me["avatar_url"] == "https://img.example/a.png"
    assert me["about"] == "secret about"
    assert me["status_message"] == "busy building"
    assert me["is_online"] is True and me["last_seen"] is not None
    assert "email" not in me and "phone" not in me

    # Expired status message disappears even for self.
    _set_user(target, status_expires_at=NOW() - timedelta(minutes=1))
    me = _profile(_headers("p28privtarget"), "p28privtarget")
    assert me["status_message"] is None


def test_block_minimal_profile_both_directions():
    a = _signup("p28blocka")
    b = _signup("p28blockb")
    _set_user(
        a, avatar_url="https://img.example/a.png", about="a about",
        status_message="a status",
    )
    _set_user(
        b, avatar_url="https://img.example/b.png", about="b about",
        status_message="b status", is_online=True, last_seen=NOW(),
    )
    _conv([a, b])  # DM exists
    _conv([a, b], is_group=True, title="shared group")
    db = SessionLocal()
    try:
        db.add(Status(user_id=b, content="hi", privacy="contacts",
                      expires_at=NOW() + timedelta(hours=5)))
        db.add(BlockedUser(blocker_id=a, blocked_id=b))
        db.commit()
    finally:
        db.close()

    # Blocker viewing the blocked user: minimal card.
    d = _profile(_headers("p28blocka"), "p28blockb")
    assert d["blocked_by_me"] is True and d["has_blocked_me"] is False
    assert d["avatar_url"] is None and d["about"] is None
    assert d["status_message"] is None
    assert d["is_online"] is False and d["last_seen"] is None
    assert d["active_status_count"] == 0
    assert d["conversation_id"] is None
    assert d["common_groups"] == [] and d["common_communities"] == []
    assert d["common_channels"] == []
    assert d["username"] == "p28blockb" and d["display_name"]
    assert "email" not in d and "phone" not in d

    # Blocked user viewing the blocker: also minimal, flags flipped.
    d = _profile(_headers("p28blockb"), "p28blocka")
    assert d["has_blocked_me"] is True and d["blocked_by_me"] is False
    assert d["avatar_url"] is None and d["about"] is None
    assert d["status_message"] is None
    assert d["is_online"] is False and d["last_seen"] is None
    assert d["active_status_count"] == 0
    assert d["conversation_id"] is None
    assert d["common_groups"] == []


def test_active_status_count_audience():
    owner = _signup("p28statusowner")
    contact = _signup("p28statuscontact")
    _signup("p28statusstranger")
    selected = _signup("p28statusselected")
    _conv([owner, contact])  # contact shares a conversation
    db = SessionLocal()
    try:
        future = NOW() + timedelta(hours=5)
        db.add_all([
            Status(user_id=owner, content="c", privacy="contacts",
                   expires_at=future),
            Status(user_id=owner, content="s", privacy="selected",
                   allowed_user_ids=[selected], expires_at=future),
            Status(user_id=owner, content="cf", privacy="close_friends",
                   allowed_user_ids=[contact], expires_at=future),
            Status(user_id=owner, content="n", privacy="nobody",
                   expires_at=future),
            Status(user_id=owner, content="expired", privacy="contacts",
                   expires_at=NOW() - timedelta(hours=1)),
            Status(user_id=owner, content="deleted", privacy="contacts",
                   is_deleted=True, expires_at=future),
            Status(user_id=owner, content="old", privacy="contacts",
                   created_at=NOW() - timedelta(hours=25),
                   expires_at=NOW() + timedelta(hours=5)),
        ])
        db.commit()
    finally:
        db.close()

    assert _profile(_headers("p28statusowner"),
                    "p28statusowner")["active_status_count"] == 4
    assert _profile(_headers("p28statuscontact"),
                    "p28statusowner")["active_status_count"] == 2
    assert _profile(_headers("p28statusselected"),
                    "p28statusowner")["active_status_count"] == 1
    assert _profile(_headers("p28statusstranger"),
                    "p28statusowner")["active_status_count"] == 0


def test_common_groups_communities_channels_and_dm():
    a = _signup("p28commona")
    b = _signup("p28commonb")
    c = _signup("p28commonc")
    dm = _conv([a, b])
    group = _conv([a, b, c], is_group=True, title="trio")
    _conv([a, c], is_group=True, title="a only with c")
    _conv([b, c], is_group=True, title="b only with c")
    db = SessionLocal()
    try:
        comm1 = Community(owner_id=a, name="comm one",
                          avatar_url="https://img.example/c1.png")
        comm2 = Community(owner_id=b, name="comm pending")
        ch1 = Channel(owner_id=a, name="chan one",
                      avatar_url="https://img.example/ch1.png")
        ch2 = Channel(owner_id=c, name="chan two")
        ch3 = Channel(owner_id=a, name="chan a only")
        db.add_all([comm1, comm2, ch1, ch2, ch3])
        db.flush()
        db.add_all([
            CommunityMember(community_id=comm1.id, user_id=b, status="active"),
            # pending grants no access -> not common
            CommunityMember(community_id=comm2.id, user_id=a, status="pending"),
            ChannelFollow(channel_id=ch1.id, user_id=b),
            ChannelAdmin(channel_id=ch2.id, user_id=a),
            ChannelFollow(channel_id=ch2.id, user_id=b),
        ])
        db.commit()
        ids = (comm1.id, ch1.id, ch2.id)
    finally:
        db.close()

    d = _profile(_headers("p28commona"), "p28commonb")
    assert d["conversation_id"] == dm
    assert d["common_groups"] == [
        {"id": group, "title": "trio", "avatar_url": None, "member_count": 3}
    ]
    assert d["common_communities"] == [
        {"id": ids[0], "name": "comm one",
         "avatar_url": "https://img.example/c1.png"}
    ]
    assert {x["id"] for x in d["common_channels"]} == {ids[1], ids[2]}
    assert "email" not in d and "phone" not in d


def test_search_avatar_gate():
    hidden = _signup("p28searchhidden")
    shown = _signup("p28searchshown")
    _signup("p28searchviewer")
    _set_user(hidden, avatar_url="https://img.example/hidden.png")
    _set_user(shown, avatar_url="https://img.example/shown.png")
    _set_settings(hidden, profile_photo_visibility="nobody")
    r = client.get("/api/users/search", params={"q": "p28search"},
                   headers=_headers("p28searchviewer"))
    assert r.status_code == 200, r.text
    by_name = {u["username"]: u for u in r.json()["data"]}
    assert by_name["p28searchhidden"]["avatar_url"] is None
    assert by_name["p28searchshown"]["avatar_url"] == \
        "https://img.example/shown.png"
    assert "p28searchviewer" not in by_name  # self excluded as before


def test_media_summary_counts_and_non_member_403():
    a = _signup("p28mediaa")
    b = _signup("p28mediab")
    _signup("p28mediaoutsider")
    conv = _conv([a, b])
    db = SessionLocal()
    try:
        def msg(content=None, mtype="text", mime=None, **kw):
            m = Message(conversation_id=conv, sender_id=a, content=content,
                        message_type=mtype, **kw)
            db.add(m)
            db.flush()
            if mime:
                db.add(Attachment(
                    message_id=m.id, uploader_id=a, filename="f",
                    original_filename="f", file_path="/tmp/f", file_size=1,
                    mime_type=mime,
                ))
            return m

        msg("plain text")
        msg("see https://example.com/x")
        msg("HTTP://example.com/y")
        msg("https://ciphertext.example", is_encrypted=True)
        msg(mtype="image", mime="image/png")
        msg("clip", mime="video/mp4")
        msg(mtype="file", mime="application/pdf")
        msg("archive", mime="application/zip")
        msg(mtype="file", mime="image/jpeg")  # media wins, not a doc
        msg(mtype="voice", mime="audio/ogg")  # voice, not a doc
        msg("pic https://example.com/p", mtype="image")  # media + link
        msg("gone https://example.com/g", mtype="image", is_deleted=True)
        db.commit()
    finally:
        db.close()

    r = client.get(f"/api/conversations/{conv}/media-summary",
                   headers=_headers("p28mediaa"))
    assert r.status_code == 200, r.text
    assert r.json()["data"] == {
        "media": 4,
        "links": 3,
        "docs": 2,
        "voice": 1,
        "total_messages": 11,
    }

    r = client.get(f"/api/conversations/{conv}/media-summary",
                   headers=_headers("p28mediaoutsider"))
    assert r.status_code == 403, r.text
    r = client.get("/api/conversations/999999/media-summary",
                   headers=_headers("p28mediaa"))
    assert r.status_code == 404, r.text
