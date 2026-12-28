"""Phase 39: Kron Agent actions — plan/execute/undo/log.

Self-contained temp SQLite DB (phase27 pattern). AI provider is forced
to mock so deterministic parsing + honest-unavailable paths are what run.
"""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase39_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
os.environ["AI_PROVIDER"] = "mock"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER",
           "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.channel import Channel  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.poll import Poll  # noqa: E402
from app.models.reminder import MessageReminder  # noqa: E402
from app.models.settings import UserSettings  # noqa: E402
from app.models.status import Status  # noqa: E402
from app.models.user import BlockedUser, User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)

PLAN = "/api/ai/agent/actions/plan"
EXECUTE = "/api/ai/agent/actions/execute"
UNDO = "/api/ai/agent/actions/undo"
LOG = "/api/ai/agent/actions/log"


def _signup(username, display_name=None):
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": f"{username}@ex.com",
            "display_name": display_name or username,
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
        "/api/auth/login",
        json={"identifier": username, "password": "password123"})
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    if "access_token" in data:
        return {"Authorization": f"Bearer {data['access_token']}"}
    email = data["email"]
    db = SessionLocal()
    try:
        user = db.query(User).filter_by(email=email).first()
        db.query(VerificationCode).filter_by(
            code_hash=hashlib.sha256(b"123456").hexdigest()).delete()
        db.add(VerificationCode(
            user_id=user.id, email=email,
            code_hash=hashlib.sha256(b"123456").hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=10)))
        db.commit()
    finally:
        db.close()
    r2 = client.post("/api/auth/verify-login",
                     json={"email": email, "code": "123456"})
    return {"Authorization": f"Bearer {r2.json()['data']['access_token']}"}


def _conv(member_ids, title=None, is_group=True, roles=None):
    db = SessionLocal()
    try:
        c = Conversation(is_group=is_group, title=title)
        db.add(c)
        db.flush()
        for uid in member_ids:
            db.add(ConversationMember(
                conversation_id=c.id, user_id=uid,
                role=(roles or {}).get(uid, "member")))
        db.commit()
        return c.id
    finally:
        db.close()


def _plan(headers, text, current=None):
    r = client.post(PLAN, headers=headers,
                    json={"text": text,
                          "current_conversation_id": current})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _execute(headers, action):
    r = client.post(EXECUTE, headers=headers, json={"action": action})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _setup(tag):
    a = _signup(f"p39{tag}_a", f"Alice{tag}")
    b = _signup(f"p39{tag}_b", f"Ravi{tag}")
    cid = _conv([a, b], title=f"Family{tag}",
                roles={a: "owner", b: "member"})
    return a, b, cid, _headers(f"p39{tag}_a"), _headers(f"p39{tag}_b")


# --- plan parsing -----------------------------------------------------------


def test_plan_parse_send_mute_reminder_theme_poll():
    a, b, cid, ha, hb = _setup("parse")
    plan = _plan(ha, f"send hello there to Familyparse")
    assert plan["kind"] == "action"
    assert plan["action"]["type"] == "send_message"
    assert plan["action"]["requires_confirmation"] is True
    assert plan["action"]["params"]["conversation_id"] == cid
    assert plan["action"]["params"]["content"] == "hello there"

    plan = _plan(ha, "mute Familyparse")
    assert plan["action"]["type"] == "mute_chat"
    assert plan["action"]["params"] == {
        "value": True, "conversation_id": cid,
        "target_label": "Familyparse"}

    plan = _plan(ha, "remind me in 30 minutes to call mom")
    assert plan["action"]["type"] == "create_reminder"
    assert plan["action"]["params"]["text"] == "call mom"
    assert plan["action"]["params"]["fire_at"]

    plan = _plan(ha, "set dark theme")
    assert plan["action"]["type"] == "set_theme"
    assert plan["action"]["params"]["value"] == "dark"

    plan = _plan(ha, "poll in Familyparse: Pizza tonight? Yes / No")
    assert plan["action"]["type"] == "create_poll"
    assert plan["action"]["params"]["question"] == "Pizza tonight?"
    assert plan["action"]["params"]["options"] == ["Yes", "No"]

    # No intent + no live AI provider -> normal chat handles it.
    plan = _plan(ha, "what is the meaning of life?")
    assert plan["kind"] == "chat"

    # Translate with no live provider is an honest unavailable answer.
    plan = _plan(ha, "translate hello to Tamil")
    assert plan["kind"] == "answer"
    assert "can't translate" in plan["answer"]


