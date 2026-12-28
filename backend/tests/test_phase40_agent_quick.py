"""Phase 40: Kron Agent quick actions (read-only answers).

summarize_today / unread_digest / find_media / draft_reply via
deterministic intents: answer kind, no confirmation, membership-gated,
capped, view-once/encrypted/deleted excluded, drafts never sent.
Action-log rows carry status ok/failed + ok + timestamp/created_at.

Self-contained temp SQLite DB (phase39 pattern). AI provider is forced
to mock so honest extractive/template paths are what run.
"""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase40_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
os.environ["AI_PROVIDER"] = "mock"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER",
           "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.api.agent_actions import parse_intent  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)

PLAN = "/api/ai/agent/actions/plan"
EXECUTE = "/api/ai/agent/actions/execute"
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


def _conv(member_ids, title=None, is_group=True):
    db = SessionLocal()
    try:
        c = Conversation(is_group=is_group, title=title)
        db.add(c)
        db.flush()
        for uid in member_ids:
            db.add(ConversationMember(
                conversation_id=c.id, user_id=uid, role="member"))
        db.commit()
        return c.id
    finally:
        db.close()


def _msg(cid, sender, content, message_type="text", created_at=None,
         **kw):
    db = SessionLocal()
    try:
        m = Message(conversation_id=cid, sender_id=sender,
                    content=content, message_type=message_type,
                    created_at=created_at or datetime.now(timezone.utc),
                    **kw)
        db.add(m)
        db.commit()
        return m.id
    finally:
        db.close()


def _plan(headers, text, current=None):
    r = client.post(PLAN, headers=headers,
                    json={"text": text,
                          "current_conversation_id": current})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _setup(tag):
    a = _signup(f"p40{tag}_a", f"Alice{tag}")
    b = _signup(f"p40{tag}_b", f"Ravi{tag}")
    cid = _conv([a, b], title=f"Family{tag}")
    return a, b, cid, _headers(f"p40{tag}_a"), _headers(f"p40{tag}_b")


# --- intent parsing ---------------------------------------------------------


def test_parse_quick_intents_and_phase39_untouched():
    assert parse_intent("summarize today") == {"type": "summarize_today"}
    assert parse_intent("summarize today's messages")["type"] == \
        "summarize_today"
    assert parse_intent("inniki summarize")["type"] == "summarize_today"
    assert parse_intent("indha naal summarize pannu")["type"] == \
        "summarize_today"
    assert parse_intent("summarize inniki")["type"] == "summarize_today"
    assert parse_intent("unread digest") == {"type": "unread_digest"}
    assert parse_intent("show my unread")["type"] == "unread_digest"
    assert parse_intent("find media")["type"] == "find_media"
    got = parse_intent("find media in Family")
    assert got["type"] == "find_media" and got["target_name"] == "Family"
    assert parse_intent("draft a reply")["type"] == "draft_reply"
    got = parse_intent("draft a reply to Ravi")
    assert got["type"] == "draft_reply" and got["target_name"] == "Ravi"
    got = parse_intent("draft a reply for: are we meeting?")
    assert got["type"] == "draft_reply"
    assert got["text"] == "are we meeting?"
    got = parse_intent("draft a reply to Ravi for: are we meeting?")
    assert got["target_name"] == "Ravi" and got["text"] == "are we meeting?"
    # Phase 39 intents are not hijacked.
    assert parse_intent("summarize Family")["type"] == "summarize_chat"
    assert parse_intent("draft a message saying hi")["type"] == "draft"
    assert parse_intent("search picnic")["type"] == "search_messages"
    assert parse_intent("send hello to Family")["type"] == "send_message"
    assert parse_intent("write a poem about rain") is None


# --- summarize today ----------------------------------------------------------


