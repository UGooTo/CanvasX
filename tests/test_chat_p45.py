"""AI 对话中心 P4/P5 后端单测：图片生成 + 批量生图（mock 网关）。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_chat_p45.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-chat-p45-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db, execute, fetchall  # noqa: E402
from canvasx.main import create_app  # noqa: E402
from canvasx.gateway import Capability, GatewayResult, Usage  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        st = app.state.state
        st.byok_key = "test-key"
        st.mode = "byok"
        # 绑定生图模型（generate-image / generate-batch 需要）
        execute("INSERT INTO settings(key,value,updated_at) VALUES('model.image','gpt-image-1','2026-01-01T00:00:00Z')")

        cid = client.post("/api/chat/conversations", json={"title": "新对话", "mode": "image"}).json()["id"]

        # mock 网关：生图返回 2 个 b64 图片（data:[...]{b64_json}）
        from canvasx.api import chat as chat_mod

        calls = {"n": 0}

        async def fake_image(self, req, ctx):
            calls["n"] += 1
            return GatewayResult(True, data=[
                {"b64_json": "AAAA"},
                {"b64_json": "BBBB"},
            ], usage=Usage(images=2))

        orig = chat_mod.UnifiedGateway.invoke
        chat_mod.UnifiedGateway.invoke = fake_image
        try:
            # 1. 生图（第一次，写缓存）
            r = client.post("/api/chat/generate-image", json={
                "cid": cid, "prompt": "一只猫", "n": 2, "size": "1024x1024"})
        finally:
            chat_mod.UnifiedGateway.invoke = orig

        body = r.json()
        _ok("生图 200", r.status_code == 200, f"got {r.status_code} {body}")
        _ok("生图 ok", body.get("ok") is True)
        _ok("生图落 2 资产", len(body.get("asset_ids", [])) == 2, f"assets={body.get('asset_ids')}")
        _ok("生图调用网关 1 次", calls["n"] == 1, f"calls={calls['n']}")

        # 1b. 同 prompt 第二次 → 命中缓存（不再调网关）
        r2 = client.post("/api/chat/generate-image", json={
            "cid": cid, "prompt": "一只猫", "n": 2, "size": "1024x1024"})
        b2 = r2.json()
        _ok("缓存命中", b2.get("cached") is True and b2.get("ok") is True, f"got {b2.get('cached')}")
        _ok("缓存不调网关", calls["n"] == 1, f"calls={calls['n']}")
        _ok("缓存返回资产", len(b2.get("asset_ids", [])) == 2)

        msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
        kinds = [m["kind"] for m in msgs]
        _ok("生图消息 kind", "image_gen" in kinds, f"kinds={kinds}")
        gen_msg = next(m for m in msgs if m["kind"] == "image_gen")
        payload = json.loads(gen_msg["content"])
        _ok("生图消息含资产", len(payload.get("asset_ids", [])) == 2)

        # 2. 批量生图：mock create_batch 不阻塞（直接调用会走真 batch 表，但 worker 不启动所以不执行）
        r = client.post("/api/chat/generate-batch", json={
            "cid": cid, "platform": "淘宝",
            "skus": [{"sku": "SKU-001", "desc": "黑色保温杯"}, {"sku": "SKU-002", "desc": "白色马克杯"}]})
        bb = r.json()
        _ok("批图 200", r.status_code == 200, f"got {r.status_code} {bb}")
        _ok("批图 ok", bb.get("ok") is True and bb.get("total") == 2)
        bid = bb.get("batch_id", "")
        _ok("批图返回 batch_id", bool(bid))

        msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
        kinds = [m["kind"] for m in msgs]
        _ok("批图消息 kind", "batch_gen" in kinds, f"kinds={kinds}")

        # batch 落库
        from canvasx.db import fetchone
        b = fetchone("SELECT * FROM batch_jobs WHERE id=?", (bid,))
        _ok("batch 落库", b is not None and b["total"] == 2)

        # 3. 生图无 key → 503（清 byok）
        st.byok_key = ""
        st.mode = "vip"
        r = client.post("/api/chat/generate-image", json={"cid": cid, "prompt": "x", "n": 1})
        _ok("生图无 key 503", r.status_code == 503, f"got {r.status_code}")

    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
