"""红绿书 P1 后端测试：解析器 + 提示词资源 + 会话 CRUD/隔离 + 大纲后台任务。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_redbook.py
（也可 pytest tests/test_redbook.py，如环境安装 pytest）
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-redbook-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import execute, init_db  # noqa: E402
from canvasx.gateway import Capability, GatewayResult, Usage  # noqa: E402
from canvasx.main import create_app  # noqa: E402
from canvasx.redbook import parser, prompts, service, store  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _wait_session(client, sid: str, timeout: float = 8.0) -> dict:
    end = time.time() + timeout
    last = {}
    while time.time() < end:
        r = client.get(f"/api/redbook/sessions/{sid}")
        if r.status_code == 200:
            last = r.json()
            if last.get("stage") != "planning":
                return last
        time.sleep(0.05)
    return last


def test_parser() -> None:
    # 1) JSON（带代码块）大纲
    text = """好的，这是大纲：
```json
{"title": "秋季显白美甲", "subtitle": "黄皮也能白两度", "keywords": ["美甲", "显白"],
 "pages": [
   {"type": "cover", "title": "秋季显白美甲", "subtitle": "黄皮也能白两度", "content": "封面文案", "visual": "暖色美甲特写"},
   {"type": "content", "title": "先避开这三个颜色", "content": "避开荧光色\\n避开灰调色", "visual": "色卡对比"},
   {"type": "summary", "title": "直接抄作业", "content": "收藏备用", "visual": "完成效果"}
 ]}
```"""
    doc = parser.parse_outline(text)
    _ok("parse_outline json pages", len(doc.pages) == 3)
    _ok("parse_outline json types", [p.type for p in doc.pages] == ["cover", "content", "summary"])
    _ok("parse_outline json title", doc.title == "秋季显白美甲" and doc.pages[0].visual)

    # 2) <page> 旧格式兜底
    legacy = """[封面]
标题：5分钟学会手冲咖啡☕
副标题：新手也能做出咖啡店味道
背景：温馨咖啡角

<page>
[内容]
第一步：准备器具
• 手冲壶
配图建议：整齐摆放的咖啡器具

