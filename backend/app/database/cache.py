"""Phase 38: Redis-optional cache / presence / rate-limit layer.

Right store per job, zero-cost first: with no ``REDIS_URL`` (the current
production state) everything runs in-process exactly as before. When a
free Redis (e.g. Upstash) is later configured, the same calls go to Redis
so rate limits / presence / cache are shared across instances. Any Redis
failure (package missing, unreachable, timeout) falls back to memory for a
cooldown period and never crashes a request.

The in-memory rate-limit buckets are exposed as ``memory_buckets`` so
``app.main._request_counts`` can alias them (existing tests clear it).
"""

import threading
import time
from collections import defaultdict

from app.database.config import settings

_lock = threading.Lock()
memory_buckets = defaultdict(list)  # rate limit: key -> [timestamps]
_memory_cache = {}  # key -> (value, expires_at | None)
_memory_presence = {}  # user_id -> expires_at

_redis_client = None
_redis_retry_at = 0.0
_REDIS_COOLDOWN_SECONDS = 30.0


def _redis():
    """Lazy Redis client, or None when unset/unavailable. Never raises."""
    global _redis_client, _redis_retry_at
    url = (getattr(settings, "REDIS_URL", "") or "").strip()
    if not url:
        return None
    if _redis_client is not None:
        return _redis_client
    if time.monotonic() < _redis_retry_at:
        return None
    try:
        import redis  # lazy: app must boot without the package installed

        timeout = float(getattr(settings, "REDIS_SOCKET_TIMEOUT", 0.25) or 0.25)
        client = redis.Redis.from_url(
            url,
            socket_connect_timeout=timeout,
            socket_timeout=timeout,
            decode_responses=True,
        )
        client.ping()
        _redis_client = client
        print("[cache] Redis connected (shared rate-limit/presence/cache)")
        return client
    except Exception as e:  # missing package, bad URL, unreachable, auth
        _redis_retry_at = time.monotonic() + _REDIS_COOLDOWN_SECONDS
        print(f"[cache] Redis unavailable, using in-memory fallback: {e}")
        return None


def _redis_failed():
    global _redis_client, _redis_retry_at
    _redis_client = None
    _redis_retry_at = time.monotonic() + _REDIS_COOLDOWN_SECONDS


def backend_name() -> str:
    return "redis" if _redis() is not None else "memory"


def reset_for_tests():
    global _redis_client, _redis_retry_at
    with _lock:
        memory_buckets.clear()
        _memory_cache.clear()
        _memory_presence.clear()
    _redis_client = None
    _redis_retry_at = 0.0


# --- Rate limiting (sliding window; wired into app.main middleware) ---


def _memory_rate_limit_hit(key: str, now: float, window: int, limit: int) -> bool:
    with _lock:
        bucket = [t for t in memory_buckets[key] if now - t < window]
        if len(bucket) >= limit:
            memory_buckets[key] = bucket
            return True
        bucket.append(now)
        memory_buckets[key] = bucket
        return False


def rate_limit_hit(key: str, now: float, window: int, limit: int) -> bool:
    """True when `key` already made `limit` hits inside `window` seconds.

    Identical sliding-window semantics in both backends. Redis uses a
    sorted set scored by timestamp; a member is only added when allowed,
    matching the in-memory behaviour.
    """
    client = _redis()
    if client is not None:
        try:
            rkey = f"kronizen:rl:{key}"
            pipe = client.pipeline()
            pipe.zremrangebyscore(rkey, "-inf", now - window)
            pipe.zcard(rkey)
            _, count = pipe.execute()
            if count >= limit:
                return True
            pipe = client.pipeline()
            pipe.zadd(rkey, {f"{now:.6f}:{threading.get_ident()}": now})
            pipe.expire(rkey, window)
            pipe.execute()
            return False
        except Exception as e:
            print(f"[cache] Redis rate-limit failed, memory fallback: {e}")
            _redis_failed()
    return _memory_rate_limit_hit(key, now, window, limit)


# --- Cache (string values with optional TTL) ---


def cache_get(key: str):
    client = _redis()
    if client is not None:
        try:
            return client.get(f"kronizen:cache:{key}")
        except Exception:
            _redis_failed()
    with _lock:
        item = _memory_cache.get(key)
        if item is None:
            return None
        value, expires_at = item
        if expires_at is not None and time.monotonic() >= expires_at:
            del _memory_cache[key]
            return None
        return value


def cache_set(key: str, value: str, ttl_seconds=None) -> None:
    client = _redis()
    if client is not None:
        try:
            client.set(f"kronizen:cache:{key}", value, ex=ttl_seconds)
            return
        except Exception:
            _redis_failed()
    with _lock:
        _memory_cache[key] = (
            value,
            time.monotonic() + ttl_seconds if ttl_seconds else None,
        )


def cache_delete(key: str) -> None:
    client = _redis()
    if client is not None:
        try:
            client.delete(f"kronizen:cache:{key}")
            return
        except Exception:
            _redis_failed()
    with _lock:
        _memory_cache.pop(key, None)


# --- Presence heartbeat (TTL key; DB users.is_online stays the record) ---


def presence_heartbeat(user_id: int, ttl_seconds: int = 60) -> None:
    client = _redis()
    if client is not None:
        try:
            client.set(f"kronizen:presence:{user_id}", "1", ex=ttl_seconds)
            return
        except Exception:
            _redis_failed()
    with _lock:
        _memory_presence[int(user_id)] = time.monotonic() + ttl_seconds


def presence_online(user_id: int) -> bool:
    client = _redis()
    if client is not None:
        try:
            return bool(client.exists(f"kronizen:presence:{user_id}"))
        except Exception:
            _redis_failed()
    with _lock:
        expires_at = _memory_presence.get(int(user_id))
        return expires_at is not None and time.monotonic() < expires_at
