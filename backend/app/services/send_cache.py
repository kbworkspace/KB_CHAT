"""Phase 46: in-memory caches for the message-send hot path.

Why: on Render the database may be a network round-trip away (region is
not pinned in render.yaml and DATABASE_URL is dashboard-managed), so every
sequential query in the send path can cost tens-to-hundreds of ms. The
Phase 45 send path still paid, per message: auth JOIN (HTTP), membership+
conversation JOIN, idempotency probe, block/slow-mode probe, INSERT,
conversation UPDATE, COMMIT, plus a pool pre-ping. These caches remove the
read queries from the common case; the write transaction (INSERT + UPDATE
+ COMMIT, one transaction) is unchanged.

Correctness contract (gates are NOT weakened beyond these bounds):
- Membership/role/conversation-flags and DM-block entries live at most
  ``MEMBERSHIP_TTL_S`` (30s). ORM-level member add/remove/role change,
  conversation flag change and block/unblock invalidate immediately via
  SQLAlchemy events (same process; the app is single-instance). Bulk
  ``query.delete()``/``query.update()`` paths bypass ORM events, so for
  those the bound is the TTL: a removed/blocked member can send for at
  most 30s after such a bulk mutation, and only into a conversation that
  still exists (a deleted conversation fails the INSERT's FK on Postgres).
- Slow-mode last-send stamps are written by every successful send through
  the shared service (HTTP and WS), so within the slow window they are
  authoritative for this process. A message inserted by a path that does
  not go through the service (scheduled/agent) is not stamped; the first
  send after a restart falls back to the DB probe. Worst case is one
  under-enforced slow-mode window, never a bypass of membership/block.
- The client_id replay cache only ever returns a message this process
  already accepted and committed, keyed by (sender, conversation,
  client_id); it cannot fabricate or cross users. TTL 10 min, bounded.
  After a restart the DB unique index + probe path is the authority.

All caches are process-local dicts guarded by one lock; entries are plain
data (no ORM objects), so no session/expiry hazards.
"""

import threading
import time

MEMBERSHIP_TTL_S = 30.0
BLOCK_TTL_S = 30.0
REPLAY_TTL_S = 600.0
REPLAY_MAX_ENTRIES = 2048
_MEMBERSHIP_MAX_ENTRIES = 4096

_lock = threading.Lock()
# (conv_id, user_id) -> (expires_at, entry dict)
_membership: dict = {}
# (conv_id, user_id) -> (expires_at, blocked bool)
_block: dict = {}
# (conv_id, user_id) -> last successful send epoch (slow mode)
_last_send: dict = {}
# (sender_id, conv_id, client_id) -> (expires_at, message dict)
_replay: dict = {}


def _now() -> float:
    return time.time()


# --- membership / role / conversation flags -------------------------------


def get_membership(conv_id: int, user_id: int):
    """Cached {role, is_group, only_admins, slow_seconds, conv_title} or None."""
    with _lock:
        hit = _membership.get((conv_id, user_id))
        if hit is None:
            return None
        expires, entry = hit
        if expires <= _now():
            _membership.pop((conv_id, user_id), None)
            return None
        return entry


def put_membership(conv_id: int, user_id: int, entry: dict) -> None:
    with _lock:
        if len(_membership) >= _MEMBERSHIP_MAX_ENTRIES:
            _membership.clear()
        _membership[(conv_id, user_id)] = (_now() + MEMBERSHIP_TTL_S, entry)


def invalidate_membership(conv_id: int, user_id: int = None) -> None:
    """Drop one member's entry, or every entry for a conversation."""
    with _lock:
        if user_id is not None:
            _membership.pop((conv_id, user_id), None)
            _block.pop((conv_id, user_id), None)
            return
        for key in [k for k in _membership if k[0] == conv_id]:
            del _membership[key]
        for key in [k for k in _block if k[0] == conv_id]:
            del _block[key]


# --- DM block ---------------------------------------------------------------


def get_blocked(conv_id: int, user_id: int):
    """Cached blocked-bool for a DM send, or None if unknown/expired."""
    with _lock:
        hit = _block.get((conv_id, user_id))
        if hit is None:
            return None
        expires, blocked = hit
        if expires <= _now():
            _block.pop((conv_id, user_id), None)
            return None
        return blocked


def put_blocked(conv_id: int, user_id: int, blocked: bool) -> None:
    with _lock:
        _block[(conv_id, user_id)] = (_now() + BLOCK_TTL_S, bool(blocked))


def invalidate_blocks() -> None:
    """Block/unblock is rare; dropping the whole (small) cache is simplest
    and can never leave a stale 'not blocked' behind."""
    with _lock:
        _block.clear()


# --- slow mode ---------------------------------------------------------------


def get_last_send(conv_id: int, user_id: int):
    with _lock:
        return _last_send.get((conv_id, user_id))


def put_last_send(conv_id: int, user_id: int, epoch: float) -> None:
    with _lock:
        if len(_last_send) >= _MEMBERSHIP_MAX_ENTRIES:
            _last_send.clear()
        _last_send[(conv_id, user_id)] = epoch


# --- client_id replay ---------------------------------------------------------


def get_replay(sender_id: int, conv_id: int, client_id: str):
    with _lock:
        hit = _replay.get((sender_id, conv_id, client_id))
        if hit is None:
            return None
        expires, msg = hit
        if expires <= _now():
            _replay.pop((sender_id, conv_id, client_id), None)
            return None
        return msg


def put_replay(sender_id: int, conv_id: int, client_id: str, msg: dict) -> None:
    if not client_id:
        return
    with _lock:
        if len(_replay) >= REPLAY_MAX_ENTRIES:
            # FIFO-ish: dicts keep insertion order; drop the oldest quarter.
            for key in list(_replay)[: REPLAY_MAX_ENTRIES // 4]:
                del _replay[key]
        _replay[(sender_id, conv_id, client_id)] = (_now() + REPLAY_TTL_S, msg)


def clear_all() -> None:
    """Tests / emergency: drop every cache."""
    with _lock:
        _membership.clear()
        _block.clear()
        _last_send.clear()
        _replay.clear()


# --- invalidation wiring -------------------------------------------------------
# ORM events fire on flush inside the mutating request, in this process.
# They only drop cache entries (no DB work), so they cannot fail a write.

_listeners_registered = False


def register_invalidation_listeners() -> None:
    global _listeners_registered
    if _listeners_registered:
        return
    _listeners_registered = True
    from sqlalchemy import event

    from app.models.conversation import Conversation, ConversationMember
    from app.models.user import BlockedUser

    def _member_changed(mapper, connection, target):
        invalidate_membership(target.conversation_id, target.user_id)

    def _conv_changed(mapper, connection, target):
        invalidate_membership(target.id)

    def _block_changed(mapper, connection, target):
        invalidate_blocks()

    for action in ("after_insert", "after_update", "after_delete"):
        event.listen(ConversationMember, action, _member_changed)
        event.listen(BlockedUser, action, _block_changed)
    # Conversation flags (only_admins / slow mode / title) ride in the
    # membership entry; any conversation update drops its entries. Note:
    # the send path itself bulk-updates conversations.updated_at with
    # synchronize_session=False, which does NOT fire ORM events, so sends
    # do not self-invalidate.
    event.listen(Conversation, "after_update", _conv_changed)
    event.listen(Conversation, "after_delete", _conv_changed)
