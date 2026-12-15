"""P3-P5 真实冒烟：附件视觉分析 + 图片生成 + 批量生图。

用法：CANVASX_DEV_MASTER_KEY=sk-xxx apps/sidecar/.venv/Scripts/python.exe tests/smoke_chat_p345.py
"""
from __future__ import annotations

import base64
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

KEY = os.getenv("CANVASX_DEV_MASTER_KEY", "")
if not KEY:
    print("SKIP: 未设置 CANVASX_DEV_MASTER_KEY")
    raise SystemExit(0)

TMP = tempfile.mkdtemp(prefix="canvasx-smoke-p345-")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_health(port: int, timeout: float = 25) -> bool:
    import httpx
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=2).status_code == 200:
                return True
        except Exception:
            pass
        time.sleep(0.3)
    return False


def _png(w=200, h=200, color=(120, 180, 240)) -> bytes:
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, format="PNG")
    return buf.getvalue()


def main() -> None:
    port = free_port()
    env = {**os.environ, "CANVASX_DATA_DIR": TMP, "CANVASX_DEV_MODE": "1",
           "CANVASX_DEV_MASTER_KEY": KEY, "CANVASX_SIDECAR_HOST": "127.0.0.1",
           "CANVASX_SIDECAR_PORT": str(port)}
    proc = subprocess.Popen([str(ROOT / "apps" / "sidecar" / ".venv" / "Scripts" / "python.exe"), "run.py"],
                            cwd=str(ROOT / "apps" / "sidecar"), env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    import httpx
    ok = False
    try:
        if not wait_health(port):
            print("FAIL: sidecar 未就绪"); return
        base = f"http://127.0.0.1:{port}"
        client = httpx.Client(timeout=180)

        # 绑定模型（vision 用 gemini 省钱版，image 用可用的生图模型）
        # 先拉模型目录，挑一个 image_sync
        models = client.get(f"{base}/api/models").json().get("data", []) if False else []
        # 用 settings/models 绑定
        client.post(f"{base}/api/settings/models", json={"chat": "gpt-4o-mini", "vision": "gemini-3.1-flash-lite"})

        cid = client.post(f"{base}/api/chat/conversations", json={"title": "新对话", "mode": "text"}).json()["id"]
        print("[1] 会话", cid)

        # 视觉分析：传一张纯色图，让 gemini 描述
        png = _png(300, 200, (230, 40, 40))
        att = client.post(f"{base}/api/chat/attachments", json={
            "cid": cid, "name": "red.png", "mime": "image/png",
            "data_base64": base64.b64encode(png).decode()}).json()["attachment"]
        print("[2] 图片附件", att["id"], "kind=", att["kind"])
        r = client.post(f"{base}/api/chat/analyze", json={
            "cid": cid, "asset_id": att["id"], "question": "这张图的主色是什么？"}).json()
        print("[3] 视觉分析 via=", r.get("via"), "answer=", (r.get("answer") or "")[:60])
        vision_ok = r.get("ok") and r.get("via") == "vision" and bool(r.get("answer"))
        print("    vision", "PASS" if vision_ok else "FAIL")

        # 文档本地抽取（零算力）
        txt = "CanvasX 支持电商批量出图与详情图生成。".encode()
        att2 = client.post(f"{base}/api/chat/attachments", json={
            "cid": cid, "name": "说明.txt", "mime": "text/plain",
            "data_base64": base64.b64encode(txt).decode()}).json()["attachment"]
        doc_ok = att2.get("has_text") and "CanvasX" in att2.get("summary", "")
        print("[4] 文档抽取", "PASS" if doc_ok else "FAIL")

        # 生图：需要 image 模型绑定，先查目录
        cat = client.get(f"{base}/api/models").json().get("models") or []
        img_model = next((m["model_id"] for m in cat if m.get("capability") == "image_sync"), "")
        if img_model:
            client.post(f"{base}/api/settings/models", json={"image": img_model})
            r = client.post(f"{base}/api/chat/generate-image", json={
                "cid": cid, "prompt": "一只戴着红围巾的白色小猫，电商产品图", "n": 1, "size": "1024x1024"}, timeout=180).json()
            img_ok = r.get("ok") and len(r.get("asset_ids", [])) >= 1
            print(f"[5] 生图 model={img_model}", "PASS" if img_ok else f"FAIL: {r.get('error','')[:80]}")
        else:
            img_ok = False
            print("[5] 生图 SKIP（无 image_sync 模型）")

        # 批图
        if img_model:
            r = client.post(f"{base}/api/chat/generate-batch", json={
                "cid": cid, "platform": "淘宝",
                "skus": [{"sku": "SKU-001", "desc": "黑色保温杯"}]}).json()
            batch_ok = r.get("ok") and bool(r.get("batch_id"))
            print("[6] 批图", "PASS" if batch_ok else f"FAIL: {r}")
        else:
            batch_ok = False
            print("[6] 批图 SKIP")

        ok = vision_ok and doc_ok and img_ok and batch_ok
        print("SMOKE", "PASS" if ok else "FAIL")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
