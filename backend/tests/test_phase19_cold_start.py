"""Phase 19 track B: cold-start startup/health.

- /api/health must stay DB-free and fast (it is what a waking instance
  answers first; settings/env only).
- Lifespan must not block serving on the DB pool warmup / email status
  check: both run in a background thread now, so shell + health serve
  while the pool warms. Proven by making the DB ping sleep 2s and
  asserting startup + health still return well under that.

Self-contained DB setup like test_phase18_communities.py: temp SQLite
unless a harness already configured DATABASE_URL.
"""

import os
import sys
import tempfile
import time

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase19_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
os.environ.setdefault("REINDEX_ON_BOOT", "false")
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app, health  # noqa: E402


def test_health_is_db_free_and_fast():
    import inspect

    src = inspect.getsource(health)
    for forbidden in ("Session", "engine", "connect", "query", "SELECT"):
        assert forbidden not in src, f"health() must not touch the DB ({forbidden})"
    t = time.perf_counter()
    body = health()
    assert (time.perf_counter() - t) < 0.05
    assert body["success"] is True
    assert body["data"]["status"] == "ok"
    assert body["data"]["service"] == "Kronizen API"
    assert body["data"]["version"]


def test_health_endpoint_get_and_head():
    with TestClient(app) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["data"]["status"] == "ok"
        assert client.head("/api/health").status_code == 200


def test_lifespan_does_not_block_on_slow_db_warmup(monkeypatch):
    import app.database.connection as connection

    class SlowEngine:
        def connect(self):
            time.sleep(2)
            raise RuntimeError("slow cold DB")

    monkeypatch.setattr(connection, "engine", SlowEngine())
    t = time.perf_counter()
    with TestClient(app) as client:
        startup = time.perf_counter() - t
        assert startup < 1.0, f"lifespan blocked serving for {startup:.2f}s"
        r = client.get("/api/health")
        assert r.status_code == 200
