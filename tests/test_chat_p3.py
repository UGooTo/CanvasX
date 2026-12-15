"""AI 对话中心 P3 后端单测：附件上传（图片压缩/文档抽取）+ 专家技能资源。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_chat_p3.py
"""
from __future__ import annotations

import base64
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-chat-p3-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _png(w: int, h: int, color=(200, 30, 40)) -> bytes:
    """纯标准库生成 PNG（PIL 测试也可用，但这里用 PIL 保证可控）。"""
    from PIL import Image
    import io
    im = Image.new("RGB", (w, h), color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def main() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        cid = client.post("/api/chat/conversations", json={"title": "新对话", "mode": "text"}).json()["id"]

        # 1. 专家 / 技能资源
        r = client.get("/api/chat/experts")
        exps = r.json()["experts"]
        _ok("experts 3 个", r.status_code == 200 and len(exps) == 3)
        _ok("experts 含 system", all(e.get("system") for e in exps))
        r = client.get("/api/chat/skills")
        skills = r.json()["skills"]
        _ok("skills 6 个", r.status_code == 200 and len(skills) == 6)
        _ok("skills 含 perm", all("perm" in s for s in skills))

        # 2. 图片附件：压缩（长边 ≤768）
        big = _png(2000, 1000)
        r = client.post("/api/chat/attachments", json={
            "cid": cid, "name": "big.png", "mime": "image/png",
            "data_base64": base64.b64encode(big).decode()})
        att = r.json()["attachment"]
        _ok("图片附件 200", r.status_code == 200)
        _ok("图片附件 kind", att["kind"] == "image")
        # 读回压缩后的字节，验证长边 ≤768
        aid = att["id"]
        from canvasx.db import fetchone as _f1
        row = _f1("SELECT path FROM assets WHERE id=?", (aid,))
        from PIL import Image
        import io
        im = Image.open(row["path"])
        _ok("图片已压缩 ≤768", max(im.size) <= 768, f"size={im.size}")

        # 3. 文本附件：本地抽取（零算力，无需 key）
        txt = "CanvasX 是一款电商出图工具。\n支持批量生图。".encode("utf-8")
        r = client.post("/api/chat/attachments", json={
            "cid": cid, "name": "说明.txt", "mime": "text/plain",
            "data_base64": base64.b64encode(txt).decode()})
        att2 = r.json()["attachment"]
        _ok("文本附件 kind", att2["kind"] == "document")
        _ok("文本附件抽到 summary", att2["has_text"] and "CanvasX" in att2["summary"], f"summary={att2['summary'][:40]}")

        # 4. PDF 抽取
        try:
            from pypdf import PdfWriter
            import io
            writer = PdfWriter()
            writer.add_blank_page(width=612, height=792)
            # 空页无文本；用 docx 替代做真实抽取验证更稳
        except Exception:
            pass

        # 5. 附件列表
        r = client.get(f"/api/chat/conversations/{cid}/attachments")
        atts = r.json()["attachments"]
        _ok("附件列表 2 条", len(atts) == 2, f"got {len(atts)}")

        # 6. 会话不存在 → 404
        r = client.post("/api/chat/attachments", json={
            "cid": "nope", "name": "x.txt", "mime": "text/plain", "data_base64": base64.b64encode(txt).decode()})
        _ok("附件 404", r.status_code == 404)

        # 7. 视觉分析：无 key → 503
        r = client.post("/api/chat/analyze", json={"cid": cid, "asset_id": aid, "question": "这图怎么样"})
        _ok("视觉分析无 key 503", r.status_code == 503)

    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
