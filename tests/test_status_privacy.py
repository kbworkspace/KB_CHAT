"""Status audience privacy: ``allowed_user_ids`` is owner-only.

``statuses_to_dict`` (backend/app/api/status.py) is the single serializer
for /api/status/feed, /api/status/my and create responses. It used to emit
the full selected audience on every row, so any viewer allowed to see a
"selected" status learned every other pick's user id. The audience list
must only reach the poster; the frontend never reads it for other people's
statuses (it only sends ``allowed_ids`` at creation time).

Companion to test_api.py::test_status_privacy_matrix (who can *see* a
status); this file locks what a permitted viewer can *learn* from the
payload. Self-contained per the newer suites' convention (unique users,
no global counts), so shared-DB accumulation cannot affect it.
"""

import hashlib
import json
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.main import app
from app.database.connection import SessionLocal, create_tables
from app.models.user import User
from app.models.verification import VerificationCode

create_tables()
client = TestClient(app)


def _tag():
    return uuid.uuid4().hex[:10]


def _mark_verified(email):
    db = SessionLocal()
    try:
        u = db.query(User).filter_by(email=email.lower()).first()
        if u is not None and not u.email_verified:
            u.email_verified = True
            db.commit()
    finally:
        db.close()


def _login(username, password="password123"):
    """Password login through the every-sign-in code step (test_api.py pattern)."""
    r = client.post(
        "/api/auth/login", json={"identifier": username, "password": password}
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    if "access_token" in data:  # fail-open: no mail backend
        token = data["access_token"]
    else:
        assert data.get("login_step") == "verify_code", data
        email = data["email"]
        db = SessionLocal()
        try:
            user = db.query(User).filter_by(email=email).first()
            assert user is not None
            # Stale rows from earlier runs share the fixed test code hash.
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
        r2 = client.post(
            "/api/auth/verify-login", json={"email": email, "code": "123456"}
        )
        assert r2.status_code == 200, r2.text
        token = r2.json()["data"]["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _make_user(prefix):
    t = _tag()
    username = f"{prefix}{t}"
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": f"{username}@ex.com",
            "display_name": username.upper(),
            "password": "password123",
            "confirm_password": "password123",
        },
    )
    assert r.status_code == 200, r.text
    _mark_verified(f"{username}@ex.com")
    headers = _login(username)
    user_id = client.get("/api/auth/me", headers=headers).json()["data"]["id"]
    return headers, user_id


def test_selected_status_audience_not_leaked_to_viewers():
    ha, id_a = _make_user("sa")
    hb, id_b = _make_user("sb")
    hc, id_c = _make_user("sc")

    content = f"aud-{_tag()}"
    audience = [id_b, id_c]
    r = client.post(
        "/api/status",
        data={
            "content": content,
            "media_type": "text",
            "privacy": "selected",
            "allowed_ids": json.dumps(audience),
        },
        headers=ha,
    )
    assert r.status_code == 200, r.text
    # The poster sees their own audience in the create response...
    assert r.json()["data"]["allowed_user_ids"] == audience

    def feed_entry(headers, *buckets):
        d = client.get("/api/status/feed", headers=headers).json()["data"]
        for bucket in buckets:
            for entry in d[bucket]:
                if entry["content"] == content:
                    return entry
        return None

    # ...and in their own feed / /my payloads.
    own = feed_entry(ha, "my_status")
    assert own is not None
    assert own["allowed_user_ids"] == audience
    mine = client.get("/api/status/my", headers=ha).json()["data"]
    mine_entry = next((x for x in mine if x["content"] == content), None)
    assert mine_entry is not None
    assert mine_entry["allowed_user_ids"] == audience

    # Allowed viewers can see the status itself, but the payload must not
    # reveal who else was picked.
    for label, headers in (("B", hb), ("C", hc)):
        entry = feed_entry(headers, "recent", "viewed")
        assert entry is not None, f"viewer {label} should see the selected status"
        assert entry["allowed_user_ids"] == [], (
            f"viewer {label} learned the selected audience: {entry['allowed_user_ids']}"
        )


# ---------------------------------------------------------------------------
# Round 2: view_count owner-only, media_type whitelist on /with-media, and
# GET /{id}/viewers dedupe + expiry. Same rationale as above: what a
# permitted viewer can *learn* must not exceed what the UI shows them
# (frontend renders view_count only for own statuses).
# ---------------------------------------------------------------------------