def test_summarize_today_counts_and_exclusions():
    a, b, cid, ha, hb = _setup("today")
    other = _conv([a, b], title="Worktoday")
    outsider = _signup("p40today_out", "Outtoday")
    secret = _conv([b, outsider], title="Secrettoday")
    now = datetime.now(timezone.utc)
    _msg(cid, b, "Picnic plan is ready", created_at=now)
    _msg(cid, a, "I will bring snacks", created_at=now)
    _msg(other, b, "Report sent to the team", created_at=now)
    _msg(cid, b, "yesterday picnic note",
         created_at=now - timedelta(days=1))
    _msg(cid, b, "view once picnic secret", view_once=True, created_at=now)
    _msg(cid, b, "encrypted picnic secret", is_encrypted=True,
         created_at=now)
    _msg(cid, b, "deleted picnic secret", is_deleted=True, created_at=now)
    _msg(secret, b, "outsider picnic secret", created_at=now)

    for text in ("summarize today", "inniki summarize"):
        plan = _plan(ha, text)
        assert plan["kind"] == "answer", plan
        assert "action" not in plan  # no confirmation card
        ans = plan["answer"]
        assert "3 message(s) across 2 chat(s)" in ans
        assert "• Familytoday: 2" in ans
        assert "• Worktoday: 1" in ans
        assert "Picnic plan is ready" in ans
        # Honest extractive fallback with the mock provider.
        assert "AI summary unavailable" in ans
        for leaked in ("yesterday picnic", "view once picnic",
                       "encrypted picnic", "deleted picnic",
                       "outsider picnic"):
            assert leaked not in ans
        assert plan["log_id"] and plan["action_type"] == "summarize_today"


def test_summarize_today_empty():
    a = _signup("p40empty_a", "EmptyAlice")
    ha = _headers("p40empty_a")
    plan = _plan(ha, "summarize today")
    assert plan["kind"] == "answer"
    assert "no chats" in plan["answer"].lower()


# --- unread digest --------------------------------------------------------------


def test_unread_digest_counts_preview_and_total():
    a, b, cid, ha, hb = _setup("unread")
    other = _conv([a, b], title="Workunread")
    read_id = _msg(cid, b, "already read hello")
    _msg(cid, b, "first unread note")
    _msg(cid, a, "my own message does not count")
    _msg(cid, b, "latest unread question?")
    _msg(other, b, "work unread one")
    _msg(other, b, "view once work secret", view_once=True)
    db = SessionLocal()
    try:
        mem = db.query(ConversationMember).filter_by(
            conversation_id=cid, user_id=a).one()
        mem.last_read_message_id = read_id
        db.commit()
    finally:
        db.close()

    plan = _plan(ha, "unread digest")
    assert plan["kind"] == "answer"
    ans = plan["answer"]
    assert "4 unread message(s) in 2 chat(s)" in ans
    assert "• Familyunread: 2 unread" in ans
    assert "latest from Raviunread: latest unread question?" in ans
    assert "• Workunread: 2 unread" in ans
    # View-once counts as unread but its content never previews.
    assert "[View-once message]" in ans
    assert "view once work secret" not in ans
    assert "already read hello" not in ans
    assert "my own message" not in ans

    # b has read nothing, but only a's messages are unread for b.
    plan_b = _plan(hb, "unread digest")
    assert "1 unread message(s) in 1 chat(s)" in plan_b["answer"]


def test_unread_digest_all_caught_up():
    a, b, cid, ha, hb = _setup("caught")
    plan = _plan(ha, "unread digest")
    assert plan["kind"] == "answer"
    assert "all caught up" in plan["answer"]


# --- find media -----------------------------------------------------------------


def test_find_media_all_and_in_chat():
    a, b, cid, ha, hb = _setup("media")
    other = _conv([a, b], title="Workmedia")
    outsider = _signup("p40media_out", "Outmedia")
    secret = _conv([b, outsider], title="Secretmedia")
    _msg(cid, b, "beach caption", message_type="image")
    _msg(cid, a, "https://example.com/clip.mp4", message_type="video")
    _msg(other, b, "report.pdf", message_type="file")
    _msg(cid, b, "plain text not media")
    _msg(cid, b, "deleted photo", message_type="image", is_deleted=True)
    _msg(cid, b, "view once photo", message_type="image", view_once=True)
    _msg(cid, b, "encrypted photo", message_type="image",
         is_encrypted=True)
    _msg(secret, b, "outsider photo", message_type="image")

    plan = _plan(ha, "find media")
    assert plan["kind"] == "answer"
    ans = plan["answer"]
    assert "[Familymedia] Ravimedia — Photo" in ans
    assert "beach caption" in ans
    assert "[Familymedia] Alicemedia — Video" in ans
    assert "[Workmedia] Ravimedia — File" in ans
    assert "report.pdf" in ans
    assert "UTC" in ans  # date shown
    for leaked in ("plain text", "deleted photo", "view once photo",
                   "encrypted photo", "outsider photo", "Secretmedia"):
        assert leaked not in ans

    plan = _plan(ha, "find media in Workmedia")
    assert "report.pdf" in plan["answer"]
    assert "beach caption" not in plan["answer"]

    # A chat the user is not in is simply not found — nothing leaks.
    plan = _plan(ha, "find media in Secretmedia")
    assert plan["kind"] == "answer"
    assert "couldn't find" in plan["answer"]
    assert "outsider photo" not in plan["answer"]


