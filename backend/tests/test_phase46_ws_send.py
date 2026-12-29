"""Phase 46: WebSocket message.send over the shared create service.

Covers: WS happy path (ack + message.new broadcast, origin socket excluded,
sender's other device included), idempotent replay (WS/WS and HTTP<->WS,
no double fan-out), gate rejections over WS (non-member, blocked,
slow-mode + replay bypass), HTTP path unchanged, send rate limiter,
send-cache invalidation on member removal / role change / block, warm vs
cold DB statement counts, idle-aware pool ping predicate.
"""

import json
import os
import sys
import tempfile
import time

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase46_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import event  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables, engine  # noqa: E402
from app.auth.security import create_access_token  # noqa: E402
from app.models.user import User, BlockedUser  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message  # noqa: E402

create_tables()
client = TestClient(app)

_tag = str(int(time.time() * 1000))[-8:]
_seq = [0]


def _cid():
    _seq[0] += 1
    return f"p46-{_tag}-{_seq[0]}"


def _seed():
    _seq[0] += 1
    n = _seq[0]
    db = SessionLocal()
    try:
        users = [
            User(
                username=f"p46{_tag}s{n}u{i}",
                email=f"p46{_tag}s{n}u{i}@ex.com",
                display_name=f"U{i}",
                hashed_password="x",
                is_active=True,
            )
            for i in range(3)
        ]
        db.add_all(users)
        db.commit()
        me, other, third = users

        def mkconv(group, slow=0, admins=False, members=None):
            c = Conversation(
                title="G" if group else None,
                is_group=group,
                created_by=me.id,
                slow_mode_seconds=slow,
                only_admins_can_send=admins,
            )
            db.add(c)
            db.commit()
            db.add_all(
                [
                    ConversationMember(
                        conversation_id=c.id,
                        user_id=u.id,
                        role="owner" if u is me else "member",
                    )
                    for u in (members or users)
                ]
            )
            db.commit()
            return c.id

        ids = {
            "me": me.id,
            "other": other.id,
            "third": third.id,
            "dm": mkconv(False, members=[me, other]),
            "grp": mkconv(True),
            "slow": mkconv(True, slow=60),
            "admins": mkconv(True, admins=True),
            "blocked_dm": mkconv(False, members=[me, third]),
        }
        db.query(ConversationMember).filter_by(
            conversation_id=ids["admins"], user_id=me.id
        ).update({"role": "member"})
        db.add(BlockedUser(blocker_id=third.id, blocked_id=me.id))
        db.commit()
        ids["tokens"] = {
            u.id: create_access_token({"sub": str(u.id)}) for u in users
        }
        ids["headers"] = {
            "Authorization": f"Bearer {ids['tokens'][me.id]}"
        }
        return ids
    finally:
        db.close()


def _ws(user_id, S):
    return client.websocket_connect(f"/ws/chat?token={S['tokens'][user_id]}")


def _recv_until(ws, mtype, limit=30):
    for _ in range(limit):
        frame = json.loads(ws.receive_text())
        if frame.get("type") == mtype:
            return frame
    raise AssertionError(f"no {mtype} frame within {limit} frames")


def _send(ws, conv_id, content="hi", client_id=None, **extra):
    cid = client_id or _cid()
    ws.send_text(
        json.dumps(
            {
                "type": "message.send",
                "conversation_id": conv_id,
                "client_id": cid,
                "content": content,
                **extra,
            }
        )
    )
    return cid


def test_ws_send_ack_and_broadcast():
    S = _seed()
    with _ws(S["me"], S) as me_ws, _ws(S["me"], S) as me_phone, _ws(
        S["other"], S
    ) as other_ws:
        cid = _send(me_ws, S["dm"], "hello over ws")
        ack = _recv_until(me_ws, "message.ack")
        assert ack["client_id"] == cid
        assert ack["conversation_id"] == S["dm"]
        assert ack["status"] == "sent"
        assert ack["replayed"] is False
        assert ack["message_id"] == ack["payload"]["id"]
        assert ack["payload"]["content"] == "hello over ws"
        assert ack["payload"]["client_id"] == cid

        # Recipient gets the existing message.new event.
        new = _recv_until(other_ws, "message.new")
        assert new["payload"]["id"] == ack["message_id"]
        assert new["payload"]["client_id"] == cid
        # Sender's other device syncs too (only origin socket excluded).
        phone_new = _recv_until(me_phone, "message.new")
        assert phone_new["payload"]["id"] == ack["message_id"]
        # Origin socket gets no echo: next frame after fan-out is pong.
        me_ws.send_text(json.dumps({"type": "ping"}))
        assert json.loads(me_ws.receive_text())["type"] == "pong"


