from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional, List
from app.utils.upload_limits import read_capped
from app.database.connection import get_db
from app.database.search import text_search_condition
from app.auth.dependencies import get_current_user
from app.models.user import User
from app.models.message import Message
from app.schemas.common import success_response
from app.ai.provider import get_ai_provider, ServiceProvider
from app.database.config import settings
import os


SUPPORTED_LANGUAGES = [
    {"code": "en", "name": "English", "native": "English"},
    {"code": "es", "name": "Spanish", "native": "Español"},
    {"code": "fr", "name": "French", "native": "Français"},
    {"code": "de", "name": "German", "native": "Deutsch"},
    {"code": "it", "name": "Italian", "native": "Italiano"},
    {"code": "pt", "name": "Portuguese", "native": "Português"},
    {"code": "ru", "name": "Russian", "native": "Русский"},
    {"code": "zh", "name": "Chinese (Simplified)", "native": "中文 (简体)"},
    {"code": "ja", "name": "Japanese", "native": "日本語"},
    {"code": "ko", "name": "Korean", "native": "한국어"},
    {"code": "ar", "name": "Arabic", "native": "العربية"},
    {"code": "hi", "name": "Hindi", "native": "हिन्दी"},
    {"code": "nl", "name": "Dutch", "native": "Nederlands"},
    {"code": "tr", "name": "Turkish", "native": "Türkçe"},
    {"code": "pl", "name": "Polish", "native": "Polski"},
    {"code": "sv", "name": "Swedish", "native": "Svenska"},
    {"code": "da", "name": "Danish", "native": "Dansk"},
    {"code": "no", "name": "Norwegian", "native": "Norsk"},
    {"code": "fi", "name": "Finnish", "native": "Suomi"},
    {"code": "he", "name": "Hebrew", "native": "עברית"},
    {"code": "th", "name": "Thai", "native": "ไทย"},
    {"code": "vi", "name": "Vietnamese", "native": "Tiếng Việt"},
    {"code": "id", "name": "Indonesian", "native": "Bahasa Indonesia"},
    {"code": "ms", "name": "Malay", "native": "Bahasa Melayu"},
    {"code": "cs", "name": "Czech", "native": "Čeština"},
    {"code": "el", "name": "Greek", "native": "Ελληνικά"},
    {"code": "hu", "name": "Hungarian", "native": "Magyar"},
    {"code": "ro", "name": "Romanian", "native": "Română"},
    {"code": "uk", "name": "Ukrainian", "native": "Українська"},
]

router = APIRouter(prefix="/api/ai", tags=["ai"])


def _pdf_text(content_bytes: bytes, max_chars: int = 12000) -> Optional[str]:
    """Extract text from a PDF. None when pypdf is missing or unreadable."""
    try:
        from pypdf import PdfReader
        import io
    except ImportError:
        return None
    try:
        reader = PdfReader(io.BytesIO(content_bytes))
        parts = []
        for page in reader.pages[:30]:
            try:
                parts.append(page.extract_text() or "")
            except Exception:
                continue
            if sum(len(p) for p in parts) >= max_chars:
                break
        text = "\n".join(parts).strip()
        return text[:max_chars] if text else None
    except Exception:
        return None


@router.get("/status")
async def ai_status():
    """Provider transparency: what answers AI questions right now.

    Live/model come from the actually-configured provider (a named
    preset uses its own key). Capabilities never claim what the server
    cannot do: transcription needs a real speech-to-text backend and
    image understanding is not wired at all.
    """
    from app.ai.provider import ai_status_info, transcription_target

    info = ai_status_info()
    return success_response(
        {
            "provider": info["provider"],
            "live": info["live"],
            "model": info["model"],
            "capabilities": {
                "chat": True,
                "streaming": info["live"],
                "summarize": True,
                "translate": True,
                "smart_search": True,
                "code_actions": True,
                "pdf_text": True,
                "image_generation": True,
                "transcription": transcription_target() is not None,
                "image_understanding": False,
            },
        }
    )


@router.get("/languages")
async def get_supported_languages():
    return success_response({"languages": SUPPORTED_LANGUAGES})


class AIChatRequest(BaseModel):
    message: str
    conversation_id: Optional[int] = None
    history: Optional[List[dict]] = None
    # Optional picker override: named backend from GET /ai/providers.
    provider: Optional[str] = None
    model: Optional[str] = None


class AITranslateRequest(BaseModel):
    message: str
    target_language: str = "English"
    provider: Optional[str] = None
    model: Optional[str] = None


