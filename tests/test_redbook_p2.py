"""红绿书 P2 后端测试：文案 / 封面优先并发生图 / 重绘 / 失败隔离 / 取消 / 恢复 / QA / 缓存。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_redbook_p2.py
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-redbook-p2-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"
os.environ["CANVASX_REDBOOK_CONCURRENCY"] = "2"

from canvasx.db import execute, fetchone, init_db  # noqa: E402
from canvasx.gateway import Capability, GatewayResult, Usage  # noqa: E402
from canvasx.main import create_app  # noqa: E402
from canvasx.redbook import orchestrator, service, store  # noqa: E402
from canvasx.redbook.models import OutlinePage  # noqa: E402

PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9ZcAAAAASUVORK5CYII="

OUTLINE = {
    "title": "秋季显白美甲", "subtitle": "黄皮救星", "keywords": ["美甲", "显白"],
    "pages": [
        {"type": "cover", "title": "封面标题", "subtitle": "副标题", "content": "封面文案", "visual": "封面图"},
        {"type": "content", "title": "第一页", "content": "正文一", "visual": "图一"},
        {"type": "content", "title": "第二页", "content": "正文二", "visual": "图二"},
        {"type": "summary", "title": "总结", "content": "收藏", "visual": "图三"},
    ],
}

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _wait(client, sid: str, pred, timeout: float = 10.0) -> dict:
    end = time.time() + timeout
    last: dict = {}
    while time.time() < end:
        r = client.get(f"/api/redbook/sessions/{sid}")
        if r.status_code == 200:
            last = r.json()
            if pred(last):
                return last
        time.sleep(0.04)
    return last


def _wait_idle(client, sid: str, timeout: float = 10.0) -> dict:
    end = time.time() + timeout
    last: dict = {}
    while time.time() < end:
        r = client.get(f"/api/redbook/sessions/{sid}")
        if r.status_code == 200:
            last = r.json()
            if not orchestrator.is_generating(sid) and not orchestrator.is_content_running(sid):
                return last
        time.sleep(0.04)
    return last


def _events(client, sid: str) -> list[str]:
    r = client.get(f"/api/redbook/sessions/{sid}/events")
    return [e["event"] for e in r.json().get("events", [])]


class FakeGW:
    calls: list = []
    outline_data: dict = OUTLINE
    image_delay: float = 0.0
    active: int = 0
    max_active: int = 0
    fail_prompt_substr: str = ""
    qa_fail_substr: str = ""
    qa_failed_once: set = set()

    def __init__(self, settings):
        self.settings = settings

    @classmethod
    def reset(cls, outline: dict | None = None) -> None:
        cls.calls = []
        cls.outline_data = outline or OUTLINE
        cls.image_delay = 0.0
        cls.active = 0
        cls.max_active = 0
        cls.fail_prompt_substr = ""
        cls.qa_fail_substr = ""
        cls.qa_failed_once = set()

    async def invoke(self, req, ctx):
        FakeGW.calls.append(req)
        if req.capability == Capability.IMAGE_SYNC:
            FakeGW.active += 1
            FakeGW.max_active = max(FakeGW.max_active, FakeGW.active)
            try:
                if FakeGW.image_delay:
                    await asyncio.sleep(FakeGW.image_delay)
                if FakeGW.fail_prompt_substr:
                    m = re.search(r"页面内容：(.*?)\n用户原始需求", req.prompt or "", re.S)
                    page_part = m.group(1) if m else (req.prompt or "")
                    if FakeGW.fail_prompt_substr in page_part:
                        return GatewayResult(False, error="page boom")
                return GatewayResult(True, data=[{"b64_json": PNG_B64}],
                                     usage=Usage(images=1, raw={"images": 1}))
            finally:
                FakeGW.active -= 1
        if req.capability == Capability.CHAT:
            text = json.dumps(req.messages or [], ensure_ascii=False) if req.messages else (req.prompt or "")
            if req.model == "fake-vision":
                if "检查这张" in text:
                    if FakeGW.qa_fail_substr and FakeGW.qa_fail_substr in text:
                        key = "qa|" + FakeGW.qa_fail_substr
                        if key not in FakeGW.qa_failed_once:
                            FakeGW.qa_failed_once.add(key)
                            return GatewayResult(True, data=json.dumps(
                                {"pass": False, "score": 60, "issues": ["文字不清晰"]}), usage=Usage(raw={}))
                    return GatewayResult(True, data=json.dumps(
                        {"pass": True, "score": 95, "issues": []}), usage=Usage(raw={}))
                return GatewayResult(True, data=json.dumps({
                    "palette": ["#fff"], "typography": "sans", "layout": "grid",
                    "motifs": [], "mood": "fresh", "lighting": "soft", "notes": "",
                }), usage=Usage(raw={}))
            if "copywriting" in text:
                return GatewayResult(True, data=json.dumps({
                    "titles": ["标题1", "标题2", "标题3"], "copywriting": "正文内容",
                    "tags": ["美甲", "显白"],
                }, ensure_ascii=False), usage=Usage(prompt_tokens=5, completion_tokens=5, raw={}))
            return GatewayResult(True, data=json.dumps(FakeGW.outline_data, ensure_ascii=False),
                                 usage=Usage(prompt_tokens=5, completion_tokens=5, raw={}))
        return GatewayResult(False, error="unsupported capability")


def _new_session(client, topic: str, page_count: int = 4) -> tuple[str, dict]:
    r = client.post("/api/redbook/sessions", json={"topic": topic, "pageCount": page_count, "stylePreset": "fresh"})
    if r.status_code != 201:
        raise RuntimeError(f"create failed {r.status_code}: {r.text[:200]}")
    sid = r.json()["id"]
    s = _wait(client, sid, lambda x: x.get("stage") == "outline" and x.get("status") == "done")
    return sid, s


def main() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_service_gw = service.UnifiedGateway
    orig_orch_gw = orchestrator.UnifiedGateway
    service.UnifiedGateway = FakeGW  # type: ignore[assignment]
    orchestrator.UnifiedGateway = FakeGW  # type: ignore[assignment]

    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.image", "fake-image", "2026-01-01T00:00:00+00:00"))
            execute("DELETE FROM settings WHERE key=?", ("model.vision",))

            # ── 1) 文案生成 + 缓存 ──────────────────────────────
            FakeGW.reset()
            sid, s = _new_session(client, "文案测试主题")
            _ok("outline created", len(s["pages"]) == 4)
            FakeGW.calls.clear()
            r = client.post(f"/api/redbook/sessions/{sid}/content")
            _ok("content 202", r.status_code == 202, f"got {r.status_code} {r.text[:100]}")
            s = _wait(client, sid, lambda x: x.get("content") is not None)
            _ok("content filled", bool(s.get("content")) and len(s["content"]["titles"]) == 3
                and s["content"]["copywriting"] == "正文内容")
            _ok("content event", "content_done" in _events(client, sid))
            chat_calls = len([c for c in FakeGW.calls if c.capability == Capability.CHAT])
            r = client.post(f"/api/redbook/sessions/{sid}/content")
            _wait_idle(client, sid)
            chat_calls2 = len([c for c in FakeGW.calls if c.capability == Capability.CHAT])
            _ok("content cache hit", r.status_code == 202 and chat_calls2 == chat_calls,
                f"before={chat_calls} after={chat_calls2}")

            # ── 2) 封面优先 + 并发 + 资产落库 ───────────────────
            FakeGW.reset()
            FakeGW.image_delay = 0.08
            sid, s = _new_session(client, "并发生图测试")
            FakeGW.calls.clear()
            r = client.post(f"/api/redbook/sessions/{sid}/generate", json={})
            _ok("generate 202", r.status_code == 202, f"got {r.status_code} {r.text[:100]}")
            s = _wait(client, sid, lambda x: x.get("stage") == "result" and x.get("status") in ("done", "failed"))
            s = _wait_idle(client, sid)
            _ok("generate all ok", s["status"] == "done" and all(p["status"] == "ok" for p in s["pages"]),
                f"status={s['status']} pages={[p['status'] for p in s['pages']]}")
            img_calls = [c for c in FakeGW.calls if c.capability == Capability.IMAGE_SYNC]
            _ok("generate 4 image calls", len(img_calls) == 4, f"got {len(img_calls)}")
            _ok("cover first", bool(img_calls) and "页面类型：cover" in (img_calls[0].prompt or ""))
            _ok("cover no ref", bool(img_calls) and len(img_calls[0].images) == 0)
            _ok("content uses cover ref", len(img_calls) > 1 and len(img_calls[1].images) == 1)
            _ok("concurrency reached 2", FakeGW.max_active >= 2, f"max_active={FakeGW.max_active}")
            _ok("assets persisted", all(p["assetId"] for p in s["pages"]) and all(
                Path(fetchone("SELECT path FROM assets WHERE id=?", (p["assetId"],))["path"]).exists()
                for p in s["pages"]))
            _ok("generation events", all(e in _events(client, sid) for e in ("generation_start", "style_bible_done", "generation_done")))
            _ok("qa skipped without vision", all(p["qa"] is None for p in s["pages"]))
            old_assets = [p["assetId"] for p in s["pages"]]

            # ── 3) 单页重绘只改目标页 ───────────────────────────
            FakeGW.calls.clear()
            r = client.post(f"/api/redbook/sessions/{sid}/pages/1/regenerate", json={})
            _ok("regenerate 202", r.status_code == 202, f"got {r.status_code} {r.text[:100]}")
            _wait(client, sid, lambda x: x["pages"][1]["assetId"] not in ("", old_assets[1]))
            s = _wait_idle(client, sid)
            _ok("regenerate changed target", s["pages"][1]["assetId"] != old_assets[1])
            _ok("regenerate kept others", all(s["pages"][i]["assetId"] == old_assets[i] for i in (0, 2, 3)))
            _ok("regenerate one call", len([c for c in FakeGW.calls if c.capability == Capability.IMAGE_SYNC]) == 1)
            _ok("regenerate attempts 2", s["pages"][1]["attempts"] == 2)
            _ok("regenerate event", "page_regenerated" in _events(client, sid))

            # ── 4) 失败隔离 + 失败页重试 ─────────────────────────
            fail_outline = {
                "title": "失败隔离", "subtitle": "", "keywords": [],
                "pages": [
                    {"type": "cover", "title": "封面", "content": "封面", "visual": ""},
                    {"type": "content", "title": "失败页", "content": "这一页会失败", "visual": ""},
                    {"type": "content", "title": "正常页", "content": "正常", "visual": ""},
                    {"type": "summary", "title": "总结", "content": "总结", "visual": ""},
                ],
            }
            FakeGW.reset(outline=fail_outline)
            FakeGW.fail_prompt_substr = "失败页"
            sid_f, _ = _new_session(client, "失败隔离测试")
            r = client.post(f"/api/redbook/sessions/{sid_f}/generate", json={})
            _ok("fail gen 202", r.status_code == 202)
            s = _wait(client, sid_f, lambda x: x.get("stage") == "result")
            s = _wait_idle(client, sid_f)
            _ok("fail isolated", s["pages"][1]["status"] == "failed" and "page boom" in s["pages"][1]["error"]
                and s["pages"][0]["status"] == "ok" and s["pages"][2]["status"] == "ok")
            _ok("fail session status", s["status"] == "failed" and "页生成失败" in s["error"])
            FakeGW.fail_prompt_substr = ""
            r = client.post(f"/api/redbook/sessions/{sid_f}/pages/1/regenerate", json={})
            _wait(client, sid_f, lambda x: x["pages"][1]["status"] == "ok")
            s = _wait_idle(client, sid_f)
            _ok("fail retry fixed", s["status"] == "done" and all(p["status"] == "ok" for p in s["pages"]))

            # ── 5) 取消：保留已完成页，409 防重复提交 ─────────────
            FakeGW.reset()
            FakeGW.image_delay = 0.5
            sid_c, _ = _new_session(client, "取消测试")
            r = client.post(f"/api/redbook/sessions/{sid_c}/generate", json={})
            _ok("cancel gen 202", r.status_code == 202)
            r2 = client.post(f"/api/redbook/sessions/{sid_c}/generate", json={})
            _ok("generate while running 409", r2.status_code == 409, f"got {r2.status_code}")
            s = _wait(client, sid_c, lambda x: x["pages"][0]["status"] == "ok" and any(
                p["status"] == "generating" for p in x["pages"]), timeout=6.0)
            r = client.post(f"/api/redbook/sessions/{sid_c}/cancel")
            _ok("cancel ok", r.status_code == 200 and r.json().get("cancelled") is True, f"got {r.text[:120]}")
            s = _wait_idle(client, sid_c)
            _ok("cancel status", s["status"] == "cancelled" and s["stage"] == "result")
            _ok("cancel kept cover", s["pages"][0]["status"] == "ok" and bool(s["pages"][0]["assetId"]))
            _ok("cancel no generating left", all(p["status"] != "generating" for p in s["pages"]))
            FakeGW.image_delay = 0.0

            # ── 6) 断点恢复（启动扫描 + GET 惰性修复）────────────
            row = store.create_session("dev|local", "恢复测试", "fresh", 2, [])
            store.replace_pages(row["id"], [OutlinePage(idx=0, type="cover", title="封面"), OutlinePage(idx=1, type="content", title="内容")])
            store.patch_session(row["id"], "dev|local", stage="generating", status="running")
            store.update_page(row["id"], 0, status="generating")
            n = orchestrator.recover_stale_sessions()
            page0 = next(p for p in store.list_pages(row["id"]) if p["idx"] == 0)
            row2 = store.get_session_row(row["id"])
            _ok("recover stale", n >= 1 and page0["status"] == "failed" and "上次生成中断" in page0["error"])
            _ok("recover stage", row2["stage"] == "outline" and row2["status"] == "failed")

            row3 = store.create_session("dev|local", "惰性恢复", "fresh", 2, [])
            store.replace_pages(row3["id"], [OutlinePage(idx=0, type="cover", title="封面"), OutlinePage(idx=1, type="content", title="内容")])
            store.patch_session(row3["id"], "dev|local", stage="generating", status="running")
            store.update_page(row3["id"], 1, status="qa")
            s3 = client.get(f"/api/redbook/sessions/{row3['id']}").json()
            _ok("lazy repair", s3["pages"][1]["status"] == "failed" and s3["status"] == "failed")

            # ── 7) 视觉 QA：失败自动纠正重绘 1 次 ───────────────
            qa_outline = {
                "title": "质检测试", "subtitle": "", "keywords": [],
                "pages": [
                    {"type": "cover", "title": "封面", "content": "封面", "visual": ""},
                    {"type": "content", "title": "需要质检页", "content": "需要质检", "visual": ""},
                    {"type": "content", "title": "普通页", "content": "普通", "visual": ""},
                    {"type": "summary", "title": "总结", "content": "总结", "visual": ""},
                ],
            }
            FakeGW.reset(outline=qa_outline)
            FakeGW.qa_fail_substr = "需要质检"
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.vision", "fake-vision", "2026-01-01T00:00:00+00:00"))
            sid_q, _ = _new_session(client, "质检测试")
            FakeGW.calls.clear()
            r = client.post(f"/api/redbook/sessions/{sid_q}/generate", json={})
            _ok("qa gen 202", r.status_code == 202)
            s = _wait(client, sid_q, lambda x: x.get("stage") == "result")
            s = _wait_idle(client, sid_q)
            _ok("qa retry attempts", s["pages"][1]["attempts"] == 2, f"attempts={s['pages'][1]['attempts']}")
            _ok("qa final pass", s["pages"][1]["qa"] is not None and s["pages"][1]["qa"].get("pass") is True)
            _ok("qa image calls 5", len([c for c in FakeGW.calls if c.capability == Capability.IMAGE_SYNC]) == 5)
            _ok("qa retry event", "qa_retry" in _events(client, sid_q))
            execute("DELETE FROM settings WHERE key=?", ("model.vision",))

            # ── 8) 大纲缓存：同主题二次创建不重复调上游 ──────────
            FakeGW.reset()
            sid_o1, _ = _new_session(client, "缓存大纲测试")
            calls_after_first = len([c for c in FakeGW.calls if c.capability == Capability.CHAT])
            sid_o2, _ = _new_session(client, "缓存大纲测试")
            calls_after_second = len([c for c in FakeGW.calls if c.capability == Capability.CHAT])
            _ok("outline cache hit", calls_after_second == calls_after_first,
                f"first={calls_after_first} second={calls_after_second}")
            evs = _events(client, sid_o2)
            _ok("outline cache event", "outline_done" in evs)
    finally:
        service.UnifiedGateway = orig_service_gw  # type: ignore[assignment]
        orchestrator.UnifiedGateway = orig_orch_gw  # type: ignore[assignment]

    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
