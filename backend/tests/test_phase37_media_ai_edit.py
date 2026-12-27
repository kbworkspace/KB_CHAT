"""Phase 37: Ask AI position/failure, download endpoint, Edit with AI.

- Vision receives image bytes as base64 (server-fetched + validated),
  never a URL for the provider to fetch; help-guide fallback no longer
  crashes on list content (the raw "Request failed with status…" 500).
- GET /api/uploads/download/{id}: auth/membership/view-once gated,
  Content-Disposition: attachment.
- POST /api/ai/edit-image: gated, rate-limited, honest AI recreation.
"""

import asyncio
import base64
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.ai import provider as provider_mod  # noqa: E402
from app.api import ai as ai_api  # noqa: E402
from app.api import uploads as uploads_api  # noqa: E402
from app.database.config import settings  # noqa: E402

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


class _Msg:
    id = 7
    conversation_id = 3
    is_deleted = False
    view_once = False


class _Att:
    id = 11
    message_id = 7
    filename = "phase37.jpg"
    original_filename = "my photo.jpg"
    mime_type = "image/jpeg"
    cloudinary_url = None
    file_path = "phase37.jpg"


class _User:
    id = 5


class _Query:
    def __init__(self, result):
        self._result = result

    def filter(self, *a):
        return self

    def filter_by(self, **kw):
        return self

    def first(self):
        return self._result

    def all(self):
        return [self._result] if self._result is not None else []


class _DB:
    def __init__(self, msg=None, att=None, member=True):
        self.msg = msg if msg is not None else _Msg()
        self.att = att if att is not None else _Att()
        self.member = object() if member else None

    def query(self, model):
        name = model.__name__
        if name == "Message":
            return _Query(self.msg)
        if name == "Attachment":
            return _Query(self.att)
        return _Query(self.member)


@pytest.fixture()
def upload_dir(tmp_path, monkeypatch):
    (tmp_path / "phase37.jpg").write_bytes(JPEG)
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    monkeypatch.setattr(uploads_api, "UPLOAD_DIR", str(tmp_path))
    return tmp_path


def test_service_provider_vision_parts_no_crash():
    reply = asyncio.run(
        provider_mod.ServiceProvider().chat(
            [{"role": "user", "content": [
                {"type": "text", "text": "Describe"},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,x"}},
            ]}]
        )
    )
    assert "can't view images" in reply


def test_sniff_image_mime():
    assert ai_api._sniff_image_mime(JPEG) == "image/jpeg"
    assert ai_api._sniff_image_mime(b"\x89PNG\r\n\x1a\nrest") == "image/png"
    assert ai_api._sniff_image_mime(b"RIFF\x00\x00\x00\x00WEBP") == "image/webp"
    assert ai_api._sniff_image_mime(b"not an image") is None


def test_load_message_image_bytes_and_gates(upload_dir):
    _msg, _att, mime, data = asyncio.run(
        ai_api._load_message_image(_DB(), _User(), 7)
    )
    assert mime == "image/jpeg" and data == JPEG

    with pytest.raises(HTTPException) as e:
        asyncio.run(ai_api._load_message_image(_DB(member=False), _User(), 7))
    assert e.value.status_code == 403

    vo = _Msg()
    vo.view_once = True
    with pytest.raises(HTTPException) as e:
        asyncio.run(ai_api._load_message_image(_DB(msg=vo), _User(), 7))
    assert e.value.status_code == 403
    assert "View-once" in e.value.detail


def test_ask_vision_sends_base64_not_url(monkeypatch):
    seen = {}

    class _Vision:
        model = "fake-vision"

        async def chat(self, messages):
            seen["content"] = messages[0]["content"]
            return "A white KB crown logo on black."

    monkeypatch.setattr(ai_api, "_vision_providers", lambda: [_Vision()])
    text = asyncio.run(ai_api._ask_vision("Describe", "image/jpeg", JPEG))
    assert "crown" in text
    part = seen["content"][1]
    assert part["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert base64.b64decode(part["image_url"]["url"].split(",", 1)[1]) == JPEG


def test_ask_vision_honest_when_unconfigured(monkeypatch):
    monkeypatch.setattr(ai_api, "_vision_providers", lambda: [])
    with pytest.raises(HTTPException) as e:
        asyncio.run(ai_api._ask_vision("Describe", "image/jpeg", JPEG))
    assert e.value.status_code == 503
    assert "not configured" in e.value.detail


def test_download_headers_and_gates(upload_dir):
    resp = asyncio.run(uploads_api.download_attachment(11, db=_DB(), current_user=_User()))
    assert resp.status_code == 200
    disp = resp.headers["content-disposition"]
    assert disp.startswith("attachment;")
    assert "my_photo.jpg" in disp
    assert resp.headers["x-content-type-options"] == "nosniff"

    with pytest.raises(HTTPException) as e:
        asyncio.run(
            uploads_api.download_attachment(11, db=_DB(member=False), current_user=_User())
        )
    assert e.value.status_code == 403

    vo = _Msg()
    vo.view_once = True
    with pytest.raises(HTTPException) as e:
        asyncio.run(
            uploads_api.download_attachment(11, db=_DB(msg=vo), current_user=_User())
        )
    assert e.value.status_code == 403


def test_edit_image_recreation_labelled_and_gated(upload_dir, monkeypatch):
    async def fake_vision(question, mime, data):
        return "a white crown logo on a black background"

    async def fake_generate(model, prompt, w, h, seed):
        assert "crown logo" in prompt
        assert "cartoon" in prompt
        return "https://image.pollinations.ai/prompt/x", "flux", False, None

    monkeypatch.setattr(ai_api, "_ask_vision", fake_vision)
    monkeypatch.setattr("app.ai.images.generate_image", fake_generate)
    ai_api._ai_edit_hits.clear()
    out = asyncio.run(
        ai_api.ai_edit_image(
            ai_api.AIEditImageRequest(message_id=7, mode="restyle", preset="cartoon"),
            db=_DB(),
            current_user=_User(),
        )
    )
    data = out["data"]
    assert data["image_url"].startswith("https://")
    assert data["description_used"] is True
    assert "AI recreation" in data["label"]

    with pytest.raises(HTTPException) as e:
        asyncio.run(
            ai_api.ai_edit_image(
                ai_api.AIEditImageRequest(message_id=7, mode="bogus"),
                db=_DB(),
                current_user=_User(),
            )
        )
    assert e.value.status_code == 400


def test_edit_rate_limit():
    ai_api._ai_edit_hits.clear()
    assert all(ai_api._ai_edit_rate_ok(99) for _ in range(10))
    assert ai_api._ai_edit_rate_ok(99) is False
    ai_api._ai_edit_hits.clear()
