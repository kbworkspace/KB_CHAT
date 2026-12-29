"""SEO head injection for the SPA shell (backend/app/seo.py)."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "../backend"))

from app.seo import (  # noqa: E402
    DEFAULT_TITLE,
    INDEXABLE_ROBOTS,
    NOINDEX_ROBOTS,
    SITE_URL,
    normalize_path,
    render_index_html,
    seo_for_path,
)

INDEX_HTML = os.path.join(os.path.dirname(__file__), "..", "frontend", "index.html")


def _template() -> str:
    with open(INDEX_HTML, encoding="utf-8") as fh:
        return fh.read()


def test_normalize_path():
    assert normalize_path("/") == "/"
    assert normalize_path("") == "/"
    assert normalize_path("/login/") == "/login"
    assert normalize_path("/chat?x=1#top") == "/chat"


def test_public_routes_are_indexable_with_self_canonical():
    home = seo_for_path("/")
    assert home.title == DEFAULT_TITLE
    assert home.indexable is True
    assert home.robots == INDEXABLE_ROBOTS
    assert home.canonical == f"{SITE_URL}/"

    login = seo_for_path("/login")
    assert login.indexable is True
    assert login.canonical == f"{SITE_URL}/login"
    assert "Log in" in login.title

    signup = seo_for_path("/signup/")
    assert signup.indexable is True
    assert signup.canonical == f"{SITE_URL}/signup"
    assert "Create your free Kronizen account" in signup.title


def test_private_and_unknown_routes_are_noindex():
    for path in (
        "/chat",
        "/ai",
        "/settings",
        "/admin",
        "/u/alice",
        "/join/abc",
        "/channel/general",
        "/community-invite/demo",
        "/call/room-1",
        "/nope",
    ):
        seo = seo_for_path(path)
        assert seo.indexable is False, path
        assert seo.robots == NOINDEX_ROBOTS, path
        assert seo.canonical == f"{SITE_URL}/", path

    assert seo_for_path("/chat").title == "Chats — Kronizen"
    assert seo_for_path("/u/alice").title == "Profile — Kronizen"


def test_render_index_html_rewrites_head_for_route():
    template = _template()
    html = render_index_html(template, "/signup")

    assert (
        "<title>Create your free Kronizen account — chat on web and Android</title>"
        in html
    )
    assert f'<link rel="canonical" href="{SITE_URL}/signup" />' in html
    assert f'<meta property="og:url" content="{SITE_URL}/signup" />' in html
    assert f'<meta name="robots" content="{INDEXABLE_ROBOTS}" />' in html
    assert 'name="twitter:card" content="summary_large_image"' in html
    assert "application/ld+json" in html
    assert "Join Kronizen for free" in html


def test_render_index_html_marks_private_route_noindex():
    template = _template()
    html = render_index_html(template, "/chat")

    assert "<title>Chats — Kronizen</title>" in html
    assert f'<meta name="robots" content="{NOINDEX_ROBOTS}" />' in html
    assert f'<link rel="canonical" href="{SITE_URL}/" />' in html
    # Static shell fallback stays crawlable for indexable pages and untouched here.
    assert 'id="root"' in html
    assert 'id="seo-fallback"' in html