def test_plan_clarify_ambiguous_person():
    a = _signup("p39amb_a", "AmbAlice")
    _signup("p39amb_r1", "Ravi")
    _signup("p39amb_r2", "Ravi")
    ha = _headers("p39amb_a")
    plan = _plan(ha, "send hi to Ravi")
    assert plan["kind"] == "clarify"
    assert plan["action"]["type"] == "send_message"
    assert len(plan["candidates"]) == 2
    for cand in plan["candidates"]:
        assert cand["params"]["content"] == "hi"
        assert cand["params"]["user_id"]


# --- execute ------------------------------------------------------------------


def test_execute_send_and_undo_delete():
    a, b, cid, ha, hb = _setup("send")
    plan = _plan(ha, "send dinner at 8 to Familysend")
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    assert data["link"]["conversation_id"] == cid
    assert data["undo"]["type"] == "delete_message"
    assert data["log_id"]
    db = SessionLocal()
    try:
        msg = db.query(Message).filter_by(conversation_id=cid).one()
        assert msg.content == "dinner at 8"
        assert msg.sender_id == a
        msg_id = msg.id
    finally:
        db.close()
    r = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert r.json()["data"]["ok"] is True
    db = SessionLocal()
    try:
        msg = db.query(Message).filter_by(id=msg_id).one()
        assert msg.is_deleted is True
    finally:
        db.close()


def test_execute_send_block_gate():
    a = _signup("p39blk_a", "BlkAlice")
    b = _signup("p39blk_b", "BlkRavi")
    cid = _conv([a, b], is_group=False)
    db = SessionLocal()
    try:
        db.add(BlockedUser(blocker_id=b, blocked_id=a))
        db.commit()
    finally:
        db.close()
    ha = _headers("p39blk_a")
    data = _execute(ha, {"type": "send_message",
                         "params": {"conversation_id": cid,
                                    "content": "hello?"}})
    assert data["ok"] is False
    assert "cannot message" in data["message"]
    db = SessionLocal()
    try:
        assert db.query(Message).filter_by(conversation_id=cid).count() == 0
    finally:
        db.close()


def test_execute_non_member_rejected():
    a, b, cid, ha, hb = _setup("nm")
    outsider = _signup("p39nm_out", "Outsider")
    ho = _headers("p39nm_out")
    for action in (
        {"type": "send_message",
         "params": {"conversation_id": cid, "content": "hi"}},
        {"type": "mute_chat",
         "params": {"conversation_id": cid, "value": True}},
        {"type": "create_poll",
         "params": {"conversation_id": cid, "question": "Q?",
                    "options": ["x", "y"]}},
        {"type": "add_member",
         "params": {"conversation_id": cid, "user_id": outsider}},
    ):
        data = _execute(ho, action)
        assert data["ok"] is False, action
        assert "member" in data["message"].lower()


def test_create_group_and_poll_via_plan():
    a, b, cid, ha, hb = _setup("grp")
    plan = _plan(ha, "create group named Weekend Plan with Ravigrp")
    assert plan["action"]["type"] == "create_group"
    assert plan["action"]["params"]["member_ids"] == [b]
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    new_cid = data["link"]["conversation_id"]
    db = SessionLocal()
    try:
        conv = db.query(Conversation).filter_by(id=new_cid).one()
        assert conv.is_group and conv.title == "Weekend Plan"
        members = {m.user_id for m in db.query(ConversationMember)
                   .filter_by(conversation_id=new_cid).all()}
        assert members == {a, b}
    finally:
        db.close()

    plan = _plan(ha, "poll in Familygrp: Beach or hills? Beach / Hills")
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    assert data["undo"]["type"] == "delete_poll"
    db = SessionLocal()
    try:
        poll = db.query(Poll).filter_by(conversation_id=cid).one()
        assert poll.question == "Beach or hills?"
        assert poll.creator_id == a
    finally:
        db.close()
    r = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert r.json()["data"]["ok"] is True
    db = SessionLocal()
    try:
        assert db.query(Poll).filter_by(conversation_id=cid).count() == 0
    finally:
        db.close()