def test_view_count_owner_only():
    ha, id_a = _make_user("va")
    hb, id_b = _make_user("vb")

    content = f"vc-{_tag()}"
    r = client.post(
        "/api/status",
        data={
            "content": content,
            "media_type": "text",
            "privacy": "selected",
            "allowed_ids": json.dumps([id_b]),
        },
        headers=ha,
    )
    assert r.status_code == 200, r.text
    created = r.json()["data"]
    sid = created["id"]
    # Owner sees the real count (0 before anyone views).
    assert created["view_count"] == 0

    assert client.post(f"/api/status/{sid}/view", headers=hb).status_code == 200

    def feed_entry(headers, *buckets):
        d = client.get("/api/status/feed", headers=headers).json()["data"]
        for bucket in buckets:
            for entry in d[bucket]:
                if entry["id"] == sid:
                    return entry
        return None

    # The permitted viewer can see + has viewed the status, but must not
    # learn the total view count.
    entry_b = feed_entry(hb, "recent", "viewed")
    assert entry_b is not None
    assert entry_b["viewed"] is True
    assert entry_b["view_count"] == 0, (
        f"non-owner learned view_count: {entry_b['view_count']}"
    )

    # Owner payloads unchanged: real count in feed and /my.
    own = feed_entry(ha, "my_status")
    assert own is not None
    assert own["view_count"] == 1
    mine = client.get("/api/status/my", headers=ha).json()["data"]
    mine_entry = next((x for x in mine if x["id"] == sid), None)
    assert mine_entry is not None
    assert mine_entry["view_count"] == 1


def test_with_media_media_type_whitelisted():
    ha, _id_a = _make_user("wm")

    def post_media(mt, filename, blob, ctype):
        return client.post(
            "/api/status/with-media",
            data={"media_type": mt, "caption": f"cap-{_tag()}"},
            files={"file": (filename, blob, ctype)},
            headers=ha,
        )

    # Raw caller-supplied media_type must never be stored (create_status
    # coerces unknown values to "text"; /with-media now does the same).
    r = post_media("bogus-type", "pic.jpg", b"\xff\xd8\xffx", "image/jpeg")
    assert r.status_code == 200, r.text
    assert r.json()["data"]["media_type"] == "text"

    # Legitimate types pass through unchanged, including "audio" (this
    # endpoint + frontend voice-note flow explicitly support it).
    r = post_media("image", "pic.jpg", b"\xff\xd8\xffx", "image/jpeg")
    assert r.status_code == 200, r.text
    assert r.json()["data"]["media_type"] == "image"

    r = post_media("audio", "note.mp3", b"fake-mp3", "audio/mpeg")
    assert r.status_code == 200, r.text
    assert r.json()["data"]["media_type"] == "audio"


def test_viewers_dedupes_and_hides_expired():
    from app.models.status import Status, StatusViewer

    ha, id_a = _make_user("vd")
    hb, id_b = _make_user("ve")

    content = f"vw-{_tag()}"
    r = client.post(
        "/api/status",
        data={
            "content": content,
            "media_type": "text",
            "privacy": "selected",
            "allowed_ids": json.dumps([id_b]),
        },
        headers=ha,
    )
    assert r.status_code == 200, r.text
    sid = r.json()["data"]["id"]

    # Duplicate viewer rows (race/legacy): only the latest per viewer wins,
    # matching statuses_to_dict's dedupe rule.
    latest = datetime.now(timezone.utc).replace(microsecond=0)
    older = latest - timedelta(hours=2)
    db = SessionLocal()
    try:
        db.add(StatusViewer(status_id=sid, viewer_id=id_b, viewed_at=older))
        db.add(StatusViewer(status_id=sid, viewer_id=id_b, viewed_at=latest))
        db.commit()
    finally:
        db.close()

    r = client.get(f"/api/status/{sid}/viewers", headers=ha)
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert len(data) == 1, data
    assert data[0]["viewer_id"] == id_b

    def _parse(ts):
        d = datetime.fromisoformat(ts)
        return (
            d.replace(tzinfo=timezone.utc)
            if d.tzinfo is None
            else d.astimezone(timezone.utc)
        )

    assert _parse(data[0]["viewed_at"]) == latest

    # Non-owner still gets no viewer list at all.
    assert client.get(f"/api/status/{sid}/viewers", headers=hb).status_code == 403

    # Expired status: viewer list is gone (404, like view/feed expiry).
    db = SessionLocal()
    try:
        s = db.query(Status).filter_by(id=sid).first()
        assert s is not None
        s.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        db.commit()
    finally:
        db.close()
    assert client.get(f"/api/status/{sid}/viewers", headers=ha).status_code == 404


