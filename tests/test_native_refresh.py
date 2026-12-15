"""OD-4 native refresh transport: login/signup return the refresh token in
the body for native-shell callers only, rotation returns the successor,
and web responses never leak the plaintext outside the HttpOnly cookie.
"""

import hashlib
import os
import sys
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.database.connection import SessionLocal, create_tables
from app.models.user import User
from app.models.verification import VerificationCode
from app.main import app

create_tables()
client = TestClient(app)
NATIVE = {"X-Client-Platform": "native"}


def _unique(prefix):
    return f"{prefix}{str(int(time.time() * 1000))[-6:]}{os.getpid() % 1000}"


def _signup(username, email, headers=None):
    r = client.post(
        "/api/auth/signup",
        headers=headers or {},
        json={
            "username": username,
            "email": email,
            "display_name": username,
            "password": "password123",
            "confirm_password": "password123",
        },
    )
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        db.query(User).filter_by(email=email.lower()).first().email_verified = True
        db.commit()
    finally:
        db.close()
    return r.json()["data"]


def _login(username, headers=None):
    jar = TestClient(app)
    r = jar.post(
        "/api/auth/login",
        headers=headers or {},
        json={"identifier": username, "password": "password123"},
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    if "access_token" not in data:
        assert data.get("login_step") == "verify_code", data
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
        r = jar.post(
            "/api/auth/verify-login",
            headers=headers or {},
            json={"email": email, "code": "123456"},
        )
        assert r.status_code == 200, r.text
        data = r.json()["data"]
    return data, jar


def test_native_signup_returns_refresh_token_in_body():
    u, e = _unique("nat"), f"{_unique('nat')}@ex.com"
    data = _signup(u, e, headers=NATIVE)
    assert data["access_token"]
    assert data.get("refresh_token")


def test_web_signup_never_returns_refresh_token_in_body():
    u, e = _unique("web"), f"{_unique('web')}@ex.com"
    data = _signup(u, e)
    assert data["access_token"]
    assert "refresh_token" not in data


def test_native_login_and_body_refresh_rotation_chain():
    u, e = _unique("natl"), f"{_unique('natl')}@ex.com"
    _signup(u, e)

    # Native login returns the plaintext refresh token in the body.
    data, _jar = _login(u, headers=NATIVE)
    first = data.get("refresh_token")
    assert first

    # Fresh client (no cookie jar) simulates an app restart: body-only
    # refresh must succeed and return the rotated successor.
    fresh = TestClient(app)
    r = fresh.post("/api/auth/refresh", json={"refresh_token": first})
    assert r.status_code == 200, r.text
    second = r.json()["data"]["refresh_token"]
    assert second and second != first

    # The successor chains: a second restart-style refresh also works.
    fresh2 = TestClient(app)
    r2 = fresh2.post("/api/auth/refresh", json={"refresh_token": second})
    assert r2.status_code == 200, r2.text
    assert r2.json()["data"]["access_token"]


def test_web_login_body_has_no_refresh_token_but_cookie_works():
    u, e = _unique("webl"), f"{_unique('webl')}@ex.com"
    _signup(u, e)
    data, jar = _login(u)
    assert "refresh_token" not in data
    assert jar.cookies.get("kb_refresh")
    r = jar.post("/api/auth/refresh")
    assert r.status_code == 200, r.text
    # Cookie-transport rotation must not leak the successor in the body.
    assert "refresh_token" not in r.json()["data"]
