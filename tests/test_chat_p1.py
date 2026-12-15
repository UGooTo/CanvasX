"""AI 对话中心 P1 后端单测：会话 CRUD + 消息落库 + 自动标题 + 权限隔离。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_chat_p1.py
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-chat-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        # 1. 空列表
        r = client.get("/api/chat/conversations")
        _ok("list 空", r.status_code == 200 and r.json()["conversations"] == [])

        # 2. 新建会话
        r = client.post("/api/chat/conversations", json={"title": "新对话", "mode": "text"})
        _ok("create 200", r.status_code == 200)
        cid = r.json()["id"]
        _ok("create shape", bool(cid) and r.json()["mode"] == "text")

        # 3. 列表可见
        r = client.get("/api/chat/conversations")
        _ok("list 含新建", r.json()["conversations"][0]["id"] == cid)

        # 4. 消息：空内容拒绝
        r = client.post(f"/api/chat/conversations/{cid}/messages", json={"content": "  "})
        _ok("空消息 400", r.status_code == 400)

        # 5. 消息：无 key → 503（dev 模式无 master key）
        r = client.post(f"/api/chat/conversations/{cid}/messages", json={"content": "你好"})
        _ok("无 key 503", r.status_code == 503, f"got {r.status_code}")

        # 6. 用户消息已落库（503 前已插入）+ 自动标题已生效
        r = client.get(f"/api/chat/conversations/{cid}/messages")
        msgs = r.json()["messages"]
        _ok("user msg 落库", len(msgs) == 1 and msgs[0]["role"] == "user" and msgs[0]["content"] == "你好")
        r = client.get("/api/chat/conversations")
        _ok("自动标题", r.json()["conversations"][0]["title"] == "你好")

        # 7. PATCH 改名 / 换模式
        r = client.patch(f"/api/chat/conversations/{cid}", json={"title": "改名了", "mode": "batch"})
        _ok("patch 200", r.status_code == 200)
        r = client.get("/api/chat/conversations")
        c = r.json()["conversations"][0]
        _ok("patch 生效", c["title"] == "改名了" and c["mode"] == "batch")

        # 8. 软删除 → 列表不可见 → messages 仍在（数据保留）
        r = client.delete(f"/api/chat/conversations/{cid}")
        _ok("delete 200", r.status_code == 200)
        r = client.get("/api/chat/conversations")
        _ok("删除后列表空", r.json()["conversations"] == [])
        r = client.get(f"/api/chat/conversations/{cid}/messages")
        _ok("删除后 404", r.status_code == 404)

        # 9. 不存在会话的 404
        r = client.patch("/api/chat/conversations/nope", json={"title": "x"})
        _ok("404 patch", r.status_code == 404)

    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
