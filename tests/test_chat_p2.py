"""AI 对话中心 P2 后端单测：SSE 流式端点。

覆盖：
  A. 无 key → 503（且不落任何消息）
  B. 有 key 但未绑定聊天模型 → 400（且不落任何消息）
  C. 正常流式：逐块 delta → done+usage，结束后一次性落 user/assistant 消息 + 记账
  D. 上游报错：error 事件 → 落 error 消息
  E. 空内容 → 400

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_chat_p2.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-chat-p2-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"
# 不注入 DEV_MASTER_KEY：默认无凭据（A 用例）；C/D 用例通过 byok 内存态注入假 key。

from canvasx.db import init_db, execute, fetchall  # noqa: E402
from canvasx.main import create_app  # noqa: E402
from canvasx.gateway.base import StreamEvent  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _sse_events(client, body: dict) -> list[dict]:
    """POST /api/chat/stream 并解析 SSE 事件序列。"""
    with client.stream("POST", "/api/chat/stream", json=body) as r:
        events: list[dict] = []
        for line in r.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
        return events


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        cid = client.post("/api/chat/conversations", json={"title": "新对话", "mode": "text"}).json()["id"]

        # A. 无 key → 503，且不落消息
        r = client.post("/api/chat/stream", json={"cid": cid, "content": "你好"})
        _ok("A 无 key 503", r.status_code == 503, f"got {r.status_code}")
        msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
        _ok("A 不落消息", msgs == [])

        # 注入 byok 假 key（内存态，模拟已配置凭据）
        st = app.state.state
        st.byok_key = "test-key"
        st.mode = "byok"

        # B. 未绑定模型 → 400
        r = client.post("/api/chat/stream", json={"cid": cid, "content": "你好"})
        _ok("B 无模型 400", r.status_code == 400, f"got {r.status_code}")

        # 绑定 chat 模型
        execute("INSERT INTO settings(key,value,updated_at) VALUES('model.chat','gpt-4o-mini','2026-01-01T00:00:00Z')")

        # C. 正常流式：monkeypatch 网关 stream
        from canvasx.api import chat as chat_mod

        async def fake_stream(self, req, ctx):
            yield StreamEvent(delta="你")
            yield StreamEvent(delta="好")
            yield StreamEvent(delta="，世界")
            yield StreamEvent(done=True, usage={"prompt_tokens": 11, "completion_tokens": 7})

        orig_stream = chat_mod.UnifiedGateway.stream
        chat_mod.UnifiedGateway.stream = fake_stream
        try:
            events = _sse_events(client, {"cid": cid, "content": "打个招呼"})
        finally:
            chat_mod.UnifiedGateway.stream = orig_stream

        deltas = "".join(e.get("delta", "") for e in events)
        done = next((e for e in events if e.get("done")), None)
        _ok("C delta 拼接", deltas == "你好，世界", f"got {deltas!r}")
        _ok("C done 事件", bool(done), f"events={events}")
        _ok("C usage 透传", (done or {}).get("usage", {}).get("prompt_tokens") == 11)
        _ok("C 无 error", not any(e.get("error") for e in events))

        msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
        roles = [m["role"] for m in msgs]
        _ok("C 落两条", roles == ["user", "assistant"], f"got {roles}")
        am = msgs[1]
        _ok("C assistant 文本", am["content"] == "你好，世界" and am["kind"] == "text")
        _ok("C assistant usage", am["usage"] and json.loads(am["usage"]).get("completion_tokens") == 7)
        conv = client.get("/api/chat/conversations").json()["conversations"][0]
        _ok("C 自动标题", conv["title"] == "打个招呼")

        # D. 上游报错 → error 事件 + error 消息落库
        async def fake_err(self, req, ctx):
            yield StreamEvent(delta="部分")
            yield StreamEvent(error="上游 500 了")

        chat_mod.UnifiedGateway.stream = fake_err
        try:
            events = _sse_events(client, {"cid": cid, "content": "再问一次"})
        finally:
            chat_mod.UnifiedGateway.stream = orig_stream
        _ok("D error 事件", any(e.get("error") == "上游 500 了" for e in events))
        msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
        last = msgs[-1]
        _ok("D error 落库", last["role"] == "assistant" and last["kind"] == "error" and "500" in last["content"])

        # E. 空内容 → 400
        r = client.post("/api/chat/stream", json={"cid": cid, "content": "   "})
        _ok("E 空内容 400", r.status_code == 400, f"got {r.status_code}")

    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
