"""Phase 37.3: Ask Kronizen AI vision fallback chain.

Live: nav/Details passed, but Ask AI still could not view kb.jpg
(240x240 JPEG, 7.5 KB — payload size/format were never the problem).
Root causes: (1) the candidate chain was OpenRouter-or-default +
default, and the defaults (Groq gpt-oss-120b / Ollama gpt-oss:120b)
are text-only, so with no OPENROUTER_API_KEY no candidate could see;
(2) provider.chat() swallowed every upstream error into help-guide
text, hiding auth/rate-limit/model errors from the caller.
"""

import asyncio
import base64
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.ai import provider as provider_mod  # noqa: E402
from app.ai.provider import (  # noqa: E402
    OpenAICompatibleProvider,
    ProviderHTTPError,
    VisionError,
    vision_candidates,
)
from app.api import ai as ai_api  # noqa: E402
from app.database.config import settings  # noqa: E402

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


class _FakeVision:
    def __init__(self, name, model, outcomes):
        self.provider_name = name
        self.model = model
        self.outcomes = list(outcomes)
        self.calls = 0

    async def chat_vision(self, question, mime, data, timeout_s=25):
        self.calls += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _ask(monkeypatch, providers):
    monkeypatch.setattr(ai_api, "_vision_providers", lambda: providers)
    return asyncio.run(ai_api._ask_vision("Describe", "image/jpeg", JPEG))


def test_fallback_to_next_model_on_failure(monkeypatch):
    bad = _FakeVision("groq", "scout", [VisionError("model_unavailable", 404)])
    good = _FakeVision("openrouter", "omni:free", ["A white KB crown logo."])
    assert _ask(monkeypatch, [bad, good]) == "A white KB crown logo."
    assert bad.calls == 1 and good.calls == 1


def test_transient_failure_retried_once(monkeypatch):
    flaky = _FakeVision(
        "groq", "scout", [VisionError("rate_limited", 429), "Recovered answer."]
    )
    assert _ask(monkeypatch, [flaky]) == "Recovered answer."
    assert flaky.calls == 2


def test_all_auth_rejected_is_not_set_up(monkeypatch):
    providers = [
        _FakeVision("groq", "scout", [VisionError("auth", 401)]),
        _FakeVision("openrouter", "omni:free", [VisionError("auth", 403)]),
    ]
    with pytest.raises(HTTPException) as e:
        _ask(monkeypatch, providers)
    assert e.value.status_code == 503
    assert "not set up yet" in e.value.detail
    assert "GROQ_API_KEY" in e.value.detail
    assert "OPENROUTER_API_KEY" in e.value.detail


def test_no_candidates_is_not_set_up_with_env_names(monkeypatch):
    with pytest.raises(HTTPException) as e:
        _ask(monkeypatch, [])
    assert e.value.status_code == 503
    assert "not set up yet" in e.value.detail
    assert "GEMINI_API_KEY" in e.value.detail


def test_all_rate_limited_is_429_not_retry_502(monkeypatch):
    providers = [
        _FakeVision("groq", "scout",
                    [VisionError("rate_limited", 429)] * 2),
    ]
    with pytest.raises(HTTPException) as e:
        _ask(monkeypatch, providers)
    assert e.value.status_code == 429
    assert "busy" in e.value.detail


def test_mixed_failures_plain_retry(monkeypatch):
    providers = [
        _FakeVision("groq", "scout", [VisionError("upstream", 500)] * 2),
        _FakeVision("openrouter", "omni:free", [VisionError("timeout")] * 2),
    ]
    with pytest.raises(HTTPException) as e:
        _ask(monkeypatch, providers)
    assert e.value.status_code == 502
    assert "could not view this image right now" in e.value.detail


@pytest.fixture()
def no_keys(monkeypatch):
    for field in ("GROQ_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY",
                  "AI_API_KEY", "AI_VISION_MODEL"):
        monkeypatch.setattr(settings, field, "")
    monkeypatch.setattr(settings, "AI_MODEL", "gpt-4o-mini")
    return monkeypatch


def test_candidates_empty_without_any_key(no_keys):
    assert vision_candidates() == []


