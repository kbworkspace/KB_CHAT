"""Phase 37.1: Ask AI byte-fetch parity, Details metadata, chat media nav.

Live re-check: kb.jpg displayed in the viewer but Ask Kronizen AI said
"Image file is no longer available", Details size was unknown, and the
viewer had no prev/next because it only held one message's media.

Root cause class: display resolves cloudinary_url -> file_path URL ->
/api/uploads/file/{filename} (307 to ANY sibling row's Cloudinary URL),
while Ask AI checked only its own row's local file / cloudinary_url.
Forwarding copied attachment rows without cloudinary_url, so forwarded
photos displayed via the original row and failed AI/download.
"""

import asyncio
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.api import ai as ai_api  # noqa: E402
from app.database.config import settings  # noqa: E402

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class _Msg:
    id = 7
    conversation_id = 3
    is_deleted = False
    view_once = False


class _Att:
    def __init__(self, **kw):
        self.id = kw.get("id", 11)
        self.message_id = 7
        self.filename = kw.get("filename", "stored.jpg")
        self.original_filename = kw.get("original_filename", "kb.jpg")
        self.file_path = kw.get("file_path", self.filename)
        self.file_size = kw.get("file_size", 1234)
        self.mime_type = kw.get("mime_type", "image/jpeg")
        self.cloudinary_url = kw.get("cloudinary_url")


class _User:
    id = 5


class _Query:
    def __init__(self, first=None, all_=None):
        self._first = first
        self._all = all_ or []

    def filter(self, *a):
        return self

    def filter_by(self, **kw):
        return self

    def first(self):
        return self._first

    def all(self):
        return self._all


class _DB:
    """Attachment queries answer in order: message atts, then siblings."""

    def __init__(self, atts, siblings=None, member=True):
        self.atts = atts
        self.siblings = siblings if siblings is not None else atts
        self.member = object() if member else None
        self._att_calls = 0

    def query(self, model):
        name = model.__name__
        if name == "Message":
            return _Query(first=_Msg())
        if name == "Attachment":
            self._att_calls += 1
            return _Query(all_=self.atts if self._att_calls == 1 else self.siblings)
        return _Query(first=self.member)


@pytest.fixture()
def empty_upload_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    return tmp_path


def _load(db, attachment_id=None):
    return asyncio.run(ai_api._load_message_image(db, _User(), 7, attachment_id))


def test_sibling_cloudinary_url_used_when_own_row_lost_it(empty_upload_dir, monkeypatch):
    """Forwarded copy (no cloudinary_url, local gone) displays via the
    original row's redirect — Ask AI must fetch that same URL."""
    att = _Att(cloudinary_url=None)
    sibling = _Att(id=99, cloudinary_url="https://res.cloudinary.com/x/kb.jpg")
    seen = []

    async def fake_fetch(url):
        seen.append(url)
        return JPEG

    monkeypatch.setattr(ai_api, "_fetch_image_bytes", fake_fetch)
    _msg, got, mime, data = _load(_DB([att], siblings=[att, sibling]))
    assert got is att and mime == "image/jpeg" and data == JPEG
    assert seen == ["https://res.cloudinary.com/x/kb.jpg"]


def test_file_path_http_url_used(empty_upload_dir, monkeypatch):
    att = _Att(file_path="https://cdn.example.com/pic.png", filename="pic.png",
               original_filename="pic.png", mime_type="image/png")

    async def fake_fetch(url):
        assert url == "https://cdn.example.com/pic.png"
        return PNG

    monkeypatch.setattr(ai_api, "_fetch_image_bytes", fake_fetch)
    _msg, _got, mime, data = _load(_DB([att]))
    assert mime == "image/png" and data == PNG


def test_local_file_via_file_path_name(empty_upload_dir):
    (empty_upload_dir / "stored.jpg").write_bytes(JPEG)
    att = _Att(filename="gone.jpg", file_path="stored.jpg")
    _msg, _got, mime, data = _load(_DB([att]))
    assert mime == "image/jpeg" and data == JPEG


def test_truly_gone_is_404_but_fetch_failure_is_502(empty_upload_dir, monkeypatch):
    with pytest.raises(HTTPException) as e:
        _load(_DB([_Att(cloudinary_url=None)]))
    assert e.value.status_code == 404
    assert "no longer available" in e.value.detail

    async def dead_fetch(url):
        return None

    monkeypatch.setattr(ai_api, "_fetch_image_bytes", dead_fetch)
    with pytest.raises(HTTPException) as e:
        _load(_DB([_Att(cloudinary_url="https://res.cloudinary.com/x/kb.jpg")]))
    assert e.value.status_code == 502
    assert "no longer available" not in e.value.detail