def test_ws_idempotent_replay_no_double_fanout():
    S = _seed()
    with _ws(S["me"], S) as me_ws, _ws(S["other"], S) as other_ws:
        cid = _cid()
        _send(me_ws, S["dm"], "once only", client_id=cid)
        ack1 = _recv_until(me_ws, "message.ack")
        _recv_until(other_ws, "message.new")

        _send(me_ws, S["dm"], "once only", client_id=cid)
        ack2 = _recv_until(me_ws, "message.ack")
        assert ack2["message_id"] == ack1["message_id"]
        assert ack2["replayed"] is True

        # No second broadcast to the recipient.
        other_ws.send_text(json.dumps({"type": "ping"}))
        assert json.loads(other_ws.receive_text())["type"] == "pong"

    db = SessionLocal()
    try:
        rows = (
            db.query(Message)
            .filter_by(sender_id=S["me"], client_id=cid)
            .count()
        )
        assert rows == 1
    finally:
        db.close()


def test_ws_gate_rejections():
    S = _seed()
    # Non-member: third is not in the DM.
    with _ws(S["third"], S) as third_ws:
        cid = _send(third_ws, S["dm"], "let me in")
        err = _recv_until(third_ws, "message.error")
        assert err["client_id"] == cid
        assert err["code"] == "not_a_member"
        assert err["retryable"] is False
    # Blocked DM (third blocked me).
    with _ws(S["me"], S) as me_ws:
        _send(me_ws, S["blocked_dm"], "hi?")
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "blocked"
        assert err["retryable"] is False
        # Missing client_id is a protocol error, not a send.
        me_ws.send_text(
            json.dumps(
                {
                    "type": "message.send",
                    "conversation_id": S["dm"],
                    "content": "no id",
                }
            )
        )
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "bad_request"


def test_ws_slow_mode_and_replay_bypass():
    S = _seed()
    with _ws(S["other"], S) as other_ws:  # plain member of slow group
        cid = _cid()
        _send(other_ws, S["slow"], "first", client_id=cid)
        ack = _recv_until(other_ws, "message.ack")
        # Replay of the accepted send bypasses slow mode.
        _send(other_ws, S["slow"], "first", client_id=cid)
        ack2 = _recv_until(other_ws, "message.ack")
        assert ack2["message_id"] == ack["message_id"]
        assert ack2["replayed"] is True
        # A genuinely new send inside the window is rejected, retryable.
        _send(other_ws, S["slow"], "too fast")
        err = _recv_until(other_ws, "message.error")
        assert err["code"] == "slow_mode"
        assert err["retryable"] is True
        assert err["retry_after"] and err["retry_after"] > 0


def test_http_still_works_and_cross_path_idempotency():
    S = _seed()
    cid = _cid()
    r = client.post(
        f"/api/conversations/{S['dm']}/messages",
        json={"content": "via http", "client_id": cid},
        headers=S["headers"],
    )
    assert r.status_code == 200, r.text
    http_id = r.json()["data"]["id"]

    with _ws(S["me"], S) as me_ws:
        # WS retry of the HTTP send returns the same row.
        _send(me_ws, S["dm"], "via http", client_id=cid)
        ack = _recv_until(me_ws, "message.ack")
        assert ack["message_id"] == http_id
        assert ack["replayed"] is True
        # WS send, then HTTP retry of it.
        cid2 = _cid()
        _send(me_ws, S["dm"], "via ws", client_id=cid2)
        ack2 = _recv_until(me_ws, "message.ack")

    r2 = client.post(
        f"/api/conversations/{S['dm']}/messages",
        json={"content": "via ws", "client_id": cid2},
        headers=S["headers"],
    )
    assert r2.status_code == 200, r2.text
    assert r2.json()["data"]["id"] == ack2["message_id"]

    # HTTP gate status codes unchanged.
    r3 = client.post(
        f"/api/conversations/{S['blocked_dm']}/messages",
        json={"content": "x", "client_id": _cid()},
        headers=S["headers"],
    )
    assert r3.status_code == 403


