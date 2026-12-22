"""Phase 20 AI section: streaming tokens, regenerate/edit without
duplicating history, pin/rename, honest status/transcription.

Self-contained temp SQLite like the Phase 18/19 suites.
"""

import asyncio
import os
import sys
import tempfile

if "DATABASE_URL" not in os.environ:
    _dir = tempfile.mkdtemp(prefix="kb_phase20_db_")
    os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/test.db"
os.environ.setdefault("REINDEX_ON_BOOT", "false")
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")
# Force help-guide mode regardless of the host environment.
os.environ["AI_PROVIDER"] = "mock"
os.environ["AI_API_KEY"] = ""

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


def _signup(client, username):
    r = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": "phase20-pass-123",
            "confirm_password": "phase20-pass-123",
            "display_name": username.title(),
        },
    )
    assert r.status_code in (200, 201), r.text
    data = r.json()["data"]
    token = data.get("access_token") or data.get("token")
    assert token, data
    return {"Authorization": f"Bearer {token}"}


def test_agent_stream_emits_tokens_then_final():
    from app.ai.agent.core import AgentState, ServiceAgent

    class FakeProvider:
        async def chat_stream(self, messages, context=None):
            for chunk in ("Hello ", "from ", "tokens"):
                yield chunk

    async def collect():
        agent = ServiceAgent(provider=FakeProvider())
        return [ev async for ev in agent.stream("hi", AgentState())]

    events = asyncio.run(collect())
    assert [e["type"] for e in events] == ["token", "token", "token", "final"]
    assert events[-1]["content"] == "Hello from tokens"


def test_agent_stream_partial_error_keeps_partial():
    from app.ai.agent.core import AgentState, ServiceAgent

    class FlakyProvider:
        async def chat_stream(self, messages, context=None):
            yield "partial "
            raise RuntimeError("upstream died")

    async def collect():
        agent = ServiceAgent(provider=FlakyProvider())
        return [ev async for ev in agent.stream("hi", AgentState())]

    events = asyncio.run(collect())
    assert events[-1] == {"type": "error", "content": "partial ", "partial": True}


def test_status_honest_in_help_guide_mode():
    with TestClient(app) as client:
        r = client.get("/api/ai/status")
        assert r.status_code == 200
        data = r.json()["data"]
        assert data["live"] is False
        assert data["provider"] == "help-guide"
        assert data["capabilities"]["image_understanding"] is False
        assert data["capabilities"]["transcription"] is False
        assert data["capabilities"]["streaming"] is False


def test_status_info_named_preset_uses_its_own_key(monkeypatch):
    from app.ai import provider as prov

    monkeypatch.setattr(prov.settings, "AI_PROVIDER", "groq")
    monkeypatch.setattr(prov.settings, "AI_API_KEY", "")
    monkeypatch.setattr(prov.settings, "GROQ_API_KEY", "test-key")
    info = prov.ai_status_info()
    assert info["live"] is True and info["provider"] == "groq"
    assert prov.transcription_target()["model"] == "whisper-large-v3-turbo"
    monkeypatch.setattr(prov.settings, "GROQ_API_KEY", "")
    assert prov.ai_status_info()["live"] is False
    assert prov.transcription_target() is None


def test_transcribe_unconfigured_is_503_not_fake_text():
    with TestClient(app) as client:
        headers = _signup(client, "phase20transcribe")
        r = client.post(
            "/api/ai/transcribe",
            headers=headers,
            files={"file": ("note.mp3", b"fake-audio", "audio/mpeg")},
        )
        assert r.status_code == 503
        assert "not configured" in r.text


def test_regenerate_edit_pin_rename_flow():
    with TestClient(app) as client:
        headers = _signup(client, "phase20flow")
        r = client.post(
            "/api/ai/agent/chat", headers=headers, json={"message": "How do polls work?"}
        )
        assert r.status_code == 200, r.text
        conv_id = r.json()["data"]["conversation_id"]

        # Regenerate: no duplicate user row, still one pair.
        r = client.post(
            "/api/ai/agent/chat",
            headers=headers,
            json={"message": "", "conversation_id": conv_id, "mode": "regenerate"},
        )
        assert r.status_code == 200, r.text
        hist = client.get(
            f"/api/ai/agent/conversations/{conv_id}/messages", headers=headers
        ).json()["data"]
        rows = hist["messages"] if isinstance(hist, dict) else hist
        assert [m["role"] for m in rows] == ["user", "assistant"]

        # Edit: user text replaced, answer regenerated, still one pair.
        r = client.post(
            "/api/ai/agent/chat",
            headers=headers,
            json={
                "message": "How do video calls work?",
                "conversation_id": conv_id,
                "mode": "edit",
            },
        )
        assert r.status_code == 200, r.text
        hist = client.get(
            f"/api/ai/agent/conversations/{conv_id}/messages", headers=headers
        ).json()["data"]
        rows = hist["messages"] if isinstance(hist, dict) else hist
        assert [m["role"] for m in rows] == ["user", "assistant"]
        assert rows[0]["content"] == "How do video calls work?"

        # Pin + rename, pinned sorts first.
        r = client.post(
            "/api/ai/agent/chat", headers=headers, json={"message": "Keyboard shortcuts"}
        )
        other_id = r.json()["data"]["conversation_id"]
        assert other_id != conv_id
        r = client.patch(
            f"/api/ai/agent/conversations/{conv_id}",
            headers=headers,
            json={"title": "My pinned chat", "pinned": True},
        )
        assert r.status_code == 200, r.text
        assert r.json()["data"]["pinned"] is True
        assert r.json()["data"]["title"] == "My pinned chat"
        listing = client.get("/api/ai/agent/conversations", headers=headers).json()["data"]
        convs = listing["conversations"] if isinstance(listing, dict) else listing
        assert convs[0]["id"] == conv_id and convs[0]["pinned"] is True

        # Another user cannot patch/regenerate it.
        other = _signup(client, "phase20other")
        assert client.patch(
            f"/api/ai/agent/conversations/{conv_id}",
            headers=other,
            json={"pinned": False},
        ).status_code == 404
        assert client.post(
            "/api/ai/agent/chat",
            headers=other,
            json={"message": "", "conversation_id": conv_id, "mode": "regenerate"},
        ).status_code == 404

        # Invalid mode / empty edit rejected.
        assert client.post(
            "/api/ai/agent/chat",
            headers=headers,
            json={"message": "x", "mode": "bogus"},
        ).status_code == 422
        assert client.post(
            "/api/ai/agent/chat",
            headers=headers,
            json={"message": "  ", "conversation_id": conv_id, "mode": "edit"},
        ).status_code == 422


def test_ai_rate_limit_registered():
    from app.main import _RATE_LIMITS as RATE_LIMITS

    assert any(prefix == "/api/ai" for prefix, _, _ in RATE_LIMITS)
