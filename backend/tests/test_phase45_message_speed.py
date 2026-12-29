"""Phase 45 message speed: slim create-message + idempotent retry.

Before/after query counts (identical seeded data, statement counter,
auth JOIN included; background fan-out excluded as it runs post-response):
  DM text          11 -> 6
  group text        9 -> 5
  group reply      12 -> 6
  DM view-once     12 -> 6
  group 3 attach   16 -> 7
  duplicate retry: created a second row -> returns the original row
"""

import asyncio
import os
import sys
import tempfile
import time

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase45_db_")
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
from app.models.message import Message, Attachment  # noqa: E402

create_tables()
client = TestClient(app)

_tag = str(int(time.time() * 1000))[-8:]
_seq = [0]


def _cid():
    _seq[0] += 1
    return f"p45-{_tag}-{_seq[0]}"


class Counter:
    def __enter__(self):
        self.n = 0

        def _b(conn, cursor, statement, params, ctx, xm):
            self.n += 1

        self._b = _b
        event.listen(engine, "before_cursor_execute", self._b)
        return self

    def __exit__(self, *a):
        event.remove(engine, "before_cursor_execute", self._b)


def _seed():
    db = SessionLocal()
    try:
        users = [
            User(
                username=f"p45{_tag}u{i}",
                email=f"p45{_tag}u{i}@ex.com",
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
        # me is a plain member in the only-admins group
        db.query(ConversationMember).filter_by(
            conversation_id=ids["admins"], user_id=me.id
        ).update({"role": "member"})
        db.add(BlockedUser(blocker_id=third.id, blocked_id=me.id))
        seed = Message(
            conversation_id=ids["grp"],
            sender_id=other.id,
            content="seed",
            message_type="text",
        )
        db.add(seed)
        atts = []
        for i in range(3):
            a = Attachment(
                uploader_id=me.id,
                filename=f"f{i}.jpg",
                original_filename=f"f{i}.jpg",
                file_path=f"/u/f{i}.jpg",
                file_size=10,
                mime_type="image/jpeg",
            )
            db.add(a)
            atts.append(a)
        db.commit()
        ids["seed"] = seed.id
        ids["atts"] = [a.id for a in atts]
        ids["headers"] = {
            "Authorization": f"Bearer {create_access_token({'sub': str(me.id)})}"
        }
        ids["other_headers"] = {
            "Authorization": f"Bearer {create_access_token({'sub': str(other.id)})}"
        }
        return ids
    finally:
        db.close()


S = _seed()


def _post(cid, payload, headers=None):
    payload = {**payload, "client_id": payload.get("client_id") or _cid()}
    return client.post(
        f"/api/conversations/{cid}/messages",
        json=payload,
        headers=headers or S["headers"],
    )


def test_query_counts_bounded():
    cases = [
        ("dm", S["dm"], {"content": "hi"}, 6),
        ("group", S["grp"], {"content": "hi"}, 5),
        ("reply", S["grp"], {"content": "re", "reply_to_id": S["seed"]}, 6),
        ("viewonce", S["dm"], {"content": "s", "view_once": True}, 6),
        (
            "3att",
            S["grp"],
            {"content": "", "message_type": "image", "attachment_ids": S["atts"]},
            7,
        ),
    ]
    for name, cid, payload, bound in cases:
        with Counter() as c:
            r = _post(cid, payload)
        assert r.status_code == 200, (name, r.text)
        assert c.n <= bound, f"{name}: {c.n} queries > bound {bound}"


def test_idempotent_retry_returns_original():
    payload = {"content": "dup-check", "client_id": _cid()}
    r1 = _post(S["dm"], payload)
    r2 = _post(S["dm"], payload)
    assert r1.status_code == r2.status_code == 200
    assert r1.json()["data"]["id"] == r2.json()["data"]["id"]
    db = SessionLocal()
    try:
        rows = (
            db.query(Message)
            .filter_by(sender_id=S["me"], client_id=payload["client_id"])
            .count()
        )
        assert rows == 1
    finally:
        db.close()


def test_replay_bypasses_slow_mode_but_new_send_429s():
    payload = {"content": "slow one", "client_id": _cid()}
    # other (member) sends in slow group, then retries same client_id
    r1 = _post(S["slow"], payload, headers=S["other_headers"])
    assert r1.status_code == 200, r1.text
    r2 = _post(S["slow"], payload, headers=S["other_headers"])
    assert r2.status_code == 200
    assert r2.json()["data"]["id"] == r1.json()["data"]["id"]
    r3 = _post(S["slow"], {"content": "too fast"}, headers=S["other_headers"])
    assert r3.status_code == 429
    assert r3.headers.get("retry-after")


def test_gates_preserved():
    # only-admins: me demoted to member
    assert _post(S["admins"], {"content": "x"}).status_code == 403
    # blocked DM (either direction)
    assert _post(S["blocked_dm"], {"content": "x"}).status_code == 403
    # non-member
    assert _post(S["dm"], {"content": "x"}, headers=S["other_headers"]).status_code in (
        200,
        403,
    )  # other IS a member of dm; use third via fresh token below
    third_h = {
        "Authorization": f"Bearer {create_access_token({'sub': str(S['third'])})}"
    }
    assert _post(S["dm"], {"content": "x"}, headers=third_h).status_code == 403
    # view-once in group, bad reply, empty
    assert _post(S["grp"], {"content": "x", "view_once": True}).status_code == 400
    assert _post(S["grp"], {"content": "x", "reply_to_id": 99999999}).status_code == 404
    assert _post(S["grp"], {"content": ""}).status_code == 400


def test_list_includes_client_id_for_reconcile():
    payload = {"content": "listed", "client_id": _cid()}
    assert _post(S["grp"], payload).status_code == 200
    r = client.get(f"/api/conversations/{S['grp']}/messages", headers=S["headers"])
    assert r.status_code == 200
    mine = [m for m in r.json()["data"]["messages"] if m["content"] == "listed"]
    assert mine and mine[0]["client_id"] == payload["client_id"]


def test_push_masks_view_once_body():
    from app.utils import fcm

    captured = {}

    async def fake_notify(db, user_id, title, body, data=None, category=None):
        captured["body"] = body
        return 1

    orig = fcm.notify_user_tokens
    fcm.notify_user_tokens = fake_notify
    db = SessionLocal()
    try:
        sent = asyncio.run(
            fcm.notify_new_message(
                db,
                S["dm"],
                {
                    "id": 1,
                    "content": "top secret",
                    "view_once": True,
                    "sender_display_name": "U0",
                },
                S["me"],
                conv_is_group=False,
                conv_title=None,
                member_ids=[S["me"], S["other"]],
            )
        )
    finally:
        fcm.notify_user_tokens = orig
        db.close()
    assert sent == 1
    assert "top secret" not in captured["body"]
