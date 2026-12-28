import os
from pydantic_settings import BaseSettings
from pydantic import ConfigDict
from typing import List

# Compute absolute path for SQLite database relative to this file's location
# This ensures the database path is stable regardless of working directory
_BACKEND_ROOT = os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)
_DEFAULT_DB_PATH = os.path.join(_BACKEND_ROOT, "kbchat.db")


class Settings(BaseSettings):
    model_config = ConfigDict(env_file=".env", extra="allow")

    DATABASE_URL: str = f"sqlite:///{_DEFAULT_DB_PATH}"
    # PostgreSQL connection pool settings (used when DATABASE_URL is postgresql)
    # Phase 42: sized for Render free Postgres + a single instance.
    # 5+10=15 max connections (was 10+20=30): the free DB saturates on
    # CPU long before 30 concurrent queries help, and excess connections
    # only add memory/contention there. Recycle 30m (was 1h) so idle
    # connections dropped by the platform are retired sooner; pre-ping
    # stays on. All still env-tunable.
    DB_POOL_SIZE: int = 5
    DB_MAX_OVERFLOW: int = 10
    DB_POOL_TIMEOUT: int = 15
    DB_POOL_RECYCLE: int = 1800
    DB_POOL_PRE_PING: bool = True
    # Phase 38 polyglot persistence (all optional, zero-cost by default):
    # REDIS_URL unset = in-memory rate-limit/presence/cache, exactly as
    # before. Set it later (e.g. free Upstash) to share that state across
    # instances; any Redis failure falls back to memory, never crashes.
    REDIS_URL: str = ""
    REDIS_SOCKET_TIMEOUT: float = 0.25
    # Postgres tsvector full-text search OR-ed with the existing ILIKE
    # substring match; kill switch if FTS ever misbehaves in production.
    SEARCH_FTS_ENABLED: bool = True
    # pgvector ai_memories dimension, used only if the vector extension is
    # available on Postgres. No rows are written until a real (semantic)
    # embedding provider is configured.
    AI_MEMORY_EMBEDDING_DIM: int = 384
    JWT_SECRET: str = "dev-secret-change-in-production-please-use-strong-random"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 days
    # Wave 2 Phase 2 rollout: session issuance is live by default (legacy
    # 7-day JWTs remain accepted server-side; env can still force it off for
    # emergency rollback). Reversible, no data change.
    SESSION_ISSUE_ENABLED: bool = True
    CORS_ORIGINS: str = (
        "http://localhost:5173,http://localhost:3000,https://kb-chat-1.onrender.com"
    )
    # App release version (single source of truth, surfaced via /api/health
    # and shown in Settings → App info). Bump with every release.
    APP_VERSION: str = "1.2.4"
    # Sentry error reporting. Unset DSN = disabled (dev/tests stay silent).
    # Traces are opt-in because they cost quota; 0.0 captures errors only.
    SENTRY_DSN: str = ""
    SENTRY_ENVIRONMENT: str = ""
    SENTRY_TRACES_SAMPLE_RATE: float = 0.0
    UPLOAD_DIR: str = "./uploads"
    MAX_UPLOAD_SIZE_MB: int = 15
    APP_ENV: str = "development"
    HOST: str = "127.0.0.1"
    PORT: int = 8000
    # Platform moderation bootstrap: comma-separated emails treated as admins
    # (in addition to the users.is_admin flag). No admin exists by default.
    ADMIN_EMAILS: str = ""
    AI_API_KEY: str = ""
    AI_MODEL: str = "gpt-4o-mini"
    AI_BASE_URL: str = "https://api.openai.com/v1"
    AI_PROVIDER: str = "mock"
    # Per-provider keys for the in-app model picker (dashboard-managed
    # secrets — never commit values). Each enables one named backend.
    GROQ_API_KEY: str = ""
    OPENROUTER_API_KEY: str = ""
    # Phase 37.3: optional free vision backend (Google AI Studio key).
    # Ask Kronizen AI works with ANY ONE of GROQ_API_KEY /
    # OPENROUTER_API_KEY / GEMINI_API_KEY set; none set = honest
    # "AI vision is not set up yet" in-app.
    GEMINI_API_KEY: str = ""
    # Optional vision model override for the first configured backend.
    AI_VISION_MODEL: str = ""
    OLLAMA_API_KEY: str = ""
    OLLAMA_BASE_URL: str = "https://ollama.com"
    # Text-to-image backends (dashboard-managed secrets — never commit values).
    # Cloudflare Workers AI (free 10k neurons/day). Account ID + API token
    # with Workers AI permission. Separate from the TURN credentials below.
    CLOUDFLARE_ACCOUNT_ID: str = ""
    CLOUDFLARE_API_TOKEN: str = ""
    GOOGLE_CLIENT_ID: str = ""
    # Outbound email via Resend (verification codes, password resets).
    # Unset locally/tests: sends are skipped with a log line (fail-soft).
    RESEND_API_KEY: str = ""
    RESEND_FROM: str = "Kronizen <onboarding@resend.dev>"
    # Brevo transactional API (free 300/day). No domain needed: verify any
    # sender address once in the Brevo dashboard (Senders), then set the key.
    BREVO_API_KEY: str = ""
    BREVO_FROM: str = ""
    FRONTEND_URL: str = "https://kb-chat-1.onrender.com"
    # Domain-free fallback: Gmail SMTP with an App Password (Google account
    # -> Security -> 2-Step Verification -> App passwords). Sends to any
    # address, no domain needed. Used only when RESEND_API_KEY is unset.
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASS: str = ""
    SMTP_FROM: str = ""
    # Gmail API sending (free, no domain needed; plain HTTPS so it works
    # where outbound SMTP is blocked). One-time setup: enable Gmail API,
    # create an OAuth Desktop client, mint a refresh token, store all three
    # here plus the sending address in GMAIL_FROM.
    GMAIL_CLIENT_ID: str = ""
    GMAIL_CLIENT_SECRET: str = ""
    GMAIL_REFRESH_TOKEN: str = ""
    GMAIL_FROM: str = ""
    # Firebase Cloud Messaging (push). Service-account JSON goes in
    # FIREBASE_CREDENTIALS_JSON (secret — never exposed). The rest are public
    # web-config values served to the SPA via /api/config.
    FIREBASE_CREDENTIALS_JSON: str = ""
    FIREBASE_API_KEY: str = ""
    FIREBASE_PROJECT_ID: str = ""
    FIREBASE_SENDER_ID: str = ""
    FIREBASE_APP_ID: str = ""
    FIREBASE_VAPID_KEY: str = ""
    # GIPHY search key (public client key by design; served via /api/config).
    GIPHY_API_KEY: str = ""
    TURN_SERVER_URL: str = ""
    TURN_USERNAME: str = ""
    TURN_CREDENTIAL: str = ""
    CLOUDFLARE_TURN_KEY_ID: str = ""
    CLOUDFLARE_TURN_API_TOKEN: str = ""
    # Cloudinary settings for file/avatar storage (ephemeral filesystem fix)
    CLOUDINARY_CLOUD_NAME: str = ""
    CLOUDINARY_API_KEY: str = ""
    CLOUDINARY_API_SECRET: str = ""
    # AI Agent settings
    EMBEDDING_MODEL: str = "sentence-transformers/all-MiniLM-L6-v2"
    VECTOR_STORE_PATH: str = "./vector_store"
    CODE_INDEX_ENABLED: bool = True
    # Rebuild the AI code index in the background on boot when the vector
    # store is empty (ephemeral filesystem, e.g. Render Free with no disk).
    REINDEX_ON_BOOT: bool = True
    AGENT_MAX_ITERATIONS: int = 10
    AGENT_MAX_CONTEXT_TOKENS: int = 8000

    def model_post_init(self, __context):
        # Normalize postgres:// -> postgresql:// for SQLAlchemy/psycopg2
        if self.DATABASE_URL and self.DATABASE_URL.startswith("postgres://"):
            self.DATABASE_URL = self.DATABASE_URL.replace(
                "postgres://", "postgresql://", 1
            )
        # Use env DATABASE_URL if set (e.g., PostgreSQL), otherwise keep SQLite
        if (
            not self.DATABASE_URL
            or self.DATABASE_URL == f"sqlite:///{_DEFAULT_DB_PATH}"
        ):
            self.DATABASE_URL = f"sqlite:///{_DEFAULT_DB_PATH}"
        # Only create directories for SQLite file paths
        if self.DATABASE_URL.startswith("sqlite"):
            db_path = self.DATABASE_URL.replace("sqlite:///", "")
            db_dir = os.path.dirname(db_path)
            if db_dir:
                os.makedirs(db_dir, exist_ok=True)

    @property
    def cors_origins_list(self) -> List[str]:
        origins = [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        # The canonical frontend origin is always allowed, even if the
        # dashboard CORS_ORIGINS value is stale — FRONTEND_URL is the single
        # source of truth (also used for email links + the refresh Origin
        # check). Same pattern as the native-shell allowlist below.
        try:
            from urllib.parse import urlparse

            frontend = (self.FRONTEND_URL or "").strip().rstrip("/")
            if frontend and urlparse(frontend).scheme in ("http", "https"):
                if frontend not in origins:
                    origins.append(frontend)
        except Exception:
            pass
        # Native Android/iOS shells (Capacitor) run the SPA from a local
        # origin, not the web domain. Always allow them so the APK works
        # regardless of the dashboard CORS_ORIGINS value.
        for native in (
            "https://localhost",
            "http://localhost",
            "capacitor://localhost",
            "ionic://localhost",
        ):
            if native not in origins:
                origins.append(native)
        return origins

    @property
    def upload_dir_abs(self) -> str:
        if os.path.isabs(self.UPLOAD_DIR):
            return self.UPLOAD_DIR
        base = os.path.dirname(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        )
        return os.path.join(base, self.UPLOAD_DIR.lstrip("./"))

    @property
    def vector_store_path_abs(self) -> str:
        if os.path.isabs(self.VECTOR_STORE_PATH):
            return self.VECTOR_STORE_PATH
        base = os.path.dirname(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        )
        return os.path.join(base, self.VECTOR_STORE_PATH.lstrip("./"))


settings = Settings()
