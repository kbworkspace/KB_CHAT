"""Phase 36: media functions backend.

- Upload never returns a null URL (local file route fallback) — a null
  URL left clients guessing and own images rendering "didn't load".
- GET /api/uploads/file/{name}: local file missing (ephemeral Render fs)
  but attachment row has a Cloudinary URL -> 307 redirect there.
- POST /api/ai/describe-image: membership-gated, view-once refused,
  honest 502 when the model cannot see the image.
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.api import uploads as uploads_api  # noqa: E402


class _Att:
    cloudinary_url = "https://res.cloudinary.com/demo/image/upload/x.jpg"


class _Query:
    def filter(self, *a):
        return self

    def first(self):
        return _Att()


class _DB:
    def query(self, *a):
        return _Query()


def test_get_file_redirects_to_cloudinary_when_local_missing():
    resp = asyncio.run(
        uploads_api.get_file("definitely-missing-phase36.jpg", db=_DB())
    )
    assert resp.status_code == 307
    assert resp.headers["location"] == _Att.cloudinary_url


def test_upload_url_never_null_source_contract():
    src = open(os.path.join(os.path.dirname(__file__), "..", "app", "api", "uploads.py")).read()
    assert 'return_url = cloudinary_url or f"/api/uploads/file/{stored}"' in src
    assert "return_url = cloudinary_url or None" not in src


def test_describe_image_guards_source_contract():
    src = open(os.path.join(os.path.dirname(__file__), "..", "app", "api", "ai.py")).read()
    assert '"/describe-image"' in src
    assert "Not a member of this chat" in src
    assert "View-once media cannot be sent to AI" in src
    assert "could not view this image" in src