def test_find_media_capped_at_10():
    a, b, cid, ha, hb = _setup("cap")
    for i in range(12):
        _msg(cid, b, f"photo number {i}", message_type="image")
    plan = _plan(ha, "find media")
    assert plan["answer"].count("• [") == 10
    assert "photo number 11" in plan["answer"]  # newest first
    assert "photo number 0" not in plan["answer"]


# --- draft reply ------------------------------------------------------------------


def test_draft_reply_for_text_never_sends():
    a, b, cid, ha, hb = _setup("draft")
    plan = _plan(ha, "draft a reply for: Are we meeting at 5?")
    assert plan["kind"] == "answer"
    assert "not sent" in plan["answer"]
    assert "template" in plan["answer"]  # honest with mock provider
    assert "let me check" in plan["answer"]
    db = SessionLocal()
    try:
        assert db.query(Message).filter_by(
            conversation_id=cid).count() == 0
    finally:
        db.close()


def test_draft_reply_to_chat_and_bare():
    a, b, cid, ha, hb = _setup("dchat")
    _msg(cid, b, "Can you send the file today?")
    plan = _plan(ha, "draft a reply to Familydchat")
    assert plan["kind"] == "answer"
    assert "Draft reply" in plan["answer"] or \
        "draft reply to Familydchat" in plan["answer"]
    assert "not sent" in plan["answer"]
    # Bare draft inside the open chat uses its latest incoming message.
    plan = _plan(ha, "draft a reply", current=cid)
    assert "not sent" in plan["answer"]
    assert "let me check" in plan["answer"]
    # Bare draft with no chat/context still answers with a template.
    plan = _plan(ha, "draft a reply")
    assert plan["kind"] == "answer"
    assert "not sent" in plan["answer"]
    db = SessionLocal()
    try:
        # Only b's original message exists — drafts never send.
        assert db.query(Message).filter_by(
            conversation_id=cid).count() == 1
    finally:
        db.close()
    # Unknown / non-member chat: honest answer, no draft invented for it.
    plan = _plan(ha, "draft a reply to Nosuchchat")
    assert plan["kind"] == "answer"
    assert "couldn't find" in plan["answer"]


# --- execute path + action log -----------------------------------------------------


def test_execute_quick_action_and_log_shape():
    a, b, cid, ha, hb = _setup("log")
    _msg(cid, b, "hello unread world")
    # Quick actions also work through execute (clarify-candidate path).
    r = client.post(EXECUTE, headers=ha,
                    json={"action": {"type": "unread_digest",
                                     "params": {}}})
    data = r.json()["data"]
    assert data["ok"] is True
    assert "1 unread" in data["message"]
    assert data["log_id"]
    # A failed attempt is logged too.
    r = client.post(EXECUTE, headers=ha,
                    json={"action": {"type": "no_such_action",
                                     "params": {}}})
    assert r.json()["data"]["ok"] is False
    # And a plan quick action lands in the timeline.
    _plan(ha, "find media")

    rows = client.get(LOG, headers=ha).json()["data"]
    assert len(rows) >= 3
    for row in rows:
        assert set(row) == {"id", "action_type", "summary", "status",
                            "ok", "created_at", "timestamp"}
        assert row["status"] in ("ok", "failed")
        assert row["ok"] is (row["status"] == "ok")
        assert row["created_at"] and row["timestamp"] == row["created_at"]
        # ISO-8601 with timezone, parseable by the frontend timeline.
        parsed = datetime.fromisoformat(row["timestamp"])
        assert parsed.tzinfo is not None
    by_type = {row["action_type"]: row for row in rows}
    assert by_type["unread_digest"]["status"] == "ok"
    assert by_type["find_media"]["status"] == "ok"
    assert by_type["no_such_action"]["status"] == "failed"
    # Own rows only.
    assert client.get(LOG, headers=hb).json()["data"] == []