def test_mute_and_undo():
    a, b, cid, ha, hb = _setup("mute")
    plan = _plan(ha, "mute Familymute")
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    assert data["undo"] == {
        "type": "mute_chat",
        "params": {"conversation_id": cid, "value": False},
        "label": "Undo muted"}
    db = SessionLocal()
    try:
        mem = db.query(ConversationMember).filter_by(
            conversation_id=cid, user_id=a).one()
        assert mem.is_muted is True
    finally:
        db.close()
    r = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert r.json()["data"]["ok"] is True
    db = SessionLocal()
    try:
        mem = db.query(ConversationMember).filter_by(
            conversation_id=cid, user_id=a).one()
        assert mem.is_muted is False
    finally:
        db.close()


def test_reminder_status_theme_wallpaper():
    a, b, cid, ha, hb = _setup("misc")
    plan = _plan(ha, "remind me in 2 hours to water plants")
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    db = SessionLocal()
    try:
        r = db.query(MessageReminder).filter_by(user_id=a).one()
        assert r.snippet == "water plants"
    finally:
        db.close()
    undo = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert undo.json()["data"]["ok"] is True

    plan = _plan(ha, "post status: Good morning everyone")
    assert plan["action"]["type"] == "post_status"
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    db = SessionLocal()
    try:
        s = db.query(Status).filter_by(user_id=a).one()
        assert s.content == "Good morning everyone"
        assert s.expires_at is not None
    finally:
        db.close()

    data = _execute(ha, {"type": "set_theme", "params": {"value": "dark"}})
    assert data["ok"] is True
    assert data["undo"]["params"]["value"] in ("system", "light", "dark")
    data = _execute(ha, {"type": "set_wallpaper",
                         "params": {"value": "ocean"}})
    assert data["ok"] is True
    data = _execute(ha, {"type": "set_wallpaper",
                         "params": {"value": "not-a-wallpaper"}})
    assert data["ok"] is False
    db = SessionLocal()
    try:
        s = db.query(UserSettings).filter_by(user_id=a).one()
        assert s.theme == "dark"
        assert s.chat_wallpaper == "ocean"
    finally:
        db.close()


def test_add_member_admin_gate_and_channel_post():
    a, b, cid, ha, hb = _setup("add")
    c = _signup("p39add_c", "Caroladd")
    # b is a plain member: add_member must be refused.
    data = _execute(hb, {"type": "add_member",
                         "params": {"conversation_id": cid, "user_id": c}})
    assert data["ok"] is False
    assert "admin" in data["message"]
    # a is owner: works, undo removes.
    plan = _plan(ha, "add Caroladd to group Familyadd")
    assert plan["action"]["type"] == "add_member"
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    undo = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert undo.json()["data"]["ok"] is True
    db = SessionLocal()
    try:
        assert db.query(ConversationMember).filter_by(
            conversation_id=cid, user_id=c).count() == 0
        ch = Channel(owner_id=a, name="Dailyadd")
        db.add(ch)
        db.commit()
        ch_id = ch.id
    finally:
        db.close()
    plan = _plan(ha, "post to channel Dailyadd: hello subscribers")
    assert plan["action"]["type"] == "post_channel"
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    assert data["link"]["channel_id"] == ch_id
    # b does not own/admin the channel.
    data = _execute(hb, {"type": "post_channel",
                         "params": {"channel_id": ch_id,
                                    "content": "spam"}})
    assert data["ok"] is False


def test_search_and_summarize_exclude_view_once():
    a, b, cid, ha, hb = _setup("sum")
    db = SessionLocal()
    try:
        db.add(Message(conversation_id=cid, sender_id=b,
                       content="The picnic is on Sunday", message_type="text"))
        db.add(Message(conversation_id=cid, sender_id=b,
                       content="secret picnic code", message_type="text",
                       view_once=True))
        db.add(Message(conversation_id=cid, sender_id=a,
                       content="deleted picnic note", message_type="text",
                       is_deleted=True))
        db.commit()
    finally:
        db.close()
    plan = _plan(ha, "search picnic")
    assert plan["kind"] == "answer"
    assert "picnic is on Sunday" in plan["answer"]
    assert "secret picnic" not in plan["answer"]
    assert "deleted picnic" not in plan["answer"]

    plan = _plan(ha, "summarize Familysum")
    assert plan["kind"] == "answer"
    assert "secret picnic" not in plan["answer"]
    assert "deleted picnic" not in plan["answer"]