def test_candidates_groq_vision_models_not_text_default(no_keys):
    no_keys.setattr(settings, "GROQ_API_KEY", "test-key")
    cands = vision_candidates()
    assert [c.model for c in cands] == [
        "meta-llama/llama-4-scout-17b-16e-instruct",
        "meta-llama/llama-4-maverick-17b-128e-instruct",
    ]
    assert all(c.provider_name == "groq" for c in cands)
    assert all("gpt-oss" not in c.model for c in cands)


def test_candidates_openrouter_free_multimodal(no_keys):
    no_keys.setattr(settings, "OPENROUTER_API_KEY", "test-key")
    models = [c.model for c in vision_candidates()]
    assert models[0] == "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"
    assert all(m.endswith(":free") for m in models)


def test_candidates_generic_only_when_model_can_see(no_keys):
    no_keys.setattr(settings, "AI_API_KEY", "test-key")
    no_keys.setattr(settings, "AI_MODEL", "gpt-oss:120b")  # text-only
    assert vision_candidates() == []
    no_keys.setattr(settings, "AI_MODEL", "gpt-4o-mini")  # vision
    assert [c.model for c in vision_candidates()] == ["gpt-4o-mini"]


def test_chat_vision_payload_is_openai_image_url_data_uri(monkeypatch):
    seen = {}
    provider = OpenAICompatibleProvider(
        base_url="https://openrouter.ai/api/v1", api_key="k",
        model="nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
        provider_name="openrouter",
    )

    async def fake_completion(messages, temperature=0.6, max_tokens=None,
                              extra_payload=None, timeout_s=60):
        seen.update(messages=messages, extra=extra_payload,
                    max_tokens=max_tokens)
        return "Seen."

    monkeypatch.setattr(provider, "_chat_completion", fake_completion)
    out = asyncio.run(provider.chat_vision("Describe", "image/jpeg", JPEG))
    assert out == "Seen."
    part = seen["messages"][0]["content"][1]
    assert part["type"] == "image_url"
    url = part["image_url"]["url"]
    assert url.startswith("data:image/jpeg;base64,")
    assert base64.b64decode(url.split(",", 1)[1]) == JPEG
    # Reasoning budget guard for Nemotron Omni on OpenRouter.
    assert seen["extra"] == {"reasoning": {"exclude": True}}
    assert seen["max_tokens"] == 900


@pytest.mark.parametrize("status,code", [
    (401, "auth"), (403, "auth"), (404, "model_unavailable"),
    (429, "rate_limited"), (500, "upstream"), (400, "bad_request"),
])
def test_chat_vision_classifies_http_errors(monkeypatch, status, code):
    provider = OpenAICompatibleProvider(
        base_url="https://api.groq.com/openai/v1", api_key="k",
        model="meta-llama/llama-4-scout-17b-16e-instruct",
        provider_name="groq",
    )

    async def boom(*a, **kw):
        raise ProviderHTTPError(status, "upstream said no")

    monkeypatch.setattr(provider, "_chat_completion", boom)
    with pytest.raises(VisionError) as e:
        asyncio.run(provider.chat_vision("Describe", "image/jpeg", JPEG))
    assert e.value.code == code and e.value.status == status


def test_chat_vision_no_key_is_not_configured():
    provider = OpenAICompatibleProvider(api_key="", model="x")
    with pytest.raises(VisionError) as e:
        asyncio.run(provider.chat_vision("Describe", "image/jpeg", JPEG))
    assert e.value.code == "not_configured"


def test_prepare_small_jpeg_untouched():
    mime, data = ai_api._prepare_vision_image("image/jpeg", JPEG)
    assert mime == "image/jpeg" and data == JPEG


def test_prepare_oversized_downscaled_when_pillow_present():
    Image = pytest.importorskip("PIL.Image")
    import io
    import random

    random.seed(7)
    img = Image.new("RGB", (2400, 2400))
    img.putdata([(random.randrange(256),) * 3 for _ in range(2400 * 2400)])
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    assert buf.tell() > ai_api._VISION_MAX_RAW_BYTES
    mime, data = ai_api._prepare_vision_image("image/png", buf.getvalue())
    assert mime == "image/jpeg"
    assert len(data) <= ai_api._VISION_MAX_RAW_BYTES
    assert data.startswith(b"\xff\xd8\xff")
