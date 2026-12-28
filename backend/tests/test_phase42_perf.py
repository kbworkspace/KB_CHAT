"""Phase 42 backend performance: bounded query counts + headers.

Before/after (measured on identical seeded data, statement counter):
  conversation_to_dict 25-member group   33 -> 8 queries
  list_messages limit=50                 56 -> 8
  list_communities x10                   93 -> 12
  discover_communities                   91 -> 10
  list_channels x10                      81 -> 7
  list channel posts x20                 44 -> 6
  status feed x20                         8 -> 7 (and 400 viewer rows
                                          no longer loaded for others)
"""

import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase42_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import event  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables, engine  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.community import Community, CommunityGroup, CommunityMember  # noqa: E402
from app.models.channel import (  # noqa: E402
    Channel,
    ChannelFollow,
    ChannelPoll,
    ChannelPollOption,
    ChannelPollVote,
    ChannelPost,
)
from app.models.status import Status, StatusViewer  # noqa: E402

create_tables()
client = TestClient(app)


class Counter:
    def __init__(self):
        self.n = 0

    def __enter__(self):
        def _b(conn, cursor, statement, params, ctx, xm):
            self.n += 1

        self._b = _b
        event.listen(engine, "before_cursor_execute", self._b)
        return self

    def __exit__(self, *a):
        event.remove(engine, "before_cursor_execute", self._b)


def _seed():
    """Idempotent-ish seed keyed by a unique suffix per run."""
    import time

    tag = str(int(time.time() * 1000))[-8:]
    db = SessionLocal()
    try:
        users = [
            User(
                username=f"p42{tag}u{i}",
                email=f"p42{tag}u{i}@ex.com",
                display_name=f"U{i}",
                hashed_password="x",
                is_active=True,
            )
            for i in range(15)
        ]
        db.add_all(users)
        db.commit()
        me = users[0]
        conv = Conversation(title="G", is_group=True, created_by=me.id)
        db.add(conv)
        db.commit()
        db.add_all(
            [
                ConversationMember(
                    conversation_id=conv.id, user_id=u.id, role="member"
                )
                for u in users
            ]
        )
        for i in range(30):
            db.add(
                Message(
                    conversation_id=conv.id,
                    sender_id=users[i % 5].id,
                    content=f"m{i}",
                    message_type="text",
                )
            )
        db.commit()
        for i in range(8):
            c = Community(name=f"C{tag}-{i}", owner_id=me.id, is_public=True)
            db.add(c)
            db.commit()
            db.add(CommunityGroup(community_id=c.id, conversation_id=conv.id))
            db.add_all(
                [
                    CommunityMember(
                        community_id=c.id, user_id=u.id, role="member", status="active"
                    )
                    for u in users[1:4]
                ]
            )
            db.commit()
        chans = []
        for i in range(8):
            ch = Channel(name=f"Ch{tag}-{i}", owner_id=users[1].id)
            db.add(ch)
            db.commit()
            chans.append(ch)
            db.add(ChannelFollow(channel_id=ch.id, user_id=me.id, last_read_post_id=0))
            for j in range(4):
                db.add(
                    ChannelPost(channel_id=ch.id, sender_id=users[1].id, content=f"p{j}")
                )
            db.commit()
        poll = ChannelPoll(channel_id=chans[0].id, creator_id=users[1].id, question="q?")
        db.add(poll)
        db.commit()
        for j in range(3):
            o = ChannelPollOption(poll_id=poll.id, text=f"o{j}", position=j)
            db.add(o)
            db.commit()
            db.add(ChannelPollVote(poll_option_id=o.id, user_id=users[2].id))
        now = datetime.now(timezone.utc)
        own = Status(
            user_id=me.id, content="mine", media_type="text", privacy="contacts",
            expires_at=now + timedelta(hours=1),
        )
        other = Status(
            user_id=users[1].id, content="theirs", media_type="text",
            privacy="contacts", expires_at=now + timedelta(hours=1),
        )
        expired = Status(
            user_id=users[1].id, content="gone", media_type="text",
            privacy="contacts", expires_at=now - timedelta(hours=1),
        )
        db.add_all([own, other, expired])
        db.commit()
        db.add_all(
            [StatusViewer(status_id=own.id, viewer_id=u.id) for u in users[1:6]]
            + [StatusViewer(status_id=other.id, viewer_id=me.id)]
        )
        db.commit()
        return me.id, conv.id, chans[0].id
    finally:
        db.close()


ME_ID, CONV_ID, CH_ID = _seed()


def _measure(fn):
    db = SessionLocal()
    try:
        me = db.query(User).filter_by(id=ME_ID).one()
        db.expunge_all()
        with Counter() as c:
            out = fn(db, me)
        return out, c.n
    finally:
        db.close()


def test_conversation_dict_query_count_bounded():
    from app.api.conversations import conversation_to_dict

    out, n = _measure(
        lambda db, me: conversation_to_dict(
            db, db.query(Conversation).filter_by(id=CONV_ID).one(), me.id
        )
    )
    assert len(out["members"]) == 15
    # last_message orders by created_at; seeded rows share a timestamp,
    # so any of them may win the tie — just prove it is populated.
    assert out["last_message"]["content"].startswith("m")
    assert n <= 10, n  # was 1 + members + ... (33 at 25 members)