def test_send_cache_invalidation():
    S = _seed()
    with _ws(S["me"], S) as me_ws:
        # Warm membership + block caches.
        _send(me_ws, S["grp"], "warm")
        _recv_until(me_ws, "message.ack")
        _send(me_ws, S["dm"], "warm dm")
        _recv_until(me_ws, "message.ack")

        db = SessionLocal()
        try:
            # Remove me from the group (ORM delete -> event invalidation).
            member = (
                db.query(ConversationMember)
                .filter_by(conversation_id=S["grp"], user_id=S["me"])
                .first()
            )
            db.delete(member)
            # Block me in the DM (ORM insert -> block cache cleared).
            db.add(BlockedUser(blocker_id=S["other"], blocked_id=S["me"]))
            db.commit()
        finally:
            db.close()

        _send(me_ws, S["grp"], "still here?")
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "not_a_member"
        _send(me_ws, S["dm"], "still here?")
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "blocked"

    # Role change: only-admins group, me is a plain member -> rejected;
    # promoted to admin (ORM update) -> allowed without waiting for TTL.
    with _ws(S["me"], S) as me_ws:
        _send(me_ws, S["admins"], "admins only?")
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "only_admins"
        db = SessionLocal()
        try:
            member = (
                db.query(ConversationMember)
                .filter_by(conversation_id=S["admins"], user_id=S["me"])
                .first()
            )
            member.role = "admin"
            db.commit()
        finally:
            db.close()
        _send(me_ws, S["admins"], "now admin")
        ack = _recv_until(me_ws, "message.ack")
        assert ack["payload"]["content"] == "now admin"


def test_ws_rate_limiter():
    from app.websocket.manager import manager

    uid = 987654321
    base = 1_000_000.0
    try:
        for i in range(manager.MESSAGE_SEND_LIMIT):
            allowed, _ = manager.message_send_allowed(uid, now=base + i * 0.1)
            assert allowed
        allowed, retry = manager.message_send_allowed(uid, now=base + 1.0)
        assert not allowed
        assert retry > 0
        allowed, _ = manager.message_send_allowed(
            uid, now=base + manager.MESSAGE_SEND_WINDOW_S + 1
        )
        assert allowed
    finally:
        manager._send_epochs.pop(uid, None)


class _Counter:
    def __enter__(self):
        self.n = 0

        def _b(conn, cursor, statement, params, ctx, xm):
            self.n += 1

        self._b = _b
        event.listen(engine, "before_cursor_execute", self._b)
        return self

    def __exit__(self, *a):
        event.remove(engine, "before_cursor_execute", self._b)


def test_statement_counts_cold_vs_warm():
    from app.schemas.message import MessageCreate
    from app.services import message_create, send_cache
    from app.services.message_create import SenderIdentity

    S = _seed()
    sender = SenderIdentity(id=S["me"], username="x", display_name="U0")
    orig_fanout = message_create._schedule_fanout
    message_create._schedule_fanout = lambda **kw: None
    try:
        send_cache.clear_all()
        db = SessionLocal()
        try:
            with _Counter() as cold:
                message_create.create_message(
                    db,
                    sender,
                    S["dm"],
                    MessageCreate(content="cold", client_id=_cid()),
                )
            with _Counter() as warm:
                message_create.create_message(
                    db,
                    sender,
                    S["dm"],
                    MessageCreate(content="warm", client_id=_cid()),
                )
        finally:
            db.close()
    finally:
        message_create._schedule_fanout = orig_fanout
    # Cold: merged membership/idempotency + block + INSERT + UPDATE (+COMMIT).
    # Warm: INSERT + UPDATE (+COMMIT) only — no read queries at all.
    assert cold.n <= 5, f"cold {cold.n} statements"
    assert warm.n <= 3, f"warm {warm.n} statements"
    assert warm.n < cold.n


def test_idle_aware_ping_predicate():
    from app.database.connection import _should_ping

    assert _should_ping(None, 1000.0) is True
    assert _should_ping(999.0, 1000.0) is False
    assert _should_ping(0.0, 1000.0) is True


def test_ws_view_once_masked_broadcast():
    S = _seed()
    with _ws(S["me"], S) as me_ws, _ws(S["other"], S) as other_ws:
        _send(me_ws, S["dm"], "secret", view_once=True)
        ack = _recv_until(me_ws, "message.ack")
        assert ack["payload"]["content"] == "secret"
        new = _recv_until(other_ws, "message.new")
        assert new["payload"]["view_once"] is True
        assert new["payload"]["content"] == ""
        # Group view-once rejected over WS too.
        _send(me_ws, S["grp"], "secret", view_once=True)
        err = _recv_until(me_ws, "message.error")
        assert err["code"] == "view_once_dm_only"