def test_log_own_only():
    a, b, cid, ha, hb = _setup("log")
    plan = _plan(ha, "mute Familylog")
    _execute(ha, plan["action"])
    _execute(ha, {"type": "send_message",
                  "params": {"conversation_id": 999999, "content": "x"}})
    r = client.get(LOG, headers=ha)
    rows = r.json()["data"]
    assert len(rows) >= 2
    assert rows[0]["status"] == "failed"  # newest first
    assert any(row["action_type"] == "mute_chat"
               and row["status"] == "ok" and row["ok"] is True for row in rows)
    assert all(set(row) == {"id", "action_type", "summary", "status",
                            "ok", "created_at", "timestamp"} for row in rows)
    # b has done nothing: none of a's rows leak.
    r = client.get(LOG, headers=hb)
    assert r.json()["data"] == []


def test_event_schedule_archive_pin_search_people():
    a, b, cid, ha, hb = _setup("ev")
    plan = _plan(ha, "create event in Familyev: Picnic tomorrow")
    assert plan["action"]["type"] == "create_event"
    assert plan["action"]["params"]["title"] == "Picnic"
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    assert data["undo"]["type"] == "delete_event"

    plan = _plan(ha, "schedule message to Familyev in 2 hours: see you soon")
    assert plan["action"]["type"] == "schedule_message"
    assert plan["action"]["params"]["content"] == "see you soon"
    data = _execute(ha, plan["action"])
    assert data["ok"] is True
    undo = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
    assert undo.json()["data"]["ok"] is True

    for text, field in (("archive Familyev", "is_archived"),
                        ("pin Familyev", "is_pinned")):
        plan = _plan(ha, text)
        data = _execute(ha, plan["action"])
        assert data["ok"] is True
        db = SessionLocal()
        try:
            mem = db.query(ConversationMember).filter_by(
                conversation_id=cid, user_id=a).one()
            assert getattr(mem, field) is True
        finally:
            db.close()
        undo = client.post(UNDO, headers=ha, json={"undo": data["undo"]})
        assert undo.json()["data"]["ok"] is True

    plan = _plan(ha, "search people Raviev")
    assert plan["kind"] == "answer"
    assert "@p39ev_b" in plan["answer"]

    # Poll with no named chat uses the open conversation.
    plan = _plan(ha, "poll: Tea or coffee? Tea / Coffee", current=cid)
    assert plan["action"]["type"] == "create_poll"
    assert plan["action"]["params"]["conversation_id"] == cid


def test_only_admins_and_slow_mode_gates():
    a, b, cid, ha, hb = _setup("gate")
    db = SessionLocal()
    try:
        conv = db.query(Conversation).filter_by(id=cid).one()
        conv.only_admins_can_send = True
        db.commit()
    finally:
        db.close()
    # b is a plain member: blocked by only-admins.
    data = _execute(hb, {"type": "send_message",
                         "params": {"conversation_id": cid,
                                    "content": "hi all"}})
    assert data["ok"] is False
    assert "Only admins" in data["message"]
    # Owner can still send.
    data = _execute(ha, {"type": "send_message",
                         "params": {"conversation_id": cid,
                                    "content": "announcement"}})
    assert data["ok"] is True

    db = SessionLocal()
    try:
        conv = db.query(Conversation).filter_by(id=cid).one()
        conv.only_admins_can_send = False
        conv.slow_mode_seconds = 3600
        db.add(Message(conversation_id=cid, sender_id=b,
                       content="first", message_type="text"))
        db.commit()
    finally:
        db.close()
    data = _execute(hb, {"type": "send_message",
                         "params": {"conversation_id": cid,
                                    "content": "too soon"}})
    assert data["ok"] is False
    assert "Slow mode" in data["message"]
