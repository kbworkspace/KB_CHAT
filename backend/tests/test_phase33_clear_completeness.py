"""Phase 33: clear-chat completeness (backend).

Clearing a chat must cover every related record type, per-user (scope=mine)
and for everyone (scope=all, owner-gated in groups):
- events + predictions: per-user id watermarks like Phase 31 polls;
  scope=all deletes them (responses/votes cascade).
- pins: hidden for the clearer (and deleted pins hidden for everyone);
  scope=all unpins. Per-user clear never unpins for others.
- saved messages + pending reminders: rows referencing cleared history
  are deleted (mine: clearer's only; all: everyone's for the chat).
  Fired reminders are history and stay.
- scheduled messages deliberately SURVIVE both scopes: unsent scheduled
  items are the sender's future intent in an own-only panel, not a leak
  of cleared history, and no UI copy promises clear cancels them.
- media-summary counts respect the viewer's clear watermark.
- Prediction resolve is deliberately NOT clear-guarded (creator action,
  like polls close/delete); only voting is guarded. A creator who cleared
  their own view can still resolve for everyone else.
"""

import hashlib
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase33_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402
from app.models.event import EventResponse, GroupEvent  # noqa: E402
from app.models.message import Message  # noqa: E402
from app.models.prediction import Prediction, PredictionVote  # noqa: E402
from app.models.reminder import MessageReminder  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.verification import VerificationCode  # noqa: E402

create_tables()
client = TestClient(app)

FUTURE = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()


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


def _setup(tag, owner=False):
    a = _signup(f"p33{tag}_a")
    b = _signup(f"p33{tag}_b")
    cid = _conv([a, b])
    if owner:
        db = SessionLocal()
        try:
            m = (
                db.query(ConversationMember)
                .filter_by(conversation_id=cid, user_id=a)
                .first()
            )
            m.role = "owner"
            db.commit()
        finally:
            db.close()
    return a, b, cid, _headers(f"p33{tag}_a"), _headers(f"p33{tag}_b")


def _msg(cid, sender_id, content="hi", message_type="text", **kw):
    db = SessionLocal()
    try:
        m = Message(
            conversation_id=cid,
            sender_id=sender_id,
            content=content,
            message_type=message_type,
            **kw,
        )
        db.add(m)
        db.commit()
        return m.id
    finally:
        db.close()