class CodeActionRequest(BaseModel):
    code: str
    language: str = "javascript"
    action: str = "explain"
    instruction: Optional[str] = None


class AIImageRequest(BaseModel):
    prompt: str
    width: int = 1024
    height: int = 1024
    seed: Optional[int] = None
    # flux | turbo (keyless pollinations) | flux-schnell | flux-2-klein |
    # sdxl-lightning | dreamshaper | sdxl-base (Cloudflare Workers AI, needs
    # CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN). Unknown values normalize
    # to flux; keyed models fall back to keyless flux when keys are missing
    # or the provider errors.
    model: str = "flux"


# Client-supplied chat history is untrusted context, not instructions.
# Only real conversation turns (user/assistant with string content) are
# replayed to the provider, newest HISTORY_LIMIT kept, each entry capped
# so a crafted payload can't inject fake system turns or blow the
# provider context/cost budget. Mirrors the frontend's loadHistory
# filter (KBAIPage: roles user/assistant, string content only).
HISTORY_LIMIT = 10
HISTORY_CONTENT_MAX_CHARS = 4000


def _history_messages(history) -> List[dict]:
    out: List[dict] = []
    for entry in history or []:
        if not isinstance(entry, dict):
            continue
        role = entry.get("role")
        content = entry.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str):
            continue
        out.append({"role": role, "content": content[:HISTORY_CONTENT_MAX_CHARS]})
    return out[-HISTORY_LIMIT:]


def _resolve_provider(body) -> tuple:
    """Picker override (name from GET /ai/providers) or server default."""
    from app.ai.provider import PROVIDER_PRESETS, resolve_provider

    try:
        provider = resolve_provider(
            getattr(body, "provider", None), getattr(body, "model", None)
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    requested = (getattr(body, "provider", None) or "").strip().lower()
    if requested in PROVIDER_PRESETS:
        name = requested
    else:
        # Stale/removed picker selection healed to the server default.
        name = (settings.AI_PROVIDER or "mock").strip().lower() or "mock"
    return provider, name, getattr(provider, "model", None)


@router.get("/providers")
async def ai_providers():
    """Backends with keys configured (names + defaults only, never secrets)."""
    from app.ai.provider import configured_providers

    return success_response(configured_providers())


@router.post("/chat")
async def ai_chat(
    body: AIChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    provider, pname, pmodel = _resolve_provider(body)
    messages = _history_messages(body.history)
    messages.append({"role": "user", "content": body.message})
    reply = await provider.chat(messages)
    if isinstance(reply, str) and reply.startswith("Sorry, I encountered an error"):
        # Provider returned its error text as the reply (e.g. revChatGPT's
        # upstream is unreachable). Degrade to the built-in help guide
        # instead of surfacing the raw connection error to the user.
        reply = await ServiceProvider().chat(messages)
    return success_response({"reply": reply, "provider": pname, "model": pmodel})


@router.post("/chat/stream")
async def ai_chat_stream(
    body: AIChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Token-streaming variant of /chat (SSE).

    Emits `token` events as deltas arrive so the UI renders word-by-word
    instead of waiting for the full completion, then a `final` event with
    the complete text, then `[DONE]`. Same mock fallback as /chat on error.
    """
    from fastapi.responses import StreamingResponse
    import json

    provider, pname, _pmodel = _resolve_provider(body)
    messages = _history_messages(body.history)
    messages.append({"role": "user", "content": body.message})

    async def event_generator():
        full = ""
        try:
            async for delta in provider.chat_stream(messages):
                if (
                    not full
                    and isinstance(delta, str)
                    and delta.startswith("Sorry, I encountered an error")
                ):
                    # Dead-upstream error text (revChatGPT yields once):
                    # swap in the built-in help reply before it streams.
                    delta = await ServiceProvider().chat(messages)
                full += delta
                yield f"data: {json.dumps({'type': 'token', 'content': delta})}\n\n"
        except Exception as e:
            print(f"[ai] stream error, falling back to mock provider: {e}")
            if not full:
                full = await ServiceProvider().chat(messages)
                yield f"data: {json.dumps({'type': 'token', 'content': full})}\n\n"
        yield f"data: {json.dumps({'type': 'final', 'content': full, 'provider': pname})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@router.get("/image/models")
async def ai_image_models():
    """Text-to-image models: ids, labels, provider, key + availability."""
    from app.ai.images import available_models

    return success_response({"models": available_models()})


@router.post("/image")
async def ai_generate_image(
    body: AIImageRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Image generation across keyless + keyed backends.

    Keyless pollinations (flux/turbo) always works. Cloudflare models
    (flux-schnell, flux-2-klein, sdxl-lightning, dreamshaper, sdxl-base)
    need CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN. Keyed failures fall
    back to keyless flux so the UI never hard-breaks (response flags
    ``fallback: true`` with the ``error`` reason when that happens).
    """
    import random

    from app.ai.images import generate_image, normalize_model

    prompt = (body.prompt or "").strip()
    if not prompt:
        from fastapi import HTTPException

        raise HTTPException(status_code=422, detail="Prompt must not be empty")
    if len(prompt) > 2000:
        from fastapi import HTTPException

        raise HTTPException(status_code=400, detail="Prompt too long (max 2000 chars)")
    w = min(max(body.width or 1024, 256), 1024)
    h = min(max(body.height or 1024, 256), 1024)
    seed = body.seed if isinstance(body.seed, int) else random.randint(0, 999999)
    model = normalize_model(body.model)
    url, used_model, fell_back, error = await generate_image(model, prompt, w, h, seed)
    return success_response(
        {
            "image_url": url,
            "prompt": prompt,
            "seed": seed,
            "model": used_model,
            "requested_model": model,
            "fallback": fell_back,
            "error": error,
            "width": w,
            "height": h,
        }
    )


class AIDescribeImageRequest(BaseModel):
    message_id: int
    # Phase 37.1: the exact attachment the viewer is showing (a message
    # can carry several images; Ask AI must look at the displayed one).
    attachment_id: Optional[int] = None
    question: Optional[str] = None


# Phase 37 — Ask Kronizen AI / Edit with AI share one gated image loader.
# Root cause of Krishna's "Request failed with status…": the Cloudinary
# URL was handed to the provider to fetch (many vision backends cannot),
# and the help-guide fallback crashed on list content. Now the server
# fetches the bytes itself, validates them, and sends base64.
_AI_IMAGE_MAX_BYTES = 6 * 1024 * 1024
_AI_IMAGE_MAGIC = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)


def _sniff_image_mime(data: bytes) -> Optional[str]:
    for magic, mime in _AI_IMAGE_MAGIC:
        if data.startswith(magic):
            return mime
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"avif", b"avis"):
        return "image/avif"
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"mif1"):
        return "image/heic"
    return None


