"""Phase 31.1: CSP must allow the exact OpenStreetMap embed origin.

Live/static location cards iframe https://www.openstreetmap.org/export/
embed.html. Without that origin in frame-src the browser shows
"This content is blocked" instead of map tiles.
"""

import os
import sys
import tempfile

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase311_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)


def _frame_src(csp: str) -> str:
    for directive in csp.split(";"):
        directive = directive.strip()
        if directive.startswith("frame-src "):
            return directive
    raise AssertionError(f"no frame-src directive in CSP: {csp}")


def test_csp_frame_src_allows_exact_osm_embed_origin():
    r = client.get("/api/health")
    assert r.status_code == 200, r.text
    csp = r.headers.get("content-security-policy", "")
    frame_src = _frame_src(csp)
    assert "https://www.openstreetmap.org" in frame_src.split()
    # Exact origin only — no wildcard that would widen the allowlist.
    assert "*.openstreetmap.org" not in frame_src
    assert "https://openstreetmap.org" not in frame_src.split()


def test_csp_keeps_existing_frame_protections():
    r = client.get("/api/health")
    csp = r.headers.get("content-security-policy", "")
    assert "frame-ancestors 'none'" in csp
    frame_src = _frame_src(csp)
    # Auth frames that sign-in depends on stay allowed.
    assert "https://accounts.google.com" in frame_src
    assert r.headers.get("x-frame-options") == "DENY"