def _clear(cid, h, scope=None):
    url = f"/api/conversations/{cid}/clear"
    if scope:
        url += f"?scope={scope}"
    r = client.post(url, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _event(cid, h, title="Party"):
    r = client.post(
        f"/api/conversations/{cid}/events",
        headers=h,
        json={"title": title, "event_date": FUTURE},
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _event_ids(cid, h):
    r = client.get(f"/api/conversations/{cid}/events", headers=h)
    assert r.status_code == 200, r.text
    return [e["id"] for e in r.json()["data"]]


def _prediction(cid, h, q="Who wins?"):
    r = client.post(
        "/api/predictions",
        headers=h,
        json={"conversation_id": cid, "question": q, "options": ["A", "B"]},
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _prediction_ids(cid, h):
    r = client.get(f"/api/predictions/by-conversation/{cid}", headers=h)
    assert r.status_code == 200, r.text
    return [p["id"] for p in r.json()["data"]]


def _pinned_ids(cid, h):
    r = client.get(f"/api/conversations/{cid}/pinned", headers=h)
    assert r.status_code == 200, r.text
    return [m["id"] for m in r.json()["data"]]


def _extras(cid, h):
    r = client.get(f"/api/conversations/{cid}/extras", headers=h)
    assert r.status_code == 200, r.text
    return r.json()["data"]


# ── 1. Events watermark ──────────────────────────────────────────────


def test_clear_hides_old_events_for_clearer_only_new_event_visible():
    a, b, cid, ha, hb = _setup("ev")
    old = _event(cid, ha)
    assert old["id"] in _event_ids(cid, hb)
    data = _clear(cid, hb)
    assert data["cleared_events_before_id"] >= old["id"]
    assert data["deleted_events"] == 0
    # Clearer no longer sees it; creator still does (per-user clear).
    assert old["id"] not in _event_ids(cid, hb)
    assert old["id"] in _event_ids(cid, ha)
    # Extras endpoint (chat flow) respects it too.
    assert old["id"] not in [e["id"] for e in _extras(cid, hb)["events"]]
    assert old["id"] in [e["id"] for e in _extras(cid, ha)["events"]]
    # Stale respond on cleared event is refused, not resurrected.
    rv = client.post(
        f"/api/events/{old['id']}/respond", headers=hb, json={"response": "going"}
    )
    assert rv.status_code == 404, rv.text
    # Other member can still respond.
    rv = client.post(
        f"/api/events/{old['id']}/respond", headers=ha, json={"response": "going"}
    )
    assert rv.status_code == 200, rv.text
    # New event after clear shows for everyone.
    new = _event(cid, ha, "New party")
    assert new["id"] in _event_ids(cid, hb)
    assert old["id"] not in _event_ids(cid, hb)


# ── 2+1+3. scope=all deletes events/predictions, unpins ─────────────


def test_clear_all_deletes_events_predictions_and_unpins():
    a, b, cid, ha, hb = _setup("all", owner=True)
    ev = _event(cid, ha)
    assert (
        client.post(
            f"/api/events/{ev['id']}/respond", headers=hb, json={"response": "going"}
        ).status_code
        == 200
    )
    pred = _prediction(cid, ha)
    assert (
        client.post(
            f"/api/predictions/{pred['id']}/vote", headers=hb, json={"option_index": 0}
        ).status_code
        == 200
    )
    mid = _msg(cid, a, "pin me")
    assert client.post(f"/api/messages/{mid}/pin", headers=ha).status_code == 200
    assert mid in _pinned_ids(cid, hb)

    # Non-owner scope=all refused before any mutation.
    r = client.post(f"/api/conversations/{cid}/clear?scope=all", headers=hb)
    assert r.status_code == 403, r.text
    assert ev["id"] in _event_ids(cid, ha)
    assert pred["id"] in _prediction_ids(cid, ha)
    assert mid in _pinned_ids(cid, ha)

    data = _clear(cid, ha, scope="all")
    assert data["deleted_events"] == 1
    assert data["deleted_predictions"] == 1
    assert data["unpinned_count"] == 1
    assert data["cleared_events_before_id"] >= ev["id"]
    assert data["cleared_predictions_before_id"] >= pred["id"]
    # Gone for everyone, responses/votes cascaded, pin down.
    assert _event_ids(cid, ha) == [] and _event_ids(cid, hb) == []
    assert _prediction_ids(cid, ha) == [] and _prediction_ids(cid, hb) == []
    assert _pinned_ids(cid, ha) == [] and _pinned_ids(cid, hb) == []
    assert _extras(cid, hb)["events"] == []
    assert _extras(cid, hb)["pinned"] == []
    db = SessionLocal()
    try:
        assert db.query(GroupEvent).filter_by(id=ev["id"]).first() is None
        assert db.query(EventResponse).filter_by(event_id=ev["id"]).count() == 0
        assert db.query(Prediction).filter_by(id=pred["id"]).first() is None
        assert db.query(PredictionVote).filter_by(prediction_id=pred["id"]).count() == 0
        m = db.query(Message).filter_by(id=mid).first()
        assert m.is_pinned is False and m.pinned_at is None
        assert m.is_deleted is True
    finally:
        db.close()


# ── 3. Predictions watermark + standings + vote guard ───────────────


def test_clear_hides_predictions_and_standings_vote_404_creator_can_resolve():
    a, b, cid, ha, hb = _setup("pred")
    resolved = _prediction(cid, ha, "Resolved one?")
    assert (
        client.post(
            f"/api/predictions/{resolved['id']}/vote",
            headers=hb,
            json={"option_index": 0},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/predictions/{resolved['id']}/resolve",
            headers=ha,
            json={"result_index": 0},
        ).status_code
        == 200
    )
    open_pred = _prediction(cid, ha, "Open one?")
    data = _clear(cid, hb)
    assert data["cleared_predictions_before_id"] >= open_pred["id"]
    assert data["deleted_predictions"] == 0
    # Clearer sees neither; creator still sees both.
    assert _prediction_ids(cid, hb) == []
    assert set(_prediction_ids(cid, ha)) == {resolved["id"], open_pred["id"]}
    # Standings exclude cleared predictions for the viewer only.
    sb = client.get(f"/api/predictions/by-conversation/{cid}/standings", headers=hb)
    assert sb.json()["data"] == {"standings": [], "resolved_count": 0}
    sa = client.get(f"/api/predictions/by-conversation/{cid}/standings", headers=ha)
    assert sa.json()["data"]["resolved_count"] == 1
    assert sa.json()["data"]["standings"][0]["user_id"] == b
    # Stale vote on cleared prediction refused, not resurrected.
    rv = client.post(
        f"/api/predictions/{open_pred['id']}/vote", headers=hb, json={"option_index": 1}
    )
    assert rv.status_code == 404, rv.text
    # Decision (documented in predictions.py): resolve is a creator action
    # like polls close/delete and is NOT clear-guarded — even after the
    # creator clears their own view, they can resolve for everyone else.
    _clear(cid, ha)
    rr = client.post(
        f"/api/predictions/{open_pred['id']}/resolve",
        headers=ha,
        json={"result_index": 1},
    )
    assert rr.status_code == 200, rr.text
    # New prediction after clear shows for everyone.
    new = _prediction(cid, ha, "Fresh?")
    assert new["id"] in _prediction_ids(cid, hb)
    assert open_pred["id"] not in _prediction_ids(cid, hb)


# ── 2. Pins watermark ────────────────────────────────────────────────


def test_clear_hides_pins_for_clearer_only_and_deleted_pins_for_all():
    a, b, cid, ha, hb = _setup("pin")
    mid = _msg(cid, a, "pinned old")
    gone = _msg(cid, a, "pinned deleted", is_deleted=True)
    for m in (mid, gone):
        assert client.post(f"/api/messages/{m}/pin", headers=ha).status_code == 200
    # Deleted pins never list, even before any clear.
    assert _pinned_ids(cid, ha) == [mid]
    assert [m["id"] for m in _extras(cid, ha)["pinned"]] == [mid]

    _clear(cid, hb)
    assert _pinned_ids(cid, hb) == []
    assert _extras(cid, hb)["pinned"] == []
    # Per-user clear does not unpin for others.
    assert _pinned_ids(cid, ha) == [mid]
    db = SessionLocal()
    try:
        assert db.query(Message).filter_by(id=mid).first().is_pinned is True
    finally:
        db.close()
    # Message pinned after the clear is visible to the clearer.
    new_mid = _msg(cid, a, "pinned new")
    assert client.post(f"/api/messages/{new_mid}/pin", headers=ha).status_code == 200
    assert _pinned_ids(cid, hb) == [new_mid]


# ── 4. Saved messages ────────────────────────────────────────────────


def _saved_ids(h):
    r = client.get("/api/saved-messages", headers=h)
    assert r.status_code == 200, r.text
    return [s["message_id"] for s in r.json()["data"]]


def test_clear_mine_deletes_only_clearers_saved_all_deletes_everyones():
    a, b, cid, ha, hb = _setup("saved", owner=True)
    other_cid = _conv([a, b])
    mid = _msg(cid, a, "save me")
    other_mid = _msg(other_cid, a, "save me elsewhere")
    for h in (ha, hb):
        assert client.post(f"/api/saved-messages/{mid}", headers=h).status_code == 200
    assert client.post(f"/api/saved-messages/{other_mid}", headers=ha).status_code == 200

    data = _clear(cid, hb)
    assert data["deleted_saved"] == 1
    assert _saved_ids(hb) == []
    # Other user's saved untouched; saved in other conversations untouched.
    assert set(_saved_ids(ha)) == {mid, other_mid}

    # Message saved after the clear works.
    new_mid = _msg(cid, a, "fresh")
    assert client.post(f"/api/saved-messages/{new_mid}", headers=hb).status_code == 200
    assert _saved_ids(hb) == [new_mid]

    # scope=all deletes every saved row referencing this chat's messages
    # (A's old save + B's post-clear save), still not other chats'.
    data = _clear(cid, ha, scope="all")
    assert data["deleted_saved"] == 2
    assert _saved_ids(ha) == [other_mid]
    assert _saved_ids(hb) == []


# ── 5. Reminders ─────────────────────────────────────────────────────


def _reminder(cid, h, message_id="omit"):
    payload = {
        "fire_at": FUTURE,
        "conversation_id": cid,
        "conv_title": "g",
        "sender_name": "Someone",
        "snippet": "hi",
    }
    if message_id != "omit":
        payload["message_id"] = message_id
    r = client.post("/api/reminders", headers=h, json=payload)
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def _reminder_ids(h):
    r = client.get("/api/reminders", headers=h)
    assert r.status_code == 200, r.text
    return [x["id"] for x in r.json()["data"]]


def test_clear_deletes_pending_reminders_fired_and_other_chats_stay():
    a, b, cid, ha, hb = _setup("rem", owner=True)
    other_cid = _conv([a, b])
    mid = _msg(cid, a, "remind me")
    b_msg_rem = _reminder(cid, hb, message_id=mid)
    # Conv-scoped pending reminder with message_id NULL still references
    # the cleared chat (snippet/title would fire) — deleted too.
    b_null_rem = _reminder(cid, hb)
    b_other_rem = _reminder(other_cid, hb)
    a_rem = _reminder(cid, ha, message_id=mid)
    fired_rem = _reminder(cid, hb, message_id=mid)
    db = SessionLocal()
    try:
        row = db.query(MessageReminder).filter_by(id=fired_rem).first()
        row.fired = True
        db.commit()
    finally:
        db.close()

    data = _clear(cid, hb)
    assert data["deleted_reminders"] == 2  # message + null-message rows
    assert _reminder_ids(hb) == [b_other_rem]
    assert _reminder_ids(ha) == [a_rem]  # other user untouched on mine

    data = _clear(cid, ha, scope="all")
    assert data["deleted_reminders"] == 1  # A's pending for this chat
    assert _reminder_ids(ha) == []
    assert _reminder_ids(hb) == [b_other_rem]  # other chat untouched
    db = SessionLocal()
    try:
        # Fired rows are history: never deleted by clear, either scope.
        assert db.query(MessageReminder).filter_by(id=fired_rem).first() is not None
        for gone in (b_msg_rem, b_null_rem, a_rem):
            assert db.query(MessageReminder).filter_by(id=gone).first() is None
    finally:
        db.close()


# ── 6. Scheduled survives ────────────────────────────────────────────


def _scheduled_ids(cid, h):
    r = client.get(f"/api/conversations/{cid}/scheduled", headers=h)
    assert r.status_code == 200, r.text
    return [s["id"] for s in r.json()["data"]]


def test_scheduled_messages_survive_clear_mine_and_all():
    """Decision: unsent scheduled = future intent, own-only panel, not a
    leak of cleared history; no UI copy promises clear cancels them."""
    a, b, cid, ha, hb = _setup("sched", owner=True)
    _msg(cid, a, "old")
    ids = {}
    for name, h in (("a", ha), ("b", hb)):
        r = client.post(
            f"/api/conversations/{cid}/scheduled",
            headers=h,
            json={"content": f"later from {name}", "scheduled_at": FUTURE},
        )
        assert r.status_code == 200, r.text
        ids[name] = r.json()["data"]["id"]

    _clear(cid, hb)  # mine
    assert _scheduled_ids(cid, hb) == [ids["b"]]
    assert _scheduled_ids(cid, ha) == [ids["a"]]

    _clear(cid, ha, scope="all")
    assert _scheduled_ids(cid, ha) == [ids["a"]]
    assert _scheduled_ids(cid, hb) == [ids["b"]]


# ── 7. Media summary ─────────────────────────────────────────────────


def test_media_summary_respects_clear_watermark():
    a, b, cid, ha, hb = _setup("media")
    _msg(cid, a, None, message_type="image")
    _msg(cid, a, None, message_type="file")
    _msg(cid, a, None, message_type="voice")
    _msg(cid, a, "see https://example.com")
    _msg(cid, a, "plain")

    def summary(h):
        r = client.get(f"/api/conversations/{cid}/media-summary", headers=h)
        assert r.status_code == 200, r.text
        return r.json()["data"]

    before = {"media": 1, "links": 1, "docs": 1, "voice": 1, "total_messages": 5}
    assert summary(hb) == before
    assert summary(ha) == before

    _clear(cid, hb)
    assert summary(hb) == {
        "media": 0,
        "links": 0,
        "docs": 0,
        "voice": 0,
        "total_messages": 0,
    }
    assert summary(ha) == before  # other member unaffected

    _msg(cid, a, None, message_type="image")
    after = summary(hb)
    assert after["media"] == 1 and after["total_messages"] == 1