<page>
[总结]
完成！享受你的手冲咖啡
配图建议：一杯完成的手冲咖啡"""
    doc2 = parser.parse_outline(legacy)
    _ok("parse_outline legacy pages", len(doc2.pages) == 3)
    _ok("parse_outline legacy types", [p.type for p in doc2.pages] == ["cover", "content", "summary"])
    _ok("parse_outline legacy title", doc2.pages[0].title == "5分钟学会手冲咖啡☕")
    _ok("parse_outline legacy visual", "咖啡器具" in doc2.pages[1].visual)

    # 3) 封面不在首位 → 移到首位；多封面只留第一个
    doc3 = parser.normalize_outline({"pages": [
        {"type": "content", "title": "A", "content": "x"},
        {"type": "cover", "title": "C", "content": "y"},
        {"type": "cover", "title": "D", "content": "z"},
    ]})
    _ok("normalize cover first", [p.type for p in doc3.pages] == ["cover", "content", "content"])
    _ok("normalize cover order", doc3.pages[0].title == "C" and doc3.pages[1].title == "A")
    _ok("normalize idx", [p.idx for p in doc3.pages] == [0, 1, 2])

    # 4) 无封面 → 第一页当封面
    doc4 = parser.normalize_outline({"pages": [{"type": "content", "title": "A"}, {"type": "content", "title": "B"}]})
    _ok("normalize auto cover", doc4.pages[0].type == "cover")

    # 5) 非法输入必须抛错
    bad = False
    try:
        parser.parse_outline("这不是大纲")
    except ValueError:
        bad = True
    _ok("parse_outline invalid raises", bad)

    # 6) 文案 JSON
    c = parser.parse_content('{"titles":["标题1","标题2"],"copywriting":"正文","tags":["#美甲","显白"]}')
    _ok("parse_content", c.titles == ["标题1", "标题2"] and c.copywriting == "正文")
    _ok("parse_content tags strip #", c.tags == ["美甲", "显白"])

    # 7) 提示词资源
    preset = prompts.get_style_preset("fresh")
    _ok("style preset fresh", preset.get("name") == "清新治愈")
    unknown = False
    try:
        prompts.get_style_preset("nope", strict=True)
    except ValueError:
        unknown = True
    _ok("style preset strict unknown", unknown)
    pat = prompts.select_patterns("fresh", "秋季显白美甲")
    _ok("select_patterns non-empty", bool(pat) and "标题公式" in pat)
    rendered = prompts.render_prompt("A {{topic}} B {{missing}}", topic="x")
    _ok("render_prompt", rendered == "A x B {{missing}}")


def test_api() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_start = service.start_outline_task
    calls: list[str] = []
    service.start_outline_task = lambda sid, st: calls.append(sid)  # type: ignore[assignment]

    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))

            # 校验
            r = client.post("/api/redbook/sessions", json={"topic": "  "})
            _ok("create empty topic 400", r.status_code == 400)
            r = client.post("/api/redbook/sessions", json={"topic": "x", "pageCount": 1})
            _ok("create pageCount 1 422", r.status_code == 422, f"got {r.status_code}")
            r = client.post("/api/redbook/sessions", json={"topic": "x", "stylePreset": "nope"})
            _ok("create unknown style 400", r.status_code == 400)
            r = client.post("/api/redbook/sessions", json={"topic": "x", "referenceAssetIds": ["a", "b", "c", "d", "e"]})
            _ok("create refs >4 400", r.status_code == 400)

            # 创建（后台任务被替换为 no-op，保持 planning）
            r = client.post("/api/redbook/sessions", json={
                "topic": "秋季显白美甲", "pageCount": 5, "stylePreset": "fresh", "referenceAssetIds": [],
            })
            _ok("create 201", r.status_code == 201, f"got {r.status_code} {r.text[:120]}")
            s = r.json()
            sid = s["id"]
            _ok("create shape", s["stage"] == "planning" and s["pages"] == [] and s["pageCount"] == 5)
            _ok("create task started", calls == [sid])

            # 列表 / 详情 / 事件
            r = client.get("/api/redbook/sessions")
            _ok("list contains", r.status_code == 200 and r.json()["total"] == 1 and r.json()["items"][0]["id"] == sid)
            r = client.get(f"/api/redbook/sessions/{sid}")
            _ok("get detail", r.status_code == 200 and r.json()["id"] == sid)
            r = client.get(f"/api/redbook/sessions/{sid}/events")
            _ok("events created", r.status_code == 200 and any(e["event"] == "session_created" for e in r.json()["events"]))

            # PATCH 主题
            r = client.patch(f"/api/redbook/sessions/{sid}", json={"topic": "秋冬显白美甲"})
            _ok("patch topic", r.status_code == 200 and r.json()["topic"] == "秋冬显白美甲")

            # 非 outline 阶段不能改大纲
            r = client.patch(f"/api/redbook/sessions/{sid}", json={"outline": {"pages": [{"type": "cover", "title": "A"}]}})
            _ok("patch outline planning 409", r.status_code == 409)

            # 模拟大纲完成 → 可编辑
            store.patch_session(sid, "dev|local", stage="outline", status="done")
            r = client.patch(f"/api/redbook/sessions/{sid}", json={"outline": {
                "title": "秋季显白美甲", "subtitle": "黄皮救星", "keywords": ["美甲"],
                "pages": [
                    {"type": "cover", "title": "封面", "content": "封面文案", "visual": "特写"},
                    {"type": "content", "title": "第一页", "content": "正文", "visual": "配图"},
                    {"type": "summary", "title": "总结", "content": "收藏", "visual": "成品"},
                ],
            }})
            _ok("patch outline 200", r.status_code == 200, f"got {r.status_code} {r.text[:120]}")
            sj = r.json()
            _ok("patch outline pages", len(sj["pages"]) == 3 and sj["pages"][0]["status"] == "pending")
            _ok("patch outline doc", sj["outline"]["title"] == "秋季显白美甲" and sj["pageCount"] == 3)

            # 删除
            r = client.delete(f"/api/redbook/sessions/{sid}")
            _ok("delete 200", r.status_code == 200)
            r = client.get(f"/api/redbook/sessions/{sid}")
            _ok("get after delete 404", r.status_code == 404)

            # 隔离：别的 user 看不到
            row = store.create_session("other-user", "别人的主题", "fresh", 5, [])
            _ok("store isolation", store.get_session_row(row["id"], "dev|local") is None)
            rows, total = store.list_sessions("other-user")
            _ok("store isolation list", total == 1 and rows[0]["id"] == row["id"])

            # 缺 Key → 503；缺 chat 模型 → 400
            st.byok_key = ""
            st.mode = "vip"
            r = client.post("/api/redbook/sessions", json={"topic": "无 Key"})
            _ok("create no key 503", r.status_code == 503, f"got {r.status_code}")
            st.byok_key = "test-key"
            st.mode = "byok"
            execute("DELETE FROM settings WHERE key=?", ("model.chat",))
            r = client.post("/api/redbook/sessions", json={"topic": "无模型"})
            _ok("create no chat model 400", r.status_code == 400, f"got {r.status_code}")
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))
    finally:
        service.start_outline_task = orig_start  # type: ignore[assignment]


def test_outline_task() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    class FakeGateway:
        last_req = None

        def __init__(self, settings):
            self.settings = settings

        async def invoke(self, req, ctx):
            FakeGateway.last_req = req
            payload = {
                "title": "秋季显白美甲", "subtitle": "黄皮也能白两度", "keywords": ["美甲", "显白"],
                "pages": [
                    {"type": "cover", "title": "秋季显白美甲", "subtitle": "黄皮也能白两度", "content": "封面", "visual": "暖色特写"},
                    {"type": "content", "title": "避雷色", "content": "避开荧光色", "visual": "色卡"},
                    {"type": "content", "title": "显白色", "content": "选奶咖色", "visual": "试色"},
                    {"type": "summary", "title": "抄作业", "content": "收藏", "visual": "成品"},
                ],
            }
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False),
                                 usage=Usage(prompt_tokens=10, completion_tokens=20, raw={"total_tokens": 30}))

    class FailGateway:
        def __init__(self, settings):
            self.settings = settings

        async def invoke(self, req, ctx):
            return GatewayResult(False, error="upstream boom")

    orig_gw = service.UnifiedGateway
    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"
            execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                    ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))
            # 参考图 asset（无 vision 绑定 → 只给数量提示）
            execute("INSERT OR REPLACE INTO assets(id,kind,path,meta,created_at) VALUES(?,?,?,?,?)",
                    ("ast-ref-1", "source", str(Path(TMP) / "ref.png"), "{}", "2026-01-01T00:00:00+00:00"))

            service.UnifiedGateway = FakeGateway  # type: ignore[assignment]
            r = client.post("/api/redbook/sessions", json={
                "topic": "秋季显白美甲", "pageCount": 4, "stylePreset": "fresh", "referenceAssetIds": ["ast-ref-1"],
            })
            _ok("task create 201", r.status_code == 201)
            sid = r.json()["id"]
            s = _wait_session(client, sid)
            _ok("task outline done", s.get("stage") == "outline" and s.get("status") == "done", f"got {s.get('stage')}/{s.get('error')}")
            _ok("task pages 4", len(s.get("pages", [])) == 4)
            _ok("task types", [p["type"] for p in s["pages"]] == ["cover", "content", "content", "summary"])
            _ok("task outline title", s["outline"]["title"] == "秋季显白美甲")
            req = FakeGateway.last_req
            _ok("task gateway chat", req is not None and req.capability == Capability.CHAT)
            prompt_text = json.dumps(req.messages, ensure_ascii=False) if req else ""
            _ok("task prompt has topic/style/ref", "秋季显白美甲" in prompt_text and "清新治愈" in prompt_text and "参考图" in prompt_text)
            r = client.get(f"/api/redbook/sessions/{sid}/events")
            evs = [e["event"] for e in r.json()["events"]]
            _ok("task events", "outline_start" in evs and "outline_done" in evs)
            from canvasx.db import fetchone
            _ok("task usage recorded", (fetchone("SELECT COUNT(*) AS n FROM usage_records WHERE task_id=?", (sid,)) or {}).get("n", 0) >= 1)

            # 失败路径
            service.UnifiedGateway = FailGateway  # type: ignore[assignment]
            r = client.post("/api/redbook/sessions", json={"topic": "失败主题"})
            _ok("fail create 201", r.status_code == 201)
            sid2 = r.json()["id"]
            s2 = _wait_session(client, sid2)
            _ok("fail stage failed", s2.get("stage") == "failed" and "upstream boom" in s2.get("error", ""))

            # P3 配套：meta 元数据与运行态标记
            r = client.get("/api/redbook/meta")
            meta = r.json() if r.status_code == 200 else {}
            _ok("meta 200", r.status_code == 200, f"got {r.status_code}")
            _ok("meta styles", any(x.get("id") == "fresh" for x in meta.get("styles", [])) and meta.get("defaultStyle") == "fresh")
            _ok("meta pageCount", meta.get("pageCount") == {"min": 2, "max": 18, "default": 5})
            _ok("state flags on done", s.get("generating") is False and s.get("contentRunning") is False)

            # P3 配套：大纲失败后可重试
            service.UnifiedGateway = FakeGateway  # type: ignore[assignment]
            r = client.post(f"/api/redbook/sessions/{sid2}/outline/retry", json={})
            _ok("retry outline 202", r.status_code == 202, f"got {r.status_code} {r.text[:120]}")
            s2b = _wait_session(client, sid2)
            _ok("retry outline done", s2b.get("stage") == "outline" and len(s2b.get("pages", [])) == 4,
                f"got {s2b.get('stage')}/{s2b.get('error')}")
            r = client.get(f"/api/redbook/sessions/{sid2}/events")
            _ok("retry outline event", any(e["event"] == "outline_retry" for e in r.json()["events"]))

            # 已进入结果阶段不可重试大纲（避免覆盖已生成图片）
            store.patch_session(sid2, "dev|local", stage="result", status="done")
            r = client.post(f"/api/redbook/sessions/{sid2}/outline/retry", json={})
            _ok("retry outline result 409", r.status_code == 409, f"got {r.status_code}")
    finally:
        service.UnifiedGateway = orig_gw  # type: ignore[assignment]


def main() -> None:
    test_parser()
    test_api()
    test_outline_task()
    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
