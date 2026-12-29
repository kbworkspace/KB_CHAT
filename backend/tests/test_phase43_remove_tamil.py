"""Phase 43: removed language is gone from backend user-facing data.

English/Hindi stay. User message content is never touched — only
app-provided labels, prompts, language lists and intent phrases.
"""

import os
import re
import sys
from datetime import date

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.api.agent_actions import parse_intent  # noqa: E402
from app.api.ai import SUPPORTED_LANGUAGES  # noqa: E402
from app.api.status import FEATHER_PROMPTS, feather_prompt_for_date  # noqa: E402

TAMIL_SCRIPT = re.compile(r"[\u0b80-\u0bff]")
TANGLISH = re.compile(
    r"\b(pannu|anuppu|indha|inniki|innaikku|vanakkam|semma|sandai|kovam)\b",
    re.I,
)


def test_supported_languages_english_hindi_kept_removed_gone():
    codes = [lang["code"] for lang in SUPPORTED_LANGUAGES]
    names = [lang["name"] for lang in SUPPORTED_LANGUAGES]
    assert "en" in codes and "hi" in codes
    assert "ta" not in codes
    assert all(not TAMIL_SCRIPT.search(str(lang)) for lang in SUPPORTED_LANGUAGES)
    assert "Hindi" in names and "English" in names


def test_feather_prompts_english_only():
    for prompt in FEATHER_PROMPTS:
        assert len(prompt) == 2
        assert not TAMIL_SCRIPT.search(prompt[1])
    today = feather_prompt_for_date(date(2026, 12, 28))
    assert today["prompt_en"]
    assert "prompt_ta" not in today


def test_agent_intent_removed_phrasing_no_longer_maps():
    assert parse_intent("summarize today") == {"type": "summarize_today"}
    assert parse_intent("inniki summarize") is None
    assert parse_intent("indha naal summarize pannu") is None


def test_backend_source_has_no_tamil_script_or_tanglish():
    root = os.path.join(os.path.dirname(__file__), "..", "app")
    offenders = []
    for dirpath, _dirs, files in os.walk(root):
        for name in files:
            if not name.endswith(".py"):
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            if TAMIL_SCRIPT.search(text) or TANGLISH.search(text):
                offenders.append(path)
    assert offenders == []