def test_list_messages_query_count_bounded():
    from app.api.messages import list_messages

    out, n = _measure(
        lambda db, me: list_messages(
            conv_id=CONV_ID, limit=20, before=None, search=None,
            db=db, current_user=me,
        )
    )
    assert len(out["data"]["messages"]) == 20
    assert out["data"]["has_more"] is True
    assert n <= 12, n  # was ~1 per message after commit-expiry


def test_communities_list_and_discover_bounded():
    from app.api.communities import discover_communities, list_communities

    out, n = _measure(
        lambda db, me: list_communities(limit=200, db=db, current_user=me)
    )
    mine = [d for d in out["data"] if d["role"] == "owner"]
    assert len(mine) >= 8
    assert mine[0]["member_count"] >= 15  # owner + members + linked group
    assert mine[0]["groups"] and mine[0]["groups"][0]["member_count"] == 15
    assert n <= 16, n  # was ~9 per community

    out, n = _measure(
        lambda db, me: discover_communities(
            q="", category="", tag="", sort="newest", limit=5,
            db=db, current_user=me,
        )
    )
    assert len(out["data"]) == 5
    assert n <= 16, n


def test_channels_and_posts_bounded():
    from app.api.channels import list_channels, list_posts

    out, n = _measure(
        lambda db, me: list_channels(limit=200, db=db, current_user=me)
    )
    followed = [d for d in out["data"] if d["followed"]]
    assert len(followed) >= 8
    assert followed[0]["unread_count"] == 4  # baseline 0, 4 posts
    assert followed[0]["follower_count"] >= 1
    assert n <= 10, n  # was ~8 per channel

    out, n = _measure(
        lambda db, me: list_posts(channel_id=CH_ID, q=None, db=db, current_user=me)
    )
    assert len(out["data"]) == 4
    assert out["data"][0]["sender_display_name"] == "U1"
    assert n <= 8, n


def test_channel_poll_dict_values():
    from app.api.channels import list_channel_polls

    out, n = _measure(
        lambda db, me: list_channel_polls(channel_id=CH_ID, db=db, current_user=me)
    )
    poll = out["data"][0]
    assert poll["total_votes"] == 3
    assert [o["vote_count"] for o in poll["options"]] == [1, 1, 1]
    assert poll["creator_name"] == "U1"
    assert n <= 8, n


def test_status_feed_privacy_counts_and_expiry():
    from app.api.status import get_feed

    out, n = _measure(lambda db, me: get_feed(limit=100, db=db, current_user=me))
    data = out["data"]
    contents = [
        d["content"]
        for key in ("my_status", "recent", "viewed", "muted")
        for d in data[key]
    ]
    assert "gone" not in contents  # SQL expiry filter
    mine = [d for d in data["my_status"] if d["content"] == "mine"]
    assert mine and mine[0]["view_count"] == 5  # owner sees real count
    theirs = [d for d in data["viewed"] if d["content"] == "theirs"]
    assert theirs and theirs[0]["viewed"] is True
    assert theirs[0]["view_count"] == 0  # non-owner never learns count
    assert n <= 10, n


def test_response_time_and_cache_headers():
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.headers.get("x-response-time", "").endswith("ms")
    assert r.headers.get("cache-control") == "private, no-store"

    r = client.get("/api/config")
    assert r.status_code == 200
    assert "public" in r.headers.get("cache-control", "")
    assert "max-age=300" in r.headers.get("cache-control", "")


def test_gzip_threshold_and_slow_log_threshold():
    from app import main as main_mod
    from fastapi.middleware.gzip import GZipMiddleware

    gzip = [m for m in app.user_middleware if m.cls is GZipMiddleware]
    assert gzip and gzip[0].kwargs.get("minimum_size") == 512
    assert main_mod._SLOW_MS == 500


def test_pool_defaults_sane_for_render_free():
    from app.database.config import Settings

    fields = Settings.model_fields
    assert fields["DB_POOL_SIZE"].default == 5
    assert fields["DB_MAX_OVERFLOW"].default == 10
    assert fields["DB_POOL_RECYCLE"].default == 1800


def test_auth_user_and_session_one_query():
    from app.services import auth_sessions as sessions

    db = SessionLocal()
    try:
        row, _token = sessions.create_session(db, ME_ID)
        sid = row.id
        db.expunge_all()
        with Counter() as c:
            user, reason = sessions.get_user_for_access(db, ME_ID, sid)
        assert user.id == ME_ID and reason is None
        assert c.n == 1, c.n  # was user query + session query

        user, reason = sessions.get_user_for_access(db, ME_ID, "no-such-sid")
        assert user.id == ME_ID and reason == "revoked"
        user, reason = sessions.get_user_for_access(db, ME_ID, None)
        assert user.id == ME_ID and reason is None
    finally:
        db.close()


def test_ws_broadcast_serializes_once():
    import asyncio
    from unittest.mock import patch

    from app.websocket import manager as manager_mod

    sent = []

    class FakeWS:
        async def send_text(self, text):
            sent.append(text)

    mgr = manager_mod.ConnectionManager()
    for uid in range(5):
        mgr.user_connections[uid].add(FakeWS())
    real_dumps = manager_mod.json.dumps
    with patch.object(manager_mod.json, "dumps", wraps=real_dumps) as dumps:
        asyncio.run(
            mgr.broadcast_to_conversation(
                1, {"type": "x", "payload": {"a": 1}}, member_ids=list(range(5))
            )
        )
    assert dumps.call_count == 1
    assert len(sent) == 5 and len(set(sent)) == 1
