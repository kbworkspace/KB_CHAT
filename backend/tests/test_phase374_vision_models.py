"""Phase 37.4: vision chain named retired models.

Krishna confirmed GROQ_API_KEY is already set in Render, yet Ask AI
still failed: the Phase 37.3 chain asked Groq for
meta-llama/llama-4-scout-17b-16e-instruct (shut down 2026-07-17) and
Maverick (retired earlier), and Gemini for 2.5/2.0-flash (retired).
Every candidate 404'd. Current IDs verified 2026-12-27: Groq
qwen/qwen3.8-27b; OpenRouter free gemma-4-31b / nemotron-3.5-super-vl
/ nano-omni / gemma-4-26b + openrouter/free router; Gemini
gemini-3.8-flash / gemini-3.5-flash-lite. A /models discovery pass
now self-heals the next retirement.
"""

import asyncio
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.ai import provider as provider_mod  # noqa: E402
from app.ai.provider import (  # noqa: E402
    RETIRED_VISION_MODELS,
    VISION_MODELS,
    OpenAICompatibleProvider,
    VisionError,
    _parse_discovered_models,
    _strip_think,
    vision_candidates,
)
from app.api import ai as ai_api  # noqa: E402
from app.database.config import settings  # noqa: E402

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


@pytest.fixture()
def no_keys(monkeypatch):
    for field in ("GROQ_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY",
                  "AI_API_KEY", "AI_VISION_MODEL"):
        monkeypatch.setattr(settings, field, "")
    monkeypatch.setattr(settings, "AI_MODEL", "gpt-4o-mini")
    return monkeypatch


def test_no_retired_model_in_any_chain():
    for models in VISION_MODELS.values():
        assert not (set(models) & RETIRED_VISION_MODELS)
    assert VISION_MODELS["groq"] == ["qwen/qwen3.8-27b"]
    assert VISION_MODELS["gemini"] == [
        "gemini-3.8-flash", "gemini-3.5-flash-lite",
    ]


def test_candidates_groq_qwen_first(no_keys):
    no_keys.setattr(settings, "GROQ_API_KEY", "test-key")
    cands = vision_candidates()
    assert [c.model for c in cands] == ["qwen/qwen3.8-27b"]
    assert cands[0].provider_name == "groq"


def test_candidates_openrouter_free_then_router(no_keys):
    no_keys.setattr(settings, "OPENROUTER_API_KEY", "test-key")
    models = [c.model for c in vision_candidates()]
    assert models == [
        "google/gemma-4-31b-it:free",
        "nvidia/nemotron-3.5-super-vl:free",
        "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
        "google/gemma-4-26b-a4b-it:free",
        "openrouter/free",
    ]


def test_candidates_gemini_current(no_keys):
    no_keys.setattr(settings, "GEMINI_API_KEY", "test-key")
    assert [c.model for c in vision_candidates()] == [
        "gemini-3.8-flash", "gemini-3.5-flash-lite",
    ]


def test_retired_override_skipped(no_keys):
    no_keys.setattr(settings, "GROQ_API_KEY", "test-key")
    no_keys.setattr(
        settings, "AI_VISION_MODEL",
        "meta-llama/llama-4-scout-17b-16e-instruct",
    )
    assert [c.model for c in vision_candidates()] == ["qwen/qwen3.8-27b"]


def test_groq_qwen_payload_per_docs_and_think_stripped(monkeypatch):
    seen = {}
    provider = OpenAICompatibleProvider(
        base_url="https://api.groq.com/openai/v1", api_key="k",
        model="qwen/qwen3.8-27b", provider_name="groq",
    )

    async def fake_completion(messages, temperature=0.6, max_tokens=None,
                              extra_payload=None, timeout_s=60):
        seen.update(messages=messages, extra=extra_payload,
                    max_tokens=max_tokens)
        return "<think>Let me look…</think>A white KB crown logo."

    monkeypatch.setattr(provider, "_chat_completion", fake_completion)
    out = asyncio.run(provider.chat_vision("Describe", "image/jpeg", JPEG))
    assert out == "A white KB crown logo."
    part = seen["messages"][0]["content"][1]
    assert part["image_url"]["url"].startswith("data:image/jpeg;base64,")
    # Groq docs: max_completion_tokens, Qwen thinking off.
    assert seen["max_tokens"] is None
    assert seen["extra"] == {
        "max_completion_tokens": 1536,
        "reasoning_effort": "none",
    }


def test_strip_think_unclosed_is_not_an_answer():
    assert _strip_think("<think>still thinking") == ""
    assert _strip_think("Plain answer.") == "Plain answer."


def test_parse_discovered_groq_shape():
    payload = {"data": [
        {"id": "openai/gpt-oss-120b", "input_modalities": ["text"]},
        {"id": "qwen/qwen3.8-27b", "input_modalities": ["text", "image"]},
        {"id": "meta-llama/llama-4-scout-17b-16e-instruct",
         "input_modalities": ["text", "image"]},  # retired: excluded
        {"id": "whisper-large-v3", "input_modalities": ["audio"]},
    ]}
    assert _parse_discovered_models("groq", payload, set()) == [
        "qwen/qwen3.8-27b",
    ]
    # Already tried: not offered again.
    assert _parse_discovered_models(
        "groq", payload, {("groq", "qwen/qwen3.8-27b")}
    ) == []


def test_parse_discovered_openrouter_free_only():
    payload = {"data": [
        {"id": "google/gemini-3.8-flash",
         "architecture": {"input_modalities": ["text", "image"]}},
        {"id": "google/gemma-4-31b-it:free",
         "architecture": {"input_modalities": ["text", "image"]}},
        {"id": "liquid/lfm-3-1.7b:free",
         "architecture": {"input_modalities": ["text"]}},
    ]}
    # Paid model excluded: discovery never spends credits.
    assert _parse_discovered_models("openrouter", payload, set()) == [
        "google/gemma-4-31b-it:free",
    ]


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


def test_model_404_triggers_discovery_fallback(monkeypatch):
    retired = _FakeVision(
        "groq", "meta-llama/llama-4-scout-17b-16e-instruct",
        [VisionError("model_unavailable", 404)],
    )
    discovered = _FakeVision(
        "groq", "qwen/qwen3.8-27b", ["A white KB crown logo."]
    )
    seen_tried = []

    async def fake_discover(tried):
        seen_tried.append(tried)
        return [discovered]

    monkeypatch.setattr(ai_api, "_vision_providers", lambda: [retired])
    monkeypatch.setattr(ai_api, "_discover_vision", fake_discover)
    out = asyncio.run(ai_api._ask_vision("Describe", "image/jpeg", JPEG))
    assert out == "A white KB crown logo."
    assert ("groq", "meta-llama/llama-4-scout-17b-16e-instruct") in seen_tried[0]


def test_no_discovery_without_model_404(monkeypatch):
    busy = _FakeVision(
        "groq", "qwen/qwen3.8-27b", [VisionError("rate_limited", 429)] * 2
    )
    calls = []

    async def fake_discover(tried):
        calls.append(tried)
        return []

    monkeypatch.setattr(ai_api, "_vision_providers", lambda: [busy])
    monkeypatch.setattr(ai_api, "_discover_vision", fake_discover)
    with pytest.raises(HTTPException) as e:
        asyncio.run(ai_api._ask_vision("Describe", "image/jpeg", JPEG))
    assert e.value.status_code == 429
    assert calls == []
