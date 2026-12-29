import os
import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from app.database.config import settings
from app.seo import render_index_html, seo_for_path

# Ensure upload dir exists
os.makedirs(settings.upload_dir_abs, exist_ok=True)

# Error reporting must start before any request is served.
from app.observability import init_sentry  # noqa: E402

init_sentry()


@asynccontextmanager
async def lifespan(app):
    # Capture the main loop so sync (threadpool) endpoints can schedule
    # websocket fan-out without touching a loop they don't own.
    from app.websocket.manager import manager as _ws_manager

    _ws_manager.set_loop(asyncio.get_running_loop())

    # Phase 19 cold start: pool warmup + email status run in a background
    # thread, not inline. Lifespan blocks ALL serving (shell, /api/health)
    # until it returns, and the sync DB ping also blocked the event loop —
    # on a waking free instance that added the full DB TLS+auth handshake
    # to time-to-first-byte. Now serving starts immediately and the pool
    # warms in parallel; a request that races the ping simply opens its
    # own pooled connection, exactly as it would have anyway.
    def _warmup():
        # Warm the DB pool with a single ping: the first user after a cold
        # start otherwise pays TLS + auth handshakes inside their own
        # request. One ping is enough to establish the connection.
        try:
            from app.database.connection import engine as _engine

            with _engine.connect() as _conn:
                _conn.exec_driver_sql("SELECT 1")
        except Exception as e:
            print(f"[db] pool warmup skipped: {e}")

        # Outbound-email status at boot. Without this, a missing sender
        # only shows up as verification_sent=false on signup (and login
        # silently skipping the code step) — painful to diagnose.
        try:
            from app.utils.email import (
                brevo_configured,
                email_configured,
                gmail_configured,
                resend_configured,
                smtp_configured,
            )

            active = [
                label
                for label, ok in (
                    ("gmail-api", gmail_configured()),
                    ("smtp", smtp_configured()),
                    ("resend", resend_configured()),
                    ("brevo", brevo_configured()),
                )
                if ok
            ]
            if email_configured():
                print(f"[email] senders configured: {', '.join(active)}")
            else:
                print(
                    "[email] NO sender configured — verification/login codes "
                    "cannot be delivered"
                )
        except Exception as e:
            print(f"[email] status check skipped: {e}")

    warmup_task = asyncio.create_task(asyncio.to_thread(_warmup))

    # Startup: background task to check scheduled messages every 30 seconds
    async def _check():
        while True:
            try:
                from app.api.scheduled import check_scheduled_messages
                from app.api.reminders import check_due_reminders

                await check_scheduled_messages()
                await check_due_reminders()
            except Exception:
                pass
            await asyncio.sleep(30)

    task = asyncio.create_task(_check())

    # Disappearing messages sweeper (every 60 seconds is plenty granular
    # for 24h/7d/90d timers and cheap: no-op without any timer set).
    async def _sweep():
        while True:
            try:
                from app.api.disappearing import sweep_disappearing_messages

                await sweep_disappearing_messages()
            except Exception:
                pass
            await asyncio.sleep(60)

    sweep_task = asyncio.create_task(_sweep())

    # Self-heal the AI code index on ephemeral filesystems (Render Free has
    # no persistent disk, so vectors.db vanishes on redeploy): if the store
    # is empty, reindex the shipped codebase in the background without
    # blocking readiness. Skipped when REINDEX_ON_BOOT is false.
    async def _reindex_if_empty():
        try:
            if not settings.REINDEX_ON_BOOT:
                return
            from app.ai.vector_store import get_vector_store

            store = await asyncio.to_thread(get_vector_store)
            if await asyncio.to_thread(store.count) > 0:
                return
            print("[index] vector store empty — reindexing codebase in background")

            def _run():
                try:
                    from pathlib import Path

                    from app.ai.indexer import CodeIndexer

                    project_root = Path(__file__).resolve().parents[2]
                    indexer = CodeIndexer(str(project_root))
                    chunks = indexer.index_directory()
                    store.clear()
                    store.add_chunks(chunks)
                    print(f"[index] reindex complete: {len(chunks)} chunks")
                except Exception as e:
                    print(f"[index] background reindex skipped: {e}")

            await asyncio.to_thread(_run)
        except Exception as e:
            print(f"[index] background reindex skipped: {e}")

    reindex_task = asyncio.create_task(_reindex_if_empty())
    try:
        yield
    finally:
        warmup_task.cancel()
        task.cancel()
        sweep_task.cancel()
        reindex_task.cancel()


