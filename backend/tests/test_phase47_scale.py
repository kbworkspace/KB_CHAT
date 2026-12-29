"""Phase 47 scale-ready: capped uploads, sanitized 500s, body limit,
per-user rate buckets, readiness probe, docs off in production."""

import asyncio
import io
import os
import sys
import tempfile

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase47_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import HTTPException, UploadFile  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app, _rate_limit_key  # noqa: E402
from app.auth.security import create_access_token  # noqa: E402
from app.utils.upload_limits import read_capped, read_capped_sync  # noqa: E402

client = TestClient(app, raise_server_exceptions=False)


def _upload(data: bytes):
    return UploadFile(filename="x.bin", file=io.BytesIO(data))


def test_read_capped_aborts_over_cap():
    try:
        asyncio.run(read_capped(_upload(b"x" * 3000), 1024))
        assert False, "expected 413"
    except HTTPException as e:
        assert e.status_code == 413


def test_read_capped_under_cap_ok():
    assert asyncio.run(read_capped(_upload(b"hello"), 1024)) == b"hello"
    assert read_capped_sync(_upload(b"hi"), 1024) == b"hi"
    try:
        read_capped_sync(_upload(b"x" * 3000), 1024)
        assert False
    except HTTPException as e:
        assert e.status_code == 413


def test_oversized_json_body_413():
    r = client.post("/api/auth/login", content=b"x" * (1024 * 1024 + 10),
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_rate_key_per_user_not_ip():
    class Req:
        headers = {"authorization": f"Bearer {create_access_token({'sub': '42'})}"}
        client = None
    assert _rate_limit_key(Req()) == "u:42"

    class Anon:
        headers = {}
        client = None
    assert _rate_limit_key(Anon()).startswith("ip:")


def test_health_and_ready():
    assert client.get("/api/health").status_code == 200
    r = client.get("/api/health/ready")
    assert r.status_code == 200
    assert r.json()["data"]["db"] is True


def test_security_headers_present():
    r = client.get("/api/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert "content-security-policy" in r.headers
