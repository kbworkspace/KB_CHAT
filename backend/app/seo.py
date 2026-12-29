"""Per-route SEO head injection for the SPA shell.

The frontend is a client-rendered React Router SPA served by FastAPI, so every
route receives the same index.html. Without this module the title, description,
canonical and robots tags would be identical for the landing page, the auth
pages and the private app (and bots that do not run JS would see the landing
copy on every URL).

``render_index_html`` rewrites the head tags for the requested path in the
initial HTML response. The client keeps the same tags in sync during in-app
navigation (see frontend/src/utils/seo.ts) so both raw HTML and rendered DOM
agree. Keep the route table in both places in sync.
"""

from __future__ import annotations

from dataclasses import dataclass
import html as _html
import re

SITE_URL = "https://kb-chat-1.onrender.com"
SITE_NAME = "Kronizen"
DEFAULT_TITLE = "Kronizen — Connect. Chat. Share."
DEFAULT_DESCRIPTION = (
    "Kronizen — fast, private messaging for web and Android. Real-time 1-1 and "
    "group chat, voice notes, polls, statuses, calls, channels and communities."
)
INDEXABLE_ROBOTS = (
    "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
)
NOINDEX_ROBOTS = "noindex, nofollow"


@dataclass(frozen=True)
class RouteSeo:
    title: str
    description: str
    indexable: bool = True
    path: str = "/"

    @property
    def canonical(self) -> str:
        # Private routes must not self-canonicalize arbitrary URLs; point them
        # at the site root while ``noindex`` keeps them out of the index.
        if not self.indexable or self.path == "/":
            return f"{SITE_URL}/"
        return f"{SITE_URL}{self.path}"

    @property
    def robots(self) -> str:
        return INDEXABLE_ROBOTS if self.indexable else NOINDEX_ROBOTS


_ROUTES: dict[str, RouteSeo] = {
    "/": RouteSeo(DEFAULT_TITLE, DEFAULT_DESCRIPTION, True, "/"),
    "/login": RouteSeo(
        "Log in — Kronizen",
        "Sign in to Kronizen to continue your chats, calls, channels and "
        "communities on web and Android.",
        True,
        "/login",
    ),
    "/signup": RouteSeo(
        "Create your free Kronizen account — chat on web and Android",
        "Join Kronizen for free: real-time messaging, groups, voice notes, "
        "calls, statuses, polls, channels and communities. No ads, no trackers.",
        True,
        "/signup",
    ),
}

# Mirror frontend/src/utils/seo.ts. Private app routes are noindex with a useful
# tab title; unknown paths fall back to the default title.
_APP_TITLES: dict[str, str] = {
    "/chat": "Chats — Kronizen",
    "/ai": "Kronizen AI",
    "/settings": "Settings — Kronizen",
    "/admin": "Admin — Kronizen",
    "/forgot-password": "Reset password — Kronizen",
}
_APP_TITLE_PREFIXES: tuple[tuple[str, str], ...] = (
    ("/u/", "Profile — Kronizen"),
    ("/join/", "Join a chat — Kronizen"),
    ("/channel/", "Channel — Kronizen"),
    ("/community-invite/", "Community invite — Kronizen"),
    ("/call/", "Call — Kronizen"),
)


def normalize_path(path: str) -> str:
    """Collapse a request path to a route key: '/', '/login', '/chat', ..."""
    clean = (path or "").split("?", 1)[0].split("#", 1)[0]
    if not clean.startswith("/"):
        clean = "/" + clean
    stripped = clean.strip("/")
    return "/" + stripped if stripped else "/"


def seo_for_path(path: str) -> RouteSeo:
    """Return the head metadata for a route. Unknown/app routes are noindex."""
    key = normalize_path(path)
    route = _ROUTES.get(key)
    if route is not None:
        return route
    title = _APP_TITLES.get(key, DEFAULT_TITLE)
    for prefix, prefix_title in _APP_TITLE_PREFIXES:
        if key.startswith(prefix):
            title = prefix_title
            break
    return RouteSeo(title, DEFAULT_DESCRIPTION, False, key)


_TITLE_RE = re.compile(r"<title>.*?</title>", re.IGNORECASE | re.DOTALL)
_DESC_RE = re.compile(
    r'<meta\s+name="description"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)
_ROBOTS_RE = re.compile(r'<meta\s+name="robots"\s+content="[^"]*"\s*/?>', re.IGNORECASE)
_CANONICAL_RE = re.compile(
    r'<link\s+rel="canonical"\s+href="[^"]*"\s*/?>', re.IGNORECASE
)
_OG_TITLE_RE = re.compile(
    r'<meta\s+property="og:title"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)
_OG_DESC_RE = re.compile(
    r'<meta\s+property="og:description"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)
_OG_URL_RE = re.compile(
    r'<meta\s+property="og:url"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)
_TW_TITLE_RE = re.compile(
    r'<meta\s+name="twitter:title"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)
_TW_DESC_RE = re.compile(
    r'<meta\s+name="twitter:description"\s+content="[^"]*"\s*/?>', re.IGNORECASE
)


def _esc(value: str) -> str:
    return _html.escape(value, quote=True)


def _replace_tag(pattern: re.Pattern[str], replacement: str, text: str) -> str:
    """Replace the matched tag; append it to <head> if the template lacks it."""
    if pattern.search(text):
        return pattern.sub(lambda _m: replacement, text, count=1)
    if "</head>" in text:
        return text.replace("</head>", f"    {replacement}\n  </head>", 1)
    return text


def render_index_html(template: str, path: str) -> str:
    """Rewrite head metadata in ``template`` for the requested route path."""
    seo = seo_for_path(path)
    title = _esc(seo.title)
    description = _esc(seo.description)
    canonical = _esc(seo.canonical)
    robots = _esc(seo.robots)

    out = _TITLE_RE.sub(lambda _m: f"<title>{title}</title>", template, count=1)
    replacements = (
        (_DESC_RE, f'<meta name="description" content="{description}" />'),
        (_ROBOTS_RE, f'<meta name="robots" content="{robots}" />'),
        (_CANONICAL_RE, f'<link rel="canonical" href="{canonical}" />'),
        (_OG_TITLE_RE, f'<meta property="og:title" content="{title}" />'),
        (_OG_DESC_RE, f'<meta property="og:description" content="{description}" />'),
        (_OG_URL_RE, f'<meta property="og:url" content="{canonical}" />'),
        (_TW_TITLE_RE, f'<meta name="twitter:title" content="{title}" />'),
        (_TW_DESC_RE, f'<meta name="twitter:description" content="{description}" />'),
    )
    for pattern, replacement in replacements:
        out = _replace_tag(pattern, replacement, out)
    return out