_is_prod = settings.APP_ENV == "production"
app = FastAPI(
    title="Kronizen API",
    version="3.0.0",
    description="Kronizen - Connect. Chat. Share. AI-Powered.",
    lifespan=lifespan,
    # Phase 47: no public API explorer/schema in production.
    docs_url=None if _is_prod else "/docs",
    redoc_url=None if _is_prod else "/redoc",
    openapi_url=None if _is_prod else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Compress JSON API payloads (chat lists/messages) — big win on slow mobile
# networks; Render's Docker path does not compress for us.
from fastapi.middleware.gzip import GZipMiddleware

# Phase 42: threshold verified/lowered 1000 -> 512 so typical chat-list
# JSON (often 0.5-1KB) compresses too; CPU cost at this size is trivial.
app.add_middleware(GZipMiddleware, minimum_size=512)

from app.database.connection import create_tables

# Import all models to register them with Base.metadata before create_all()
from app.models.user import User
from app.models.conversation import Conversation, ConversationMember
from app.models.broadcast import BroadcastList
from app.models.community import Community, CommunityGroup
from app.models.message import Message, MessageReaction, Attachment, PassportHop  # noqa: F401 (register tables)
from app.models.settings import UserSettings
from app.models.saved import SavedMessage
from app.models.call import CallHistory, CallLink  # noqa: F401 (register call_links)
from app.models.status import (
    Status,
    StatusMute,
    StatusViewer,
    StatusReaction,
    StatusCloseFriend,
    PaperPlane,
)  # noqa: F401 (register status tables)
from app.models.poll import Poll, PollOption, PollVote
from app.models.highlight import StatusHighlight, StatusHighlightItem
from app.models.event import GroupEvent, EventResponse
from app.models.scheduled import ScheduledMessage
from app.models.notification_setting import NotificationSetting
from app.models.session import UserSession
from app.models.auth_session import AuthSession
from app.models.sticker import StickerPack, Sticker, UserSticker
from app.models.agent import AgentActionLog, AgentConversation, AgentMessage  # noqa: F401 (register agent_action_logs)
from app.models.push_token import DeviceToken  # noqa: F401 (register table)
from app.models.verification import VerificationCode  # noqa: F401 (register table)
from app.models.live_location import LiveLocationSession  # noqa: F401 (register table)
from app.models.group_call import GroupCallSession  # noqa: F401 (register table)
from app.models.report import Report  # noqa: F401 (register table)
from app.models.security_alert import SecurityAlert  # noqa: F401 (register table)
from app.models.passkey import PasskeyCredential, WebauthnChallenge  # noqa: F401 (register table)
from app.models.prediction import Prediction, PredictionVote  # noqa: F401 (register table)
from app.models.feedback import Feedback  # noqa: F401 (register table)
from app.models.reminder import MessageReminder  # noqa: F401 (register table)


from app.api.auth import router as auth_router
from app.api.session_auth import router as session_auth_router
from app.api.users import router as users_router
from app.api.conversations import router as conv_router
from app.api.messages import router as msg_router
from app.api.uploads import router as upload_router
from app.api.groups import router as groups_router
from app.api.broadcasts import router as broadcasts_router
from app.api.communities import router as communities_router
from app.api.channels import router as channels_router
from app.api.saved import router as saved_router
from app.api.calls import router as calls_router
from app.api.settings import router as settings_router
from app.api.extended import router as extended_router
from app.api.status import router as status_router
from app.api.polls import router as polls_router
from app.api.highlights import router as highlights_router
from app.api.linkpreview import router as linkpreview_router
from app.api.events import router as events_router
from app.api.extras import router as extras_router
from app.api.scheduled import router as scheduled_router
from app.api.notification_settings import router as notif_settings_router
from app.api.sessions import router as sessions_router
from app.api.insights import router as insights_router
from app.api.stickers import router as stickers_router
from app.api.ai import router as ai_router
from app.api.agent import router as agent_router
from app.api.agent_actions import router as agent_actions_router
from app.api.push import router as push_router
from app.api.live_location import router as live_location_router
from app.api.group_calls import router as group_calls_router
from app.api.moderation import router as moderation_router
from app.api.security import router as security_router
from app.api.passkeys import router as passkeys_router
from app.api.predictions import router as predictions_router
from app.api.memories import router as memories_router
from app.api.feedback import router as feedback_router
from app.api.reminders import router as reminders_router
from app.api.backup import router as backup_router
from app.websocket.chat import router as ws_router

create_tables()

# Seed builtin sticker packs (idempotent; never blocks boot)
try:
    from app.api.stickers import ensure_builtin_packs

    ensure_builtin_packs()
except Exception as e:
    print(f"[stickers] seed skipped: {e}")

if (
    settings.APP_ENV == "production"
    and settings.JWT_SECRET
    == "dev-secret-change-in-production-please-use-strong-random"
):
    import warnings

    warnings.warn(
        "CRITICAL: JWT_SECRET is the default dev value. Set a strong random JWT_SECRET in Render environment variables!",
        stacklevel=1,
    )

app.include_router(auth_router)
app.include_router(session_auth_router)
app.include_router(users_router)
app.include_router(conv_router)
app.include_router(msg_router)
app.include_router(upload_router)
app.include_router(groups_router)
app.include_router(broadcasts_router)
app.include_router(communities_router)
app.include_router(channels_router)
app.include_router(saved_router)
app.include_router(calls_router)
app.include_router(settings_router)
app.include_router(extended_router)
app.include_router(status_router)
app.include_router(polls_router)
app.include_router(highlights_router)
app.include_router(linkpreview_router)
app.include_router(events_router)
app.include_router(extras_router)
app.include_router(scheduled_router)
app.include_router(notif_settings_router)
app.include_router(sessions_router)
app.include_router(insights_router)
app.include_router(stickers_router)
app.include_router(ai_router)
app.include_router(agent_router)
app.include_router(agent_actions_router)
app.include_router(push_router)
app.include_router(live_location_router)
app.include_router(group_calls_router)
app.include_router(moderation_router)
app.include_router(security_router)
app.include_router(passkeys_router)
app.include_router(predictions_router)
app.include_router(memories_router)
app.include_router(feedback_router)
app.include_router(reminders_router)
app.include_router(backup_router)
app.include_router(ws_router)


# Phase 47: sanitized 500s. Unhandled errors return a plain message plus
# a request id that matches the server log line — never a stack trace,
# SQL text, or provider error body to the client.
import logging as _logging
import uuid as _uuid

from fastapi import Request as _Request
from fastapi.responses import JSONResponse as _JSONResponse

_logger = _logging.getLogger("kronizen")


@app.exception_handler(Exception)
async def _unhandled_error(request: _Request, exc: Exception):
    request_id = _uuid.uuid4().hex[:12]
    _logger.exception(
        "[error] %s %s request_id=%s", request.method, request.url.path, request_id
    )
    return _JSONResponse(
        status_code=500,
        headers={"X-Request-Id": request_id},
        content={
            "success": False,
            "data": None,
            "message": "Something went wrong. Please try again.",
            "request_id": request_id,
        },
    )


# Phase 47: cap non-upload request bodies. JSON payloads here are small
# (message content caps at 5000 chars); 1MB is generous headroom and
# stops memory abuse from giant bodies. Upload routes enforce their
# own per-file caps while streaming (app.utils.upload_limits).
_MAX_JSON_BODY = 1024 * 1024


@app.middleware("http")
async def body_size_middleware(request: _Request, call_next):
    if request.method in ("POST", "PUT", "PATCH"):
        path = request.url.path
        is_upload = path.startswith(
            ("/api/uploads", "/api/status", "/api/ai/analyze", "/api/ai/transcribe")
        )
        if not is_upload:
            length = request.headers.get("content-length")
            if length and length.isdigit() and int(length) > _MAX_JSON_BODY:
                return _JSONResponse(
                    status_code=413,
                    content={
                        "success": False,
                        "data": None,
                        "message": "Request too large.",
                    },
                )
    return await call_next(request)


@app.get("/api/health/ready")
def health_ready():
    """Readiness: DB reachable + pool state. /api/health stays cheap
    (no DB) for the platform health check; this is for humans/monitors."""
    from app.database.connection import engine as _engine

    db_ok = False
    try:
        with _engine.connect() as _conn:
            _conn.exec_driver_sql("SELECT 1")
        db_ok = True
    except Exception:
        db_ok = False
    pool = getattr(_engine, "pool", None)
    return _JSONResponse(
        status_code=200 if db_ok else 503,
        content={
            "success": db_ok,
            "data": {
                "status": "ready" if db_ok else "db-unreachable",
                "db": db_ok,
                "pool_checked_out": pool.checkedout() if pool else None,
                "pool_size": pool.size() if pool and hasattr(pool, "size") else None,
            },
            "message": None,
        },
    )


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    commit_sha = os.environ.get("RENDER_GIT_COMMIT", "unknown")[:7]
    return {
        "success": True,
        "data": {
            "status": "ok",
            "service": "Kronizen API",
            "version": settings.APP_VERSION,
            "commit": commit_sha,
        },
        "message": None,
    }


@app.get("/api/config")
def public_config(response: Response):
    """Public runtime config for the SPA.

    Values like the Google OAuth client ID must be known by the frontend but
    cannot be baked in at Docker build time (Render does not forward service
    env vars as build args), so the client fetches them here at runtime with
    the build-time value as fallback.
    """
    # Public, identical-for-everyone config fetched on every app load:
    # cacheable for 5 minutes (key rotation propagates within that).
    response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
    firebase = None
    if settings.FIREBASE_PROJECT_ID:
        firebase = {
            "apiKey": settings.FIREBASE_API_KEY or None,
            "projectId": settings.FIREBASE_PROJECT_ID or None,
            "messagingSenderId": settings.FIREBASE_SENDER_ID or None,
            "appId": settings.FIREBASE_APP_ID or None,
        }
    return {
        "success": True,
        "data": {
            "googleClientId": settings.GOOGLE_CLIENT_ID or None,
            "vapidKey": settings.FIREBASE_VAPID_KEY or None,
            "giphyApiKey": settings.GIPHY_API_KEY or None,
            "firebase": firebase,
            "supportEmail": (
                settings.ADMIN_EMAILS.split(",")[0].strip()
                if (settings.ADMIN_EMAILS or "").strip()
                else None
            ),
        },
        "message": None,
    }


@app.get("/api")
def api_root():
    import os

    commit_sha = os.environ.get("RENDER_GIT_COMMIT", "unknown")[:7]
    return {
        "success": True,
        "data": {
            "name": "Kronizen API",
            "tagline": "Connect. Chat. Share.",
            "version": "3.0.0",
            "commit": commit_sha,
        },
        "message": None,
    }


# Serve frontend static files with SPA catch-all fallback
# Frontend dist is copied to ../frontend/dist in Docker (from /app/frontend/dist relative to /app/backend)
import pathlib
from fastapi.responses import FileResponse, HTMLResponse

frontend_dist = pathlib.Path(__file__).resolve().parents[2] / "frontend" / "dist"
if not frontend_dist.exists():
    frontend_dist = pathlib.Path(__file__).resolve().parents[3] / "frontend" / "dist"

if frontend_dist.exists():
    assets_dir = frontend_dist / "assets"
    if assets_dir.exists():
        from starlette.staticfiles import StaticFiles as _StaticFiles
        from starlette.responses import Response as _StarletteResponse

        class _CacheStaticFiles(_StaticFiles):
            async def get_response(self, path, scope):
                response = await super().get_response(path, scope)
                # Only hashed files that actually exist are immutable. A
                # deleted chunk from a previous deploy must be a plain,
                # uncached 404 — never HTML and never cached as an asset.
                response.headers["Cache-Control"] = (
                    "public, max-age=31536000, immutable"
                    if response.status_code == 200
                    else "no-store"
                )
                return response

        app.mount(
            "/assets", _CacheStaticFiles(directory=str(assets_dir)), name="assets"
        )

    def _spa_response(index_file: pathlib.Path, route_path: str) -> HTMLResponse:
        """Serve the SPA shell with per-route SEO head metadata baked in."""
        template = index_file.read_text(encoding="utf-8")
        seo = seo_for_path(route_path)
        headers = {"Cache-Control": "no-store"}
        if not seo.indexable:
            headers["X-Robots-Tag"] = "noindex, nofollow"
        return HTMLResponse(
            content=render_index_html(template, route_path),
            headers=headers,
        )

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        # Don't intercept api, ws, docs, redoc, openapi.json
        if (
            full_path.startswith("api")
            or full_path.startswith("ws")
            or full_path in ("docs", "redoc", "openapi.json")
        ):
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Not Found")

        # If requesting an existing root-level file (e.g., favicon.svg, vite.svg, robots.txt)
        target_file = (frontend_dist / full_path).resolve()
        if (
            full_path
            and target_file.is_file()
            and str(target_file).startswith(str(frontend_dist.resolve()))
        ):
            if full_path == "index.html":
                # Explicit /index.html is the root shell with root-route SEO.
                return _spa_response(target_file, "/")
            cache_control = (
                "no-store"
                if full_path in ("app-sw.js", "firebase-messaging-sw.js")
                else "no-cache, must-revalidate"
            )
            return FileResponse(
                str(target_file), headers={"Cache-Control": cache_control}
            )

        # Missing files are not SPA routes. Returning index.html for a
        # deleted hashed JS/CSS chunk makes the browser report a MIME-type
        # module error; a plain 404 lets the shell recovery reload cleanly.
        static_suffixes = {
            ".js",
            ".css",
            ".map",
            ".json",
            ".webmanifest",
            ".png",
            ".jpg",
            ".jpeg",
            ".gif",
            ".webp",
            ".avif",
            ".svg",
            ".ico",
            ".woff",
            ".woff2",
            ".ttf",
            ".txt",
            ".xml",
        }
        if (
            full_path.startswith("assets/")
            or pathlib.Path(full_path).suffix.lower() in static_suffixes
        ):
            from fastapi import HTTPException

            raise HTTPException(status_code=404, detail="Not Found")

        # Fallback to index.html for all React Router SPA paths (/chat, /login, /signup, etc.)
        # with route-specific SEO head tags (unknown/app routes become noindex).
        index_file = frontend_dist / "index.html"
        if index_file.is_file():
            return _spa_response(index_file, "/" + full_path)
        return {"detail": "Frontend not found"}
else:

    @app.get("/")
    def root():
        return {
            "success": True,
            "data": {
                "name": "Kronizen API",
                "tagline": "Connect. Chat. Share.",
                "version": "3.0.0",
                "frontend": "not built",
            },
            "message": None,
        }


# Mount uploads as static if needed (already handled via file endpoint)
# Add rate limiting placeholder - simple middleware
from fastapi import Request
from fastapi.responses import JSONResponse
import time

# Phase 38: rate limiting goes through the Redis-optional layer
# (app.database.cache). Without REDIS_URL it is the same in-memory sliding
# window as before; _request_counts aliases the memory buckets so existing
# tests/tools clearing it keep working.
from app.database.cache import memory_buckets as _request_counts
from app.database.cache import rate_limit_hit as _cache_rate_limit_hit

# path prefix -> (window seconds, max requests). Auth stays strict (credential
# stuffing); message sending gets a generous anti-spam cap no human hits.
_RATE_LIMITS = [
    ("/api/auth", 60, 30),
    ("/api/conversations", 60, 120),
    ("/api/messages", 60, 120),
    ("/api/uploads", 60, 60),
    # AI calls cost provider quota; 30 writes/min/IP is far above human
    # chat pace and stops scripted quota burn.
    ("/api/ai", 60, 30),
]


def _client_ip(request: Request) -> str:
    # Behind Render's proxy request.client is the load balancer, so every
    # user would share one bucket. Trust X-Forwarded-For's leftmost entry
    # (set by the proxy) and fall back to the direct peer.
    try:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first
    except Exception:
        pass
    return request.client.host if request.client else "unknown"


def _rate_limit_key(request: Request) -> str:
    """Phase 47: bucket by user, not IP, when authenticated.

    Per-IP buckets punish everyone behind one NAT (college/hostel Wi-Fi,
    mobile carrier CGNAT): 50 real users share one 120/min bucket and
    get 429s while each is behaving. The bearer token's subject is the
    fair key; unauthenticated traffic (auth endpoints) stays per-IP.
    Token is only decoded for its subject claim here — signature
    verification still happens in the auth dependency, and a forged
    subject only rate-limits the forger's own bucket.
    """
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        try:
            from app.auth.security import decode_token

            payload = decode_token(auth[7:].strip())
            if payload and payload.get("sub"):
                return f"u:{payload['sub']}"
        except Exception:
            pass
    return f"ip:{_client_ip(request)}"


def _rate_limit_hit(ip: str, scope: str, now: float, window: int, limit: int) -> bool:
    return _cache_rate_limit_hit(f"{scope}:{ip}", now, window, limit)


# Slow-request timing: ground truth for "every click takes N seconds".
# Logs method + path + status + SERVER-side ms for anything over threshold.
# Compare with the client-measured total to split server time vs network.
# Phase 42: 500ms (was 800) — warm TTFB sits at 0.55-0.8s, so the old
# threshold hid exactly the requests worth seeing. Log line carries
# method/path/status/ms only: no query string, headers, or body.
_SLOW_MS = 500


@app.middleware("http")
async def timing_middleware(request: Request, call_next):
    start = time.perf_counter()
    response = None
    try:
        response = await call_next(request)
        # Server-side handler time, comparable against client TTFB to
        # split server work from network/queueing. One decimal ms.
        response.headers["X-Response-Time"] = (
            f"{(time.perf_counter() - start) * 1000:.1f}ms"
        )
        return response
    finally:
        elapsed_ms = (time.perf_counter() - start) * 1000
        if elapsed_ms >= _SLOW_MS:
            status = response.status_code if response is not None else 500
            print(
                f"[slow] {request.method} {request.url.path} "
                f"-> {status} in {elapsed_ms:.0f}ms"
            )


@app.middleware("http")
async def rate_limit_middleware(
    request: Request, call_next
):  # pytest sets PYTEST_CURRENT_TEST: the full test suite makes dozens of
    # calls from one IP and would otherwise trip the limiter.
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return await call_next(request)
    path = request.url.path
    for prefix, window, limit in _RATE_LIMITS:
        if path.startswith(prefix):
            # Only throttle writes; reads stay unlimited.
            if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
                break
            if _rate_limit_hit(
                _rate_limit_key(request), prefix, time.time(), window, limit
            ):
                return JSONResponse(
                    status_code=429,
                    headers={"Retry-After": str(window)},
                    content={
                        "success": False,
                        "data": None,
                        "message": "Too many requests. Please try again later.",
                    },
                )
            break
    response = await call_next(request)
    return response


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    # Phase 42 cache policy: API responses carry per-user data and must
    # never be stored by browsers/intermediaries. Endpoints with their
    # own policy (public config, upload files, hashed static assets)
    # set Cache-Control themselves and are left untouched.
    if request.url.path.startswith("/api/") and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "private, no-store"
    # HSTS only if https (Render terminates TLS)
    if request.url.scheme == "https":
        response.headers["Strict-Transport-Security"] = (
            "max-age=31536000; includeSubDomains"
        )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    # Camera/microphone/location are core contextual chat features. Allow
    # only this origin to prompt for them; embedded third parties still
    # cannot. Empty allowlists silently blocked camera/location
    # prompts while microphone worked.
    response.headers["Permissions-Policy"] = (
        "camera=(self), microphone=(self), geolocation=(self), display-capture=(self)"
    )
    # minimal CSP for API + SPA; allow self, inline styles/scripts needed for Vite + Tailwind
    # NOTE: media-src must include res.cloudinary.com — voice clips served from
    # Cloudinary are otherwise blocked by the browser and silently won't play.
    # Google Identity Services needs script + frame access to accounts.google.com.
    # Firebase Auth (Google popup/redirect + phone reCAPTCHA) additionally loads
    # helpers from apis.google.com / www.gstatic.com and relays through a hidden
    # iframe on the project's auth domain — block any of those and the browser
    # kills sign-in with auth/internal-error when returning from Google.
    # Phone auth's invisible reCAPTCHA loads api.js from www.google.com (with
    # recaptcha.net as fallback), so both hosts need script + frame access.
    # Live/static location cards embed OpenStreetMap tiles in an iframe;
    # without the exact www.openstreetmap.org origin in frame-src the
    # browser replaces the map with "This content is blocked".
    firebase_auth_frame = (
        f"https://{settings.FIREBASE_PROJECT_ID}.firebaseapp.com"
        if settings.FIREBASE_PROJECT_ID
        else "https://*.firebaseapp.com"
    )
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com https://www.gstatic.com https://www.google.com https://recaptcha.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https: blob:; connect-src 'self' wss: ws: https: https://api.openai.com; "
        f"frame-src 'self' https://accounts.google.com https://www.google.com https://recaptcha.net https://www.openstreetmap.org {firebase_auth_frame}; media-src 'self' blob: https://res.cloudinary.com; frame-ancestors 'none'"
    )
    return response


@app.middleware("http")
async def log_requests(request: Request, call_next):
    response = await call_next(request)
    return response
