"""Phase 47: capped upload reads.

Reading a whole upload into memory before checking its size lets one
oversized file exhaust a small free-tier instance. Read in chunks and
abort as soon as the cap is crossed, so peak memory is cap + one chunk.
"""

from fastapi import HTTPException, UploadFile

_CHUNK = 1024 * 1024


async def read_capped(file: UploadFile, max_bytes: int, label: str = "File") -> bytes:
    parts: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{label} too large (max {max_bytes // (1024 * 1024)}MB)",
            )
        parts.append(chunk)
    return b"".join(parts)


def read_capped_sync(file: UploadFile, max_bytes: int, label: str = "File") -> bytes:
    parts: list[bytes] = []
    total = 0
    while True:
        chunk = file.file.read(_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{label} too large (max {max_bytes // (1024 * 1024)}MB)",
            )
        parts.append(chunk)
    return b"".join(parts)