_AI_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif")


def _is_image_attachment(att) -> bool:
    mime = (getattr(att, "mime_type", None) or "").lower()
    if mime.startswith("image/"):
        return True
    # Legacy rows sometimes carry octet-stream for a real photo; the
    # viewer displays them by extension, so AI must accept them too.
    name = (getattr(att, "original_filename", None) or getattr(att, "filename", None) or "").lower()
    return name.endswith(_AI_IMAGE_EXTS)


def _local_image_candidates(att) -> list:
    """On-disk locations the display path can serve this attachment from."""
    out = []
    for raw in (getattr(att, "filename", None), getattr(att, "file_path", None)):
        if not raw or not isinstance(raw, str):
            continue
        if raw.startswith(("http://", "https://", "/api/")):
            continue
        # file_path is normally the stored name; tolerate a relative or
        # absolute path only when it stays inside the upload dir.
        cand = raw if os.path.isabs(raw) else os.path.join(
            settings.upload_dir_abs, os.path.basename(raw)
        )
        base = os.path.abspath(settings.upload_dir_abs)
        if os.path.abspath(cand).startswith(base + os.sep) and cand not in out:
            out.append(cand)
    return out


def _remote_image_candidates(db, att) -> list:
    """URLs the display path can serve, in display order.

    Display resolves cloudinary_url -> url/file_path -> /api/uploads/file/
    {filename}, and that file route 307-redirects to ANY attachment row
    sharing the filename that still holds a Cloudinary URL. Forwarding
    used to copy the attachment row WITHOUT cloudinary_url, so a
    forwarded photo displayed fine (redirect via the original row) while
    Ask AI — checking only its own row — said "no longer available".
    Mirror the display chain exactly, sibling rows included.
    """
    from app.models.message import Attachment

    out = []

    def add(url):
        if url and isinstance(url, str) and url not in out:
            out.append(url)

    add(getattr(att, "cloudinary_url", None))
    file_path = getattr(att, "file_path", None)
    if isinstance(file_path, str) and file_path.startswith(("http://", "https://")):
        add(file_path)
    filename = getattr(att, "filename", None)
    if filename:
        try:
            siblings = (
                db.query(Attachment)
                .filter(Attachment.filename == filename)
                .all()
            )
        except Exception:
            siblings = []
        for sib in siblings or []:
            add(getattr(sib, "cloudinary_url", None))
            sib_path = getattr(sib, "file_path", None)
            if isinstance(sib_path, str) and sib_path.startswith(("http://", "https://")):
                add(sib_path)
    return out


