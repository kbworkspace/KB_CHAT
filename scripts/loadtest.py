"""Phase 47 local load test: simulated concurrent send/read.

Runs the real FastAPI app in-process (TestClient) against a throwaway
SQLite DB. This measures app/DB code cost only — it does NOT simulate
Render free-tier CPU, network latency to India, or Postgres. Use it to
compare before/after code changes, not as a production capacity claim.

Usage: python scripts/loadtest.py [--users 50] [--messages 5]
"""

import argparse
import os
import statistics
import sys
import tempfile
import threading
import time

_dir = tempfile.mkdtemp(prefix="kb_load_db_")
os.environ["DATABASE_URL"] = f"sqlite:///{_dir}/load.db"
for _v in ("RESEND_API_KEY", "BREVO_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS"):
    os.environ.setdefault(_v, "")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.database.connection import SessionLocal, create_tables  # noqa: E402
from app.auth.security import create_access_token  # noqa: E402
from app.models.user import User  # noqa: E402
from app.models.conversation import Conversation, ConversationMember  # noqa: E402

create_tables()


def seed(users: int):
    db = SessionLocal()
    try:
        rows = [
            User(username=f"load{i}", email=f"load{i}@ex.com",
                 display_name=f"Load {i}", hashed_password="x", is_active=True)
            for i in range(users)
        ]
        db.add_all(rows)
        db.commit()
        conv = Conversation(title="Load group", is_group=True, created_by=rows[0].id)
        db.add(conv)
        db.commit()
        db.add_all([ConversationMember(conversation_id=conv.id, user_id=u.id,
                                       role="owner" if i == 0 else "member")
                    for i, u in enumerate(rows)])
        db.commit()
        return conv.id, [create_access_token({"sub": str(u.id)}) for u in rows]
    finally:
        db.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--users", type=int, default=50)
    ap.add_argument("--messages", type=int, default=5)
    args = ap.parse_args()
    conv_id, tokens = seed(args.users)
    send_ms, read_ms, errors = [], [], []
    lock = threading.Lock()

    def worker(idx, token):
        client = TestClient(app)
        headers = {"Authorization": f"Bearer {token}"}
        for m in range(args.messages):
            t0 = time.perf_counter()
            r = client.post(f"/api/conversations/{conv_id}/messages",
                            json={"content": f"load {idx}-{m}",
                                  "client_id": f"load-{idx}-{m}"},
                            headers=headers)
            dt = (time.perf_counter() - t0) * 1000
            with lock:
                (send_ms if r.status_code in (200, 201) else errors).append(
                    dt if r.status_code in (200, 201) else r.status_code)
            t0 = time.perf_counter()
            r = client.get(f"/api/conversations/{conv_id}/messages?limit=30",
                           headers=headers)
            dt = (time.perf_counter() - t0) * 1000
            with lock:
                (read_ms if r.status_code == 200 else errors).append(
                    dt if r.status_code == 200 else r.status_code)

    threads = [threading.Thread(target=worker, args=(i, t))
               for i, t in enumerate(tokens)]
    start = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    wall = time.perf_counter() - start

    def stats(name, xs):
        if not xs:
            print(f"{name}: none")
            return
        xs = sorted(xs)
        print(f"{name}: n={len(xs)} mean={statistics.mean(xs):.1f}ms "
              f"p50={xs[len(xs)//2]:.1f}ms p95={xs[int(len(xs)*0.95)-1]:.1f}ms "
              f"max={xs[-1]:.1f}ms")

    print(f"users={args.users} messages/user={args.messages} wall={wall:.2f}s "
          f"errors={len(errors)} {errors[:5]}")
    stats("send", send_ms)
    stats("read", read_ms)
    print(f"throughput: {(len(send_ms)+len(read_ms))/wall:.0f} req/s (in-process)")


if __name__ == "__main__":
    main()