def test_attachment_id_selects_displayed_image(empty_upload_dir):
    (empty_upload_dir / "a.jpg").write_bytes(JPEG)
    (empty_upload_dir / "b.png").write_bytes(PNG)
    atts = [
        _Att(id=11, filename="a.jpg"),
        _Att(id=12, filename="b.png", original_filename="b.png", mime_type="image/png"),
    ]
    _msg, got, mime, _data = _load(_DB(atts), attachment_id=12)
    assert got.id == 12 and mime == "image/png"
    with pytest.raises(HTTPException) as e:
        _load(_DB(atts), attachment_id=999)
    assert e.value.status_code == 400


def test_octet_stream_legacy_row_accepted_by_extension(empty_upload_dir):
    (empty_upload_dir / "stored.jpg").write_bytes(JPEG)
    att = _Att(mime_type="application/octet-stream")
    _msg, _got, mime, _data = _load(_DB([att]))
    assert mime == "image/jpeg"


def test_fetch_follows_redirect_and_sniffs_not_content_type(monkeypatch):
    """Cloudinary chains may 307 and answer octet-stream for a JPEG."""
    import httpx

    def handler(request):
        if request.url.path == "/redir":
            return httpx.Response(307, headers={"Location": "https://cdn.example.com/final"})
        return httpx.Response(
            200, content=JPEG, headers={"Content-Type": "application/octet-stream"}
        )

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw),
    )
    data = asyncio.run(ai_api._fetch_image_bytes("https://cdn.example.com/redir"))
    assert data == JPEG
    assert ai_api._sniff_image_mime(data) == "image/jpeg"


def test_forward_copy_keeps_cloudinary_url():
    src = open(
        os.path.join(os.path.dirname(__file__), "..", "app", "api", "extended.py")
    ).read()
    assert "cloudinary_url=att.cloudinary_url" in src


def test_conversation_media_endpoint_gates_and_exclusions():
    """Real sqlite: member-only, view-once/deleted/cleared excluded,
    chronological, size/type/sender carried for Details + nav."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.api.conversations import get_conversation_media
    from app.database.connection import Base
    from app.models.conversation import Conversation, ConversationMember
    from app.models.message import Attachment, Message, MessageReaction
    from app.models.user import User

    engine = create_engine("sqlite://")
    Base.metadata.create_all(
        engine,
        tables=[
            User.__table__, Conversation.__table__, ConversationMember.__table__,
            Message.__table__, Attachment.__table__, MessageReaction.__table__,
        ],
    )
    db = sessionmaker(bind=engine)()
    me = User(id=5, username="me", email="me@x.in", display_name="Me", hashed_password="x")
    other = User(id=6, username="sky", email="sky@x.in", display_name="Sky", hashed_password="x")
    conv = Conversation(id=3, is_group=True, title="Kb")
    db.add_all([me, other, conv, ConversationMember(conversation_id=3, user_id=5)])
    msgs = []
    specs = [
        # (sender, view_once, deleted, mime, size)
        (6, False, False, "image/jpeg", 2048),   # kept, oldest
        (5, True, False, "image/jpeg", 111),     # view-once excluded
        (5, False, True, "image/png", 222),      # deleted excluded
        (5, False, False, "video/mp4", 4096),    # kept
        (5, False, False, "application/pdf", 333),  # doc excluded
    ]
    for i, (sender, vo, deleted, mime, size) in enumerate(specs, start=1):
        m = Message(id=i, conversation_id=3, sender_id=sender, content="Image",
                    message_type="image", view_once=vo, is_deleted=deleted)
        db.add(m)
        msgs.append(m)
        db.add(Attachment(id=i, message_id=i, uploader_id=sender,
                          filename=f"f{i}.jpg", original_filename=f"f{i}.jpg",
                          file_path=f"f{i}.jpg", file_size=size, mime_type=mime,
                          cloudinary_url=f"https://res.cloudinary.com/x/f{i}.jpg"))
    db.add(MessageReaction(message_id=1, user_id=5, emoji="❤️"))
    db.commit()

    out = get_conversation_media(3, limit=500, before_attachment_id=None,
                                 db=db, current_user=me)
    items = out["data"]["items"]
    assert [i["attachment_id"] for i in items] == [1, 4]
    assert items[0]["file_size"] == 2048 and items[0]["mime_type"] == "image/jpeg"
    assert items[0]["sender_name"] == "Sky" and items[0]["is_own"] is False
    assert items[0]["my_reactions"] == ["❤️"]
    assert items[1]["is_own"] is True
    assert out["data"]["has_more"] is False

    with pytest.raises(HTTPException) as e:
        get_conversation_media(3, limit=500, before_attachment_id=None,
                               db=db, current_user=other)
    assert e.value.status_code == 403