async def _fetch_image_bytes(url: str):
    """Fetch image bytes following redirects; sniff, don't trust headers.

    Returns bytes, or None when this source does not yield a readable
    image (caller tries the next display source). Content-Type is
    ignored: Cloudinary/redirect chains sometimes answer octet-stream
    for a real JPEG, which the old fetch_image rejected outright.
    Same-origin /api paths are resolved by the caller, never fetched
    over HTTP (no host/auth guessing, no SSRF surface added).
    """
    import httpx

    if not url.startswith(("http://", "https://")):
        return None
    try:
        timeout = httpx.Timeout(connect=8.0, read=20.0, write=8.0, pool=8.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as c:
            async with c.stream("GET", url, headers={"Accept": "image/*"}) as r:
                if r.status_code != 200:
                    return None
                buf = bytearray()
                async for chunk in r.aiter_bytes(65536):
                    buf.extend(chunk)
                    if len(buf) > _AI_IMAGE_MAX_BYTES:
                        return bytes(buf)  # caller reports "too large"
                return bytes(buf) if buf else None
    except Exception:
        return None


async def _load_message_image(db, current_user, message_id: int, attachment_id=None):
    """Membership + view-once gated image bytes for AI features.

    Phase 37.1: bytes come from the SAME source chain that displays the
    image (local file, cloudinary_url, file_path URL, sibling-row
    Cloudinary redirect target), each sniffed by magic bytes. The plain
    "no longer available" error is only for media that is truly gone
    from every source; a source that exists but fails to fetch is a
    retryable 502, never a false "gone".

    Returns (message, attachment, mime, data).
    """
    from app.models.conversation import ConversationMember
    from app.models.message import Attachment

    msg = db.query(Message).filter(Message.id == message_id).first()
    if msg is None or msg.is_deleted:
        raise HTTPException(status_code=404, detail="Message not found")
    member = (
        db.query(ConversationMember)
        .filter_by(conversation_id=msg.conversation_id, user_id=current_user.id)
        .first()
    )
    if member is None:
        raise HTTPException(status_code=403, detail="Not a member of this chat")
    if getattr(msg, "view_once", False):
        raise HTTPException(status_code=403, detail="View-once media cannot be sent to AI")
    atts = (
        db.query(Attachment)
        .filter(Attachment.message_id == msg.id)
        .all()
    ) or []
    images = [a for a in atts if _is_image_attachment(a)]
    att = None
    if attachment_id is not None:
        att = next((a for a in images if a.id == attachment_id), None)
        if att is None:
            raise HTTPException(status_code=400, detail="This message has no such image")
    elif images:
        att = images[0]
    if att is None:
        raise HTTPException(status_code=400, detail="This message has no image")

    data = None
    saw_source = False
    for path in _local_image_candidates(att):
        if os.path.exists(path):
            saw_source = True
            try:
                with open(path, "rb") as fh:
                    data = fh.read(_AI_IMAGE_MAX_BYTES + 1)
            except OSError:
                data = None
            if data:
                break
    if not data:
        for url in _remote_image_candidates(db, att):
            saw_source = True
            data = await _fetch_image_bytes(url)
            if data:
                break
    if not data:
        if saw_source:
            raise HTTPException(
                status_code=502,
                detail="Kronizen could not fetch this image for AI. Try again in a moment.",
            )
        raise HTTPException(status_code=404, detail="Image file is no longer available")
    if len(data) > _AI_IMAGE_MAX_BYTES:
        raise HTTPException(status_code=400, detail="Image too large for AI (max 6 MB)")
    mime = _sniff_image_mime(data)
    if mime is None:
        raise HTTPException(status_code=400, detail="This file is not a readable image")
    return msg, att, mime, data


def _vision_providers() -> list:
    """Vision candidates, best first (Phase 37.3).

    Only vision-capable models on backends with a key configured
    (Groq Qwen 3.8 / OpenRouter free multimodal / Gemini Flash /
    generic vision model). The old chain tried the text-only chat
    defaults, which could never see an image.
    """
    from app.ai.provider import vision_candidates

    return vision_candidates()


async def _discover_vision(tried: set) -> list:
    """Model-list discovery fallback (Phase 37.4).

    When a pinned model 404s because the provider retired it, ask
    the provider's /models endpoint what vision models exist now.
    """
    from app.ai.provider import discover_vision_candidates

    return await discover_vision_candidates(tried)


# Groq caps base64 image requests at 4 MB; keep the raw image under
# ~2.8 MB so the data URI + prompt stays inside every backend's limit.
_VISION_MAX_RAW_BYTES = 2_800_000
_VISION_OK_MIMES = ("image/jpeg", "image/png", "image/webp", "image/gif")


def _prepare_vision_image(mime: str, data: bytes):
    """Downscale/transcode only when a backend would reject the image.

    Small photos (e.g. Krishna's 240x240, 7.5 KB kb.jpg) pass through
    untouched. Oversized or exotic formats (AVIF/HEIC/BMP) become a
    <=1568px JPEG via Pillow when available; without Pillow the
    original is sent and the fallback chain decides.
    """
    if mime in _VISION_OK_MIMES and len(data) <= _VISION_MAX_RAW_BYTES:
        return mime, data
    try:
        import io

        from PIL import Image

        img = Image.open(io.BytesIO(data))
        img = img.convert("RGB")
        for max_side, quality in ((1568, 82), (1024, 75), (768, 65)):
            thumb = img.copy()
            thumb.thumbnail((max_side, max_side))
            buf = io.BytesIO()
            thumb.save(buf, format="JPEG", quality=quality)
            if buf.tell() <= _VISION_MAX_RAW_BYTES or max_side == 768:
                return "image/jpeg", buf.getvalue()
    except Exception:
        pass
    return mime, data


_VISION_NOT_SET_UP = (
    "AI vision is not set up yet — image understanding is not "
    "configured on this server. Add a free GROQ_API_KEY or "
    "OPENROUTER_API_KEY (or GEMINI_API_KEY) in the server "
    "environment variables, then try again."
)
_VISION_TRANSIENT = ("rate_limited", "upstream", "timeout", "network", "empty_reply")


async def _ask_vision(question: str, mime: str, data: bytes) -> str:
    """Ask a vision model about image bytes. Honest, classified errors.

    Tries each candidate model in order, retrying transient failures
    (429/5xx/timeout) once, inside a ~50s budget (the app's HTTP
    timeout is 60s). Server logs carry only provider/model/code —
    never the key, image, or question. The user sees: not-set-up
    (no key / every key rejected), rate-limited, or plain retry.
    """
    import logging
    import time

    log = logging.getLogger(__name__)
    providers = _vision_providers()
    if not providers:
        log.warning("[vision] no candidate: no GROQ/OPENROUTER/GEMINI/AI key")
        raise HTTPException(status_code=503, detail=_VISION_NOT_SET_UP)
    mime, data = _prepare_vision_image(mime, data)
    deadline = time.monotonic() + 50
    codes = []
    tried = {
        (getattr(p, "provider_name", ""), getattr(p, "model", ""))
        for p in providers
    }
    text = await _try_vision_providers(
        providers, question, mime, data, deadline, codes, log
    )
    if text is not None:
        return text
    # Phase 37.4: a 404 means a pinned model was retired after the
    # chain was written (Groq Scout/Maverick, Gemini 2.x). Discover
    # the provider's current vision models and try those before
    # giving up — the next retirement then self-heals.
    if "model_unavailable" in codes and deadline - time.monotonic() > 10:
        discovered = await _discover_vision(tried)
        if discovered:
            text = await _try_vision_providers(
                discovered, question, mime, data, deadline, codes, log
            )
            if text is not None:
                return text
    if codes and all(c in ("auth", "not_configured") for c in codes):
        raise HTTPException(status_code=503, detail=_VISION_NOT_SET_UP)
    if codes and all(c == "rate_limited" for c in codes):
        raise HTTPException(
            status_code=429,
            detail="Kronizen AI image viewing is busy right now (free limit). "
                   "Please try again in a few minutes.",
        )
    raise HTTPException(
        status_code=502,
        detail="Kronizen AI could not view this image right now. Please try again.",
    )


async def _try_vision_providers(providers, question, mime, data, deadline, codes, log):
    """One pass over candidate models; answer text or None.

    Appends classified failure codes to `codes` (shared across the
    pinned and discovery passes) and logs provider/model/code only.
    """
    import asyncio
    import time

    from app.ai.provider import VisionError
    from app.ai.triage import to_vision_part

    for provider in providers:
        name = getattr(provider, "provider_name", type(provider).__name__)
        model = getattr(provider, "model", "?")
        for attempt in (1, 2):
            remaining = deadline - time.monotonic()
            if remaining <= 3:
                break
            try:
                if hasattr(provider, "chat_vision"):
                    text = await provider.chat_vision(
                        question, mime, data, timeout_s=min(25.0, remaining)
                    )
                else:  # test doubles / legacy providers
                    part = to_vision_part(mime, data)
                    text = await provider.chat(
                        [{"role": "user", "content": [
                            {"type": "text", "text": question}, part]}]
                    )
                    text = (text or "").strip()
                    if not text or "can't view images in help-guide mode" in text \
                            or text.startswith("I'm here to help with Kronizen"):
                        raise VisionError("empty_reply")
                return text
            except VisionError as e:
                codes.append(e.code)
                log.warning(
                    "[vision] provider=%s model=%s code=%s status=%s attempt=%s",
                    name, model, e.code, e.status, attempt,
                )
                if e.code in _VISION_TRANSIENT and attempt == 1 \
                        and deadline - time.monotonic() > 8:
                    await asyncio.sleep(0.8)
                    continue
                break
            except Exception as e:  # unexpected provider bug: next model
                codes.append("upstream")
                log.warning(
                    "[vision] provider=%s model=%s code=unexpected err=%s",
                    name, model, type(e).__name__,
                )
                break
    return None


@router.post("/describe-image")
async def ai_describe_image(
    body: AIDescribeImageRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Ask Kronizen AI about a chat image (bytes/base64, gated)."""
    _msg, _att, mime, data = await _load_message_image(db, current_user, body.message_id, body.attachment_id)
    question = (body.question or "").strip()[:500] or (
        "Describe this image: what is shown, and read any visible text."
    )
    text = await _ask_vision(question, mime, data)
    return success_response({"result": text, "provider": settings.AI_PROVIDER})


# Phase 37 — Edit with AI. The image backends are text-to-image (no true
# img2img), so results are honest "AI recreations": a vision description
# of the original (when available) + the user's edit instruction drives
# generation. The UI labels this plainly; nothing claims pixel editing.
AI_EDIT_PRESETS = {
    "cool": "cool blue cinematic tones, crisp light, stylish poster look",
    "cartoon": "bright cartoon illustration style, bold outlines, playful colours",
    "dreamy": "soft dreamy glow, pastel light, gentle haze, magical mood",
    "anime": "anime illustration style, clean line art, vibrant colours",
    "watercolor": "watercolor painting style, soft washes, paper texture",
    "neon": "neon night glow, electric colours on dark background, cyber mood",
    "vintage": "vintage film photo, warm faded colours, gentle grain",
    "golden": "golden-hour warm light, origami paper facets, premium poster",
}
AI_EDIT_MODES = ("describe", "restyle", "ideas", "background")

# Per-user edit budget on top of the /api/ai IP limiter: generation costs
# provider quota, 10/min/user is far above human tapping pace.
_ai_edit_hits: dict = {}


def _ai_edit_rate_ok(user_id: int) -> bool:
    import time

    now = time.time()
    hits = [t for t in _ai_edit_hits.get(user_id, []) if now - t < 60]
    if len(hits) >= 10:
        _ai_edit_hits[user_id] = hits
        return False
    hits.append(now)
    _ai_edit_hits[user_id] = hits
    return True


class AIEditImageRequest(BaseModel):
    message_id: int
    attachment_id: Optional[int] = None
    mode: str = "restyle"
    prompt: Optional[str] = None
    preset: Optional[str] = None
    seed: Optional[int] = None


@router.post("/edit-image")
async def ai_edit_image(
    body: AIEditImageRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Edit with AI: Describe / Restyle / Ideas / Background.

    Membership + view-once gated, rate-limited. Returns an AI recreation
    (description + instruction -> text-to-image), labelled honestly.
    """
    import random

    from app.ai.images import generate_image

    mode = (body.mode or "restyle").strip().lower()
    if mode not in AI_EDIT_MODES:
        raise HTTPException(status_code=400, detail="Unknown edit mode")
    if not _ai_edit_rate_ok(current_user.id):
        raise HTTPException(
            status_code=429,
            detail="Too many AI edits — wait a minute and try again.",
        )
    _msg, _att, mime, data = await _load_message_image(db, current_user, body.message_id, body.attachment_id)
    user_prompt = (body.prompt or "").strip()[:500]
    preset = (body.preset or "").strip().lower() or None
    if preset is not None and preset not in AI_EDIT_PRESETS:
        raise HTTPException(status_code=400, detail="Unknown style preset")

    # Describe the original so the recreation keeps its subject. Vision
    # may be unconfigured — then generate from the instruction alone and
    # say so (description_used: false), never invent a description.
    description = None
    vision_error = None
    try:
        description = await _ask_vision(
            "Describe this image in one detailed sentence for recreating it: "
            "subject, colours, composition, any visible text or logo.",
            mime,
            data,
        )
    except HTTPException as e:
        description = None
        vision_error = e

    if mode == "describe":
        if description is None:
            # Surface the classified truth (not set up / busy / retry).
            raise vision_error or HTTPException(
                status_code=503, detail=_VISION_NOT_SET_UP)
        return success_response(
            {"mode": mode, "result": description, "description_used": True}
        )

    subject = description or user_prompt or "the subject of the original photo"
    if mode == "ideas":
        base = description or "your photo"
        ideas = [
            f"Restyle {base} as a premium gold origami poster",
            f"Place {base} at golden hour with a dreamy sky",
            f"Turn {base} into a bright cartoon sticker",
            f"Give {base} a neon night background",
        ]
        return success_response(
            {"mode": mode, "ideas": ideas, "description_used": description is not None}
        )

    if mode == "background":
        instruction = user_prompt or "a beautiful scenic background"
        gen_prompt = (
            f"{subject}. Keep the main subject the same, change the "
            f"background to: {instruction}. High quality, detailed."
        )
    else:  # restyle
        style = AI_EDIT_PRESETS.get(preset or "", "")
        extra = user_prompt
        gen_prompt = ". ".join(
            p for p in [subject, style, extra, "High quality, detailed"] if p
        )
    seed = body.seed if isinstance(body.seed, int) else random.randint(0, 999999)
    url, used_model, fell_back, _error = await generate_image(
        "flux", gen_prompt[:1500], 1024, 1024, seed
    )
    return success_response(
        {
            "mode": mode,
            "image_url": url,
            "seed": seed,
            "model": used_model,
            "fallback": fell_back,
            "description_used": description is not None,
            "label": "AI recreation — generated from a description of your "
                     "photo, not a direct edit of its pixels.",
        }
    )


@router.post("/action")
async def ai_code_action(
    body: CodeActionRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    provider = get_ai_provider()
    result = await provider.code_action(
        body.code, body.language, body.action, body.instruction or ""
    )
    return success_response(
        {"result": result, "action": body.action, "provider": settings.AI_PROVIDER}
    )


@router.post("/summarize")
async def ai_summarize(
    body: AIChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    provider, pname, pmodel = _resolve_provider(body)
    messages = [
        {
            "role": "user",
            "content": f"Summarize this conversation concisely:\n{body.message}",
        }
    ]
    reply = await provider.chat(messages)
    return success_response({"summary": reply, "provider": pname, "model": pmodel})


@router.post("/translate")
async def ai_translate(
    body: AITranslateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    provider, pname, pmodel = _resolve_provider(body)
    messages = [
        {
            "role": "user",
            "content": f"Translate the following to {body.target_language}:\n{body.message}",
        }
    ]
    reply = await provider.chat(messages)
    return success_response(
        {
            "translation": reply,
            "target_language": body.target_language,
            "provider": pname,
            "model": pmodel,
        }
    )


@router.post("/analyze")
async def ai_analyze_file(
    question: str = "Analyze this file and explain what it does",
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    content_bytes = await read_capped(file, 10 * 1024 * 1024)
    text = ""
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext in (
        ".txt",
        ".md",
        ".py",
        ".js",
        ".ts",
        ".jsx",
        ".tsx",
        ".css",
        ".html",
        ".json",
        ".csv",
        ".xml",
        ".yaml",
        ".yml",
        ".toml",
        ".ini",
        ".cfg",
        ".env",
        ".sql",
        ".sh",
        ".bat",
        ".ps1",
        ".rb",
        ".go",
        ".rs",
        ".java",
        ".c",
        ".cpp",
        ".h",
        ".hpp",
        ".cs",
        ".swift",
        ".kt",
        ".r",
        ".m",
        ".mm",
    ):
        text = content_bytes.decode("utf-8", errors="replace")[:8000]
    elif ext == ".pdf":
        extracted = _pdf_text(content_bytes)
        if extracted:
            text = extracted
        else:
            text = f"[PDF file: {file.filename} ({len(content_bytes)} bytes). No readable text found — it may be scanned images.]"
    elif ext in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"):
        text = f"[Image file: {file.filename} ({len(content_bytes)} bytes). Image analysis not supported.]"
    else:
        text = f"[File: {file.filename} ({len(content_bytes)} bytes, type: {ext or 'unknown'})]"

    provider = get_ai_provider()
    from app.ai.provider import ai_status_info

    if not ai_status_info()["live"]:
        # Offline mock: report what was actually extracted instead of
        # routing through the help-topic matcher (its keywords collide
        # with prompt scaffolding like "Question:").
        excerpt = text[:600]
        return success_response(
            {
                "analysis": (
                    f"Analyzed {file.filename} ({len(content_bytes)} bytes, "
                    f"{len(text)} readable characters).\n\n"
                    f"Excerpt:\n{excerpt}\n\n"
                    "Full AI analysis needs a cloud model — connect one to get "
                    "summaries, Q&A and insights on your files."
                ),
                "filename": file.filename,
                "size": len(content_bytes),
            }
        )
    messages = [
        {
            "role": "user",
            "content": f"File: {file.filename}\n\n{text}\n\nQuestion: {question}",
        }
    ]
    reply = await provider.chat(messages)
    return success_response(
        {"analysis": reply, "filename": file.filename, "size": len(content_bytes)}
    )


@router.post("/transcribe")
async def ai_transcribe_audio(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Real speech-to-text, or an honest unavailable.

    Previously this sent only the filename to a text model and returned
    its reply as the "transcription" — invented text. Now it calls a
    real /audio/transcriptions backend when configured and 503s with a
    plain reason otherwise.
    """
    from app.ai.provider import transcribe_audio, transcription_target

    content_bytes = await read_capped(file, 25 * 1024 * 1024, 'Audio file')
    if len(content_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio file is over 25 MB")
    if transcription_target() is None:
        raise HTTPException(
            status_code=503,
            detail="Transcription is not configured on this server yet",
        )
    try:
        text = await transcribe_audio(
            content_bytes, file.filename or "audio", file.content_type or ""
        )
    except Exception as e:
        raise HTTPException(
            status_code=502, detail=f"Transcription failed — try again ({e})"[:200]
        )
    return success_response({"transcription": text})


@router.post("/smart-search")
async def ai_smart_search(
    body: AIChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not body.message or not body.message.strip():
        return success_response({"results": [], "summary": "", "count": 0})
    from sqlalchemy import or_
    from app.models.conversation import Conversation, ConversationMember
    from app.models.message import Message as MsgModel

    conv_ids = [
        cm.conversation_id
        for cm in db.query(ConversationMember).filter_by(user_id=current_user.id).all()
    ]
    msgs = (
        db.query(MsgModel)
        .filter(
            MsgModel.conversation_id.in_(conv_ids),
            MsgModel.is_deleted == False,
            text_search_condition(db, [MsgModel.content], body.message),
        )
        .order_by(MsgModel.created_at.desc())
        .limit(20)
        .all()
    )

    results = []
    for m in msgs:
        conv = db.query(Conversation).filter_by(id=m.conversation_id).first()
        sender = (
            db.query(User).filter_by(id=m.sender_id).first() if m.sender_id else None
        )
        results.append(
            {
                "id": m.id,
                "content": m.content,
                "sender": sender.display_name if sender else "Unknown",
                "conversation": conv.title if conv else "Direct",
                "created_at": m.created_at.isoformat() if m.created_at else None,
                "conversation_id": m.conversation_id,
            }
        )

    provider = get_ai_provider()
    from app.ai.provider import ai_status_info

    summary_kind = "keyword"
    if not ai_status_info()["live"]:
        # Offline mock: deterministic summary (the help-topic matcher
        # would misroute on prompt scaffolding).
        summary = (
            f"Found {len(results)} message(s) matching '{body.message}'. "
            "Top hits are listed below."
            if results
            else f"No messages matching '{body.message}' were found."
        )
    else:
        context = "\n".join(
            [
                f"[{r['conversation']}] {r['sender']}: {r['content']}"
                for r in results[:10]
            ]
        )
        prompt = f"User searched for: '{body.message}'. Found {len(results)} messages. Summarize what was found and suggest relevant results:\n{context}"
        summary = await provider.chat([{"role": "user", "content": prompt}])
        summary_kind = "ai"

    return success_response(
        {
            "results": results,
            "summary": summary,
            "summary_kind": summary_kind,
            "count": len(results),
        }
    )