# ---------------------------------------------------------------------------
# Round 3: GET /{id}/viewers must batch the viewer-profile lookup (was one
# User query per viewer — an N+1 unbounded by viewer count), and
# POST /{id}/view must leave NO StatusViewer row behind when it rejects a
# probe (unauthorized or expired). test_api.py's
# test_status_view_enforces_privacy asserts the 404s but never checks the
# DB, and does not cover the expired case at all.
# ---------------------------------------------------------------------------


def test_viewers_endpoint_batches_profile_lookups():
    from sqlalchemy import event

    from app.database.connection import engine
    from app.models.status import StatusViewer

    ha, id_a = _make_user("vb")
    viewer_ids = []
    for i in range(8):
        _h, vid = _make_user(f"vv{i}")
        viewer_ids.append(vid)

    content = f"vbat-{_tag()}"
    r = client.post(
        "/api/status",
        data={
            "content": content,
            "media_type": "text",
            "privacy": "selected",
            "allowed_ids": json.dumps(viewer_ids),
        },
        headers=ha,
    )
    assert r.status_code == 200, r.text
    sid = r.json()["data"]["id"]

    db = SessionLocal()
    try:
        for vid in viewer_ids:
            db.add(StatusViewer(status_id=sid, viewer_id=vid))
        db.commit()
    finally:
        db.close()

    counter = {"n": 0}

    def _count(conn, cursor, statement, params, ctx, xm):
        counter["n"] += 1

    event.listen(engine, "before_cursor_execute", _count)
    try:
        r = client.get(f"/api/status/{sid}/viewers", headers=ha)
    finally:
        event.remove(engine, "before_cursor_execute", _count)
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert len(data) == 8, data
    assert {v["viewer_id"] for v in data} == set(viewer_ids)
    # Shape preserved: every deduped viewer carries a resolved profile.
    assert all(v["username"] and v["display_name"] for v in data)
    # Flat regardless of viewer count: auth(1) + status(1) + viewers(1) +
    # batched profiles(1). The old per-viewer loop cost 8 more.
    assert counter["n"] <= 6, f"/viewers issued {counter['n']} queries (N+1 back?)"


def test_view_status_no_row_for_unauthorized_or_expired():
    from app.models.status import Status, StatusViewer

    ha, id_a = _make_user("vp")
    hb, id_b = _make_user("vq")
    hc, id_c = _make_user("vr")

    def mk(privacy, allowed=None):
        data = {"content": f"vnp-{_tag()}", "media_type": "text", "privacy": privacy}
        if allowed:
            data["allowed_ids"] = json.dumps(allowed)
        r = client.post("/api/status", data=data, headers=ha)
        assert r.status_code == 200, r.text
        return r.json()["data"]["id"]

    def rows(sid, viewer_id):
        db = SessionLocal()
        try:
            return (
                db.query(StatusViewer)
                .filter_by(status_id=sid, viewer_id=viewer_id)
                .count()
            )
        finally:
            db.close()

    # Stranger (no shared conversation) probing a contacts status: 404 and
    # no phantom viewer row for the prober.
    sid_contacts = mk("contacts")
    assert (
        client.post(f"/api/status/{sid_contacts}/view", headers=hc).status_code == 404
    )
    assert rows(sid_contacts, id_c) == 0

    # "nobody" status probed by anyone but the owner: 404, no row.
    sid_nobody = mk("nobody")
    assert client.post(f"/api/status/{sid_nobody}/view", headers=hb).status_code == 404
    assert rows(sid_nobody, id_b) == 0

    # Selected status probed by a non-picked user: 404, no row.
    sid_selected = mk("selected", [id_b])
    assert (
        client.post(f"/api/status/{sid_selected}/view", headers=hc).status_code == 404
    )
    assert rows(sid_selected, id_c) == 0

    # Expired status probed by a *permitted* viewer: still 404, no row.
    sid_expired = mk("selected", [id_b])
    db = SessionLocal()
    try:
        s = db.query(Status).filter_by(id=sid_expired).first()
        assert s is not None
        s.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        db.commit()
    finally:
        db.close()
    assert client.post(f"/api/status/{sid_expired}/view", headers=hb).status_code == 404
    assert rows(sid_expired, id_b) == 0

    # Positive control: permitted view succeeds and records exactly one row
    # (repeat view stays idempotent).
    assert (
        client.post(f"/api/status/{sid_selected}/view", headers=hb).status_code == 200
    )
    assert rows(sid_selected, id_b) == 1
    assert (
        client.post(f"/api/status/{sid_selected}/view", headers=hb).status_code == 200
    )
    assert rows(sid_selected, id_b) == 1
