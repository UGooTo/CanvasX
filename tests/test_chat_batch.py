"""对话批量任务（docs/17）后端离线测试：菜单模块 / 清单解析 / 参数确认 / 自动跑批 / 重试 / 取消 / 恢复。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_chat_batch.py
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-chatbatch-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"
os.environ["CANVASX_LABEL_CONCURRENCY"] = "2"
os.environ["CANVASX_CHAT_BATCH_CONCURRENCY"] = "1"

from PIL import Image, ImageDraw  # noqa: E402

from canvasx.chatbatch import extract as extract_mod  # noqa: E402
from canvasx.chatbatch import runner as cb_runner  # noqa: E402
from canvasx.chatbatch import store as cb_store  # noqa: E402
from canvasx.chatbatch.parser import parse_topics  # noqa: E402
from canvasx.db import execute, fetchall, fetchone, init_db  # noqa: E402
from canvasx.gateway import Capability, GatewayResult, Usage  # noqa: E402
from canvasx.label import orchestrator, planner  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _make_design_png(seed: int = 0) -> bytes:
    im = Image.new("RGB", (512, 512), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.ellipse((46, 46, 466, 466), fill=(201, 166, 107))
    d.ellipse((70, 70, 442, 442), fill=(247, 243, 234))
    color = [(178, 58, 46), (63, 108, 81), (111, 78, 55), (164, 74, 63)][seed % 4]
    d.ellipse((180, 180, 332, 332), fill=color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


DESIGN_B64 = base64.b64encode(_make_design_png(0)).decode()


class FakeGateway:
    calls: list[dict] = []
    image_calls = 0
    fail_image_at: int | None = None
    slow_delay = 0.0
    extract_payload: dict | None = None

    def __init__(self, settings):
        self.settings = settings

    async def invoke(self, req, ctx):
        prompt = req.prompt or json.dumps(req.messages or [], ensure_ascii=False)
        FakeGateway.calls.append({"capability": req.capability, "prompt": prompt[:240],
                                  "params": req.params})
        if req.capability == Capability.IMAGE_SYNC:
            FakeGateway.image_calls += 1
            if FakeGateway.slow_delay:
                await asyncio.sleep(FakeGateway.slow_delay)
            if FakeGateway.fail_image_at is not None and FakeGateway.image_calls == FakeGateway.fail_image_at:
                return GatewayResult(False, error="模拟上游生图失败")
            return GatewayResult(True, data=[{"b64_json": DESIGN_B64}],
                                 usage=Usage(images=1, raw={"images": 1, "total_tokens": 37, "credits": 37.21}))
        if "参数确认助手" in prompt:
            payload = FakeGateway.extract_payload or {
                "intent": "update", "patch": {}, "reply": "好的"}
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False), usage=Usage(12, 18))
        if "质检员" in prompt:
            return GatewayResult(True, data=json.dumps({
                "pass": True, "label_visible": True, "label_shape_ok": True, "text_ok": True,
                "style_match": True, "watermark": False, "score": 92, "issues": [],
            }, ensure_ascii=False), usage=Usage(10, 10))
        if "scene_direction" in prompt:
            return GatewayResult(True, data=json.dumps({
                "scene_direction": "厨房台面，柔和侧光", "carrier_hint": "玻璃香料罐正面贴标贴",
                "props": ["木砧板", "八角"], "lighting": "柔和侧光", "camera": "50mm 平视",
                "keywords": ["kitchen jar"], "avoid": "不要杂物",
            }, ensure_ascii=False), usage=Usage(15, 15))
        if "scenes" in prompt or "场景图方案" in prompt:
            payload = {"scenes": [
                {"key": f"scene_{i}", "name": f"场景{i}", "scene": "厨房台面", "product": "玻璃香料罐",
                 "placement": "正面中央", "props": ["木砧板"], "lighting": "柔和侧光",
                 "palette": ["#F7F3EA"], "camera": "50mm 平视", "reason": "匹配"}
                for i in range(1, 8)
            ]}
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False), usage=Usage(30, 40))
        if "variants" in prompt or "变体" in prompt:
            payload = {"theme": "香料", "variants": [
                {"index": i, "title": f"Design {i}", "subject_elements": ["Saffron", "Star Anise"],
                 "composition": "环形花环", "paper": "牛皮纸", "typography": "手写体",
                 "label_text": f"Handmade Saffron {i}", "prompt": f"saffron label {i}"}
                for i in range(1, 4)
            ]}
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False), usage=Usage(40, 80))
        return GatewayResult(True, data="牛皮纸圆形标贴，西式复古", usage=Usage(20, 20))


def _setup_bindings(vision: str = "") -> None:
    execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
            ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))
    execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
            ("model.image", "fake-image", "2026-01-01T00:00:00+00:00"))
    if vision:
        execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                ("model.vision", vision, "2026-01-01T00:00:00+00:00"))
    else:
        execute("DELETE FROM settings WHERE key='model.vision'")


def _wait(pred, timeout: float = 20.0):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = pred()
        if last:
            return last
        time.sleep(0.06)
    return last


def test_parse_topics() -> None:
    raw = ("\ufeff主题甲\r\n\r\n主题乙\n"
           "# 标题行应跳过\n"
           "- 列表主题丙\n"
           "1. 编号主题丁\n"
           "```\n代码围栏跳过\n```\n"
           "// 注释跳过\n"
           "<!-- html 注释 -->\n"
           "主题甲\n").encode("utf-8")
    topics = parse_topics("list.txt", raw)
    _ok("txt parse bom/crlf/bullet/dedup", topics == ["主题甲", "主题乙", "列表主题丙", "编号主题丁"], str(topics))
    gbk = "香料贴纸\n咖啡贴纸\n".encode("gb18030")
    _ok("gbk md parse", parse_topics("list.md", gbk) == ["香料贴纸", "咖啡贴纸"])
    for name, bad, expect in (
        ("list.docx", b"abc", "txt"),
        ("empty.txt", b"\n\n# only heading\n", "没有可用主题"),
        ("long.txt", ("长" * 121 + "\n").encode("utf-8"), "第 1 行"),
        ("many.txt", ("\n".join(f"主题{i}" for i in range(501))).encode("utf-8"), "最多 500"),
    ):
        try:
            parse_topics(name, bad)
            _ok(f"reject {name}", False, "no error")
        except ValueError as exc:
            _ok(f"reject {name}", expect in str(exc), str(exc))
    _ok("parse md heading not topic", "标题" not in "".join(topics))


def test_modules_and_parser_api(client) -> None:
    r = client.get("/api/chat/batch/modules")
    mods = r.json().get("modules", [])
    lab = next((m for m in mods if m["id"] == "label"), {})
    _ok("modules label supported", r.status_code == 200 and lab.get("supported") is True
        and lab.get("accepts") == [".txt", ".md"], str(lab)[:120])
    _ok("modules default downloads outputDir", "Downloads" in str((lab.get("meta") or {}).get("defaultOutputDir", "")),
        str((lab.get("meta") or {}).get("defaultOutputDir")))
    sc_lim = ((lab.get("meta") or {}).get("limits") or {}).get("sceneCount") or {}
    _ok("sceneCount limit allows 0 (head-only)", sc_lim.get("min") == 0 and sc_lim.get("max") == 30
        and "头图" in str((lab.get("meta") or {}).get("note") or ""), str(sc_lim) + str(lab.get("meta", {}).get("note")))


def test_flow_and_runner(client) -> None:
    st = client.app.state.state
    st.byok_key = "test-key"
    st.mode = "byok"
    _setup_bindings(vision="")
    out_dir = TMP + "-out"
    os.makedirs(out_dir, exist_ok=True)
    # 会话
    r = client.post("/api/chat/conversations", json={"title": "新对话", "mode": "text"})
    cid = r.json()["id"]
    # 绑定任务（幂等）
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    _ok("bind task 200", r.status_code == 200 and r.json().get("created") is True, r.text[:200])
    tid = r.json()["task"]["id"]
    r2 = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    _ok("bind task idempotent", r2.status_code == 200 and r2.json()["task"]["id"] == tid
        and r2.json().get("created") is False)
    msgs = client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]
    _ok("bind adds auto_task card message", any(m["kind"] == "auto_task" and tid in m["content"] for m in msgs))
    # 不支持模块
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "nope"})
    _ok("bind unknown module 400", r.status_code == 400, r.text[:100])
    # 上传非清单附件
    png_b64 = base64.b64encode(_make_design_png(0)).decode()
    up = client.post("/api/chat/attachments", json={"cid": cid, "name": "x.png", "mime": "image/png",
                                                   "data_base64": png_b64}).json()["attachment"]
    r = client.post(f"/api/chat/auto/tasks/{tid}/file", json={"assetId": up["id"]})
    _ok("reject non txt/md attachment", r.status_code == 400 and ".txt" in r.text, r.text[:120])
    # 上传 txt 清单（3 主题）
    txt = "香料厨房贴纸\n新年礼盒贴纸\n咖啡杯贴纸\n".encode("utf-8")
    at = client.post("/api/chat/attachments", json={"cid": cid, "name": "topics.txt", "mime": "text/plain",
                                                   "data_base64": base64.b64encode(txt).decode()}).json()["attachment"]
    r = client.post(f"/api/chat/auto/tasks/{tid}/file", json={"assetId": at["id"]})
    task = r.json().get("task", {})
    _ok("parse file updates task", r.status_code == 200 and task.get("stage") == "collecting"
        and task.get("topicsCount") == 3 and task.get("topicsPreview") == ["香料厨房贴纸", "新年礼盒贴纸", "咖啡杯贴纸"],
        str(task)[:160])
    # 参数校验
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"sceneCount": 99}})
    _ok("patch invalid sceneCount 400", r.status_code == 400, r.text[:120])
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"sceneCount": -1}})
    _ok("patch negative sceneCount 400", r.status_code == 400, r.text[:120])
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"sceneCount": 0}})
    _ok("patch sceneCount=0 (head-only) 200", r.status_code == 200
        and r.json()["task"]["draft"]["sceneCount"] == 0, r.text[:160])
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"shape": "tri"}})
    _ok("patch invalid shape 400", r.status_code == 400)
    # 确认前必须保存目录：先清空 outputDir 再确认 → 400
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"outputDir": "", "sceneCount": 2}})
    _ok("patch valid clears outputDir", r.status_code == 200 and r.json()["task"]["draft"]["sceneCount"] == 2)
    r = client.post(f"/api/chat/auto/tasks/{tid}/confirm", json={})
    _ok("confirm without outputDir 400", r.status_code == 400 and "保存" in r.text, r.text[:120])
    # 自然语言修改：场景图改成 5 张 + 适用场景 + 物料
    FakeGateway.extract_payload = {"intent": "update", "patch": {
        "sceneCount": 5, "scenePrompt": "客厅、书房", "applyScene": "贴杯子、贴牛皮纸袋"}, "reply": "好的，已调整"}
    r = client.post("/api/chat/stream", json={"cid": cid, "content": "场景图改成 5 张，适用场景客厅和书房，物料贴杯子和牛皮纸袋"})
    _ok("stream extract 200", r.status_code == 200 and "已更新" in r.text, r.text[-200:])
    task = client.get(f"/api/chat/auto/tasks/{tid}").json()["task"]
    _ok("nl patch applied", task["draft"]["sceneCount"] == 5 and task["draft"]["scenePrompt"] == "客厅、书房"
        and task["draft"]["applyScene"] == "贴杯子、贴牛皮纸袋" and task["stage"] == "collecting", str(task["draft"]))
    # 自然语言：只要头图（sceneCount=0）
    FakeGateway.extract_payload = {"intent": "update", "patch": {"sceneCount": 0}, "reply": "好的，只生成头图"}
    r = client.post("/api/chat/stream", json={"cid": cid, "content": "只要头图，不要场景图"})
    task = client.get(f"/api/chat/auto/tasks/{tid}").json()["task"]
    _ok("nl head-only sceneCount=0", r.status_code == 200 and task["draft"]["sceneCount"] == 0
        and "仅生成头图" in r.text, (r.text or "")[-160:])
    FakeGateway.extract_payload = None
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"sceneCount": 5}})
    _ok("restore sceneCount=5", r.status_code == 200 and r.json()["task"]["draft"]["sceneCount"] == 5)
    # 设置保存目录（卡片 PATCH）
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {"outputDir": out_dir}})
    _ok("patch outputDir", r.status_code == 200 and r.json()["task"]["draft"]["outputDir"] == out_dir)

    # 完整跑 3 个主题 × sceneCount=2（1 主图 + 图3 + 图4 = 3 张/主题）
    r = client.post(f"/api/chat/auto/tasks/{tid}/confirm", json={"outputDir": out_dir})
    _ok("confirm starts run", r.status_code == 200 and bool(r.json().get("runId")), r.text[:200])
    rid = r.json()["runId"]
    run = _wait(lambda: (lambda d: d if d.get("run", {}).get("status") in (
        "completed", "partial", "failed", "cancelled", "paused") else None)(
        client.get(f"/api/chat/batch/runs/{rid}").json()), timeout=40)
    run = run or client.get(f"/api/chat/batch/runs/{rid}").json()
    rr = run["run"]
    _ok("run completed 3 topics", rr.get("status") == "completed" and rr["progress"]["ok"] == 3
        and rr["progress"]["failed"] == 0, str(rr.get("progress")))
    items = rr["items"]
    _ok("items exported dirs", all(it["status"] == "ok" and it["labelJobId"] and os.path.isdir(it["exportDir"])
                                   and it["imagesOk"] == 6 for it in items), str([(it["seq"], it["status"], it["imagesOk"]) for it in items]))
    root = Path(rr["outputRoot"])
    _ok("output root naming", root.exists() and root.name.startswith("CanvasX-贴纸图批量-")
        and "CanvasX-贴纸图批量-" in root.name, root.name)
    _ok("summary files", (root / "run-summary.json").exists() and (root / "run-summary.csv").exists()
        and "香料厨房贴纸" in (root / "run-summary.json").read_text(encoding="utf-8"))
    first_dir = Path(items[0]["exportDir"])
    files = sorted(p.name for p in first_dir.iterdir())
    _ok("item dir has 6 images + manifest", len([f for f in files if f.endswith(".png")]) == 6
        and "manifest.json" in files, str(files))
    _ok("item dir naming", first_dir.name.startswith("001_"), first_dir.name)
    _ok("run has auto_run message", any(m["kind"] == "auto_run" and rid in m["content"]
                                       for m in client.get(f"/api/chat/conversations/{cid}/messages").json()["messages"]))
    ev_names = [e["event"] for e in rr.get("events", [])]
    _ok("run events include start/done", "run_start" in ev_names and "run_done" in ev_names
        and "item_done" in ev_names, str(ev_names[:3]) + str(ev_names[-2:]))
    # 自动任务变为 done，卡片可新建下一批
    task = client.get(f"/api/chat/auto/tasks/{tid}").json()["task"]
    _ok("task stage done after run", task.get("stage") == "done", task.get("stage"))
    # 生图仍满足：1024 请求、watermark=false（复用省算力标准 v1）
    img_calls = [c for c in FakeGateway.calls if c["capability"] == Capability.IMAGE_SYNC]
    _ok("batch image params safe", bool(img_calls) and all(
        (c["params"] or {}).get("size") == "1024x1024" and (c["params"] or {}).get("watermark") is False
        for c in img_calls), str((img_calls[0]["params"] if img_calls else None)))

    # ── 失败继续 + 重试 ─────────────────────────────────────
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    _ok("bind second task", r.status_code == 200 and r.json()["task"]["id"] != tid, r.text[:120])
    tid2 = r.json()["task"]["id"]
    txt2 = "主题一\n主题二\n主题三\n".encode("utf-8")
    at2 = client.post("/api/chat/attachments", json={"cid": cid, "name": "t2.txt", "mime": "text/plain",
                                                    "data_base64": base64.b64encode(txt2).decode()}).json()["attachment"]
    client.post(f"/api/chat/auto/tasks/{tid2}/file", json={"assetId": at2["id"]})
    client.patch(f"/api/chat/auto/tasks/{tid2}", json={"patch": {
        "outputDir": out_dir, "sceneCount": 2, "designCount": 1}})
    FakeGateway.image_calls = 0
    FakeGateway.fail_image_at = 4  # 第 2 个主题的第 1 次生图失败（topic1 占 1-3 次）
    FakeGateway.extract_payload = None
    r = client.post(f"/api/chat/auto/tasks/{tid2}/confirm", json={})
    rid2 = r.json().get("runId")
    run2 = _wait(lambda: (lambda d: d if d.get("run", {}).get("status") in (
        "completed", "partial", "failed", "cancelled", "paused") else None)(
        client.get(f"/api/chat/batch/runs/{rid2}").json()), timeout=40) or client.get(f"/api/chat/batch/runs/{rid2}").json()
    rr2 = run2["run"]
    _ok("partial run with one failed", rr2.get("status") == "partial" and rr2["progress"]["ok"] == 2
        and rr2["progress"]["failed"] == 1, str(rr2.get("progress")))
    failed_items = [it for it in rr2["items"] if it["status"] == "failed"]
    _ok("failed item error recorded", len(failed_items) == 1 and "模拟上游生图失败" in failed_items[0]["error"],
        str(failed_items[:1]))
    FakeGateway.fail_image_at = None
    r = client.post(f"/api/chat/batch/runs/{rid2}/retry", json={})
    _ok("retry starts", r.status_code == 200 and r.json()["run"]["status"] == "running", r.text[:120])
    run2b = _wait(lambda: (lambda d: d if d.get("run", {}).get("status") in (
        "completed", "partial", "failed", "cancelled", "paused") else None)(
        client.get(f"/api/chat/batch/runs/{rid2}").json()), timeout=40) or client.get(f"/api/chat/batch/runs/{rid2}").json()
    rr2b = run2b["run"]
    _ok("retry completes all 3", rr2b.get("status") == "completed" and rr2b["progress"]["ok"] == 3,
        str(rr2b.get("progress")))
    labels_3 = fetchall("SELECT id FROM label_jobs WHERE topic IN ('主题一','主题二','主题三')")
    _ok("retry only reran failed topic", len(labels_3) == 4, f"jobs={len(labels_3)}")

    # ── 对话内「确认开始」快捷触发 ────────────────────────────
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    tid3 = r.json()["task"]["id"]
    txt3 = "语音确认主题\n".encode("utf-8")
    at3 = client.post("/api/chat/attachments", json={"cid": cid, "name": "t3.md", "mime": "text/markdown",
                                                    "data_base64": base64.b64encode(txt3).decode()}).json()["attachment"]
    client.post(f"/api/chat/auto/tasks/{tid3}/file", json={"assetId": at3["id"]})
    client.patch(f"/api/chat/auto/tasks/{tid3}", json={"patch": {"outputDir": out_dir, "sceneCount": 2}})
    r = client.post("/api/chat/stream", json={"cid": cid, "content": "确认开始"})
    _ok("stream confirm triggers run", r.status_code == 200 and "已开始批量生成" in r.text, r.text[-160:])
    task3 = client.get(f"/api/chat/auto/tasks/{tid3}").json()["task"]
    rid3 = task3.get("runId")
    run3 = _wait(lambda: (lambda d: d if d.get("run", {}).get("status") in (
        "completed", "partial", "failed", "cancelled", "paused") else None)(
        client.get(f"/api/chat/batch/runs/{rid3}").json()), timeout=30) or client.get(f"/api/chat/batch/runs/{rid3}").json()
    _ok("stream confirm run completed", run3["run"]["status"] == "completed" and run3["run"]["progress"]["ok"] == 1)

    # ── 取消（慢生图时） ─────────────────────────────────────
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    tid4 = r.json()["task"]["id"]
    txt4 = "取消一\n取消二\n".encode("utf-8")
    at4 = client.post("/api/chat/attachments", json={"cid": cid, "name": "t4.txt", "mime": "text/plain",
                                                    "data_base64": base64.b64encode(txt4).decode()}).json()["attachment"]
    client.post(f"/api/chat/auto/tasks/{tid4}/file", json={"assetId": at4["id"]})
    client.patch(f"/api/chat/auto/tasks/{tid4}", json={"patch": {"outputDir": out_dir, "sceneCount": 2}})
    FakeGateway.slow_delay = 0.6
    r = client.post(f"/api/chat/auto/tasks/{tid4}/confirm", json={})
    rid4 = r.json().get("runId")
    _wait(lambda: any(it["status"] == "running" for it in
                      client.get(f"/api/chat/batch/runs/{rid4}").json()["run"]["items"]), timeout=8)
    rc = client.post(f"/api/chat/batch/runs/{rid4}/cancel", json={})
    _ok("cancel endpoint 200", rc.status_code == 200 and rc.json()["run"]["status"] == "cancelled",
        rc.text[:160])
    _ok("cancel marks items cancelled", all(it["status"] == "cancelled" for it in rc.json()["run"]["items"]),
        str([it["status"] for it in rc.json()["run"]["items"]]))
    FakeGateway.slow_delay = 0.0

    # ── 启动恢复 ───────────────────────────────────────────
    run_rec = cb_store.create_run(task_id="", conv_id=cid, user_sub="dev|local", module_id="label",
                                  title="恢复测试", config={"concurrency": 1}, output_root=TMP,
                                  topics_total=2)
    items_rec = cb_store.insert_items(run_rec["id"], ["恢复主题1", "恢复主题2"])
    cb_store.update_item(items_rec[0]["id"], status="running", started_at="2026-01-01T00:00:00+00:00")
    n = cb_runner.recover_runs()
    rec = cb_store.get_run(run_rec["id"])
    its = cb_store.list_items(run_rec["id"])
    _ok("recover marks paused + failed running item", n >= 1 and rec["status"] == "paused"
        and its[0]["status"] == "failed" and "中断" in its[0]["error"] and its[1]["status"] == "pending",
        f"n={n} status={rec['status']} items={[i['status'] for i in its]}")

    # ── 解绑（无运行中任务） ─────────────────────────────────
    r = client.post(f"/api/chat/auto/tasks/{tid4}/detach")
    _ok("detach task", r.status_code == 200 and r.json().get("ok") is True, r.text[:120])


def test_head_only_run(client) -> None:
    """场景图数量 = 0：仅生成每主题设计稿头图，跳过套图渲染与场景图，导出目录仅含头图 + manifest。"""
    st = client.app.state.state
    st.byok_key = "test-key"
    st.mode = "byok"
    _setup_bindings(vision="")
    out_dir = TMP + "-head"
    os.makedirs(out_dir, exist_ok=True)
    r = client.post("/api/chat/conversations", json={"title": "仅头图批量", "mode": "text"})
    cid = r.json()["id"]
    r = client.post("/api/chat/auto/tasks", json={"cid": cid, "moduleId": "label"})
    tid = r.json()["task"]["id"]
    txt = "仅头图主题甲\n仅头图主题乙\n".encode("utf-8")
    at = client.post("/api/chat/attachments", json={"cid": cid, "name": "heads.txt", "mime": "text/plain",
                                                   "data_base64": base64.b64encode(txt).decode()}).json()["attachment"]
    client.post(f"/api/chat/auto/tasks/{tid}/file", json={"assetId": at["id"]})
    r = client.patch(f"/api/chat/auto/tasks/{tid}", json={"patch": {
        "outputDir": out_dir, "sceneCount": 0, "designCount": 2,
        "scenePrompt": "不应生效的场景", "applyScene": "不应生效的物料"}})
    _ok("head-only draft accepted", r.status_code == 200 and r.json()["task"]["draft"]["sceneCount"] == 0,
        r.text[:160])
    FakeGateway.calls = []
    FakeGateway.image_calls = 0
    FakeGateway.fail_image_at = None
    FakeGateway.slow_delay = 0.0
    FakeGateway.extract_payload = None
    r = client.post("/api/chat/stream", json={"cid": cid, "content": "确认开始"})
    _ok("head-only stream confirm", r.status_code == 200 and "仅生成贴纸头图" in r.text, (r.text or "")[-200:])
    task = client.get(f"/api/chat/auto/tasks/{tid}").json()["task"]
    rid = task.get("runId")
    run = _wait(lambda: (lambda d: d if d.get("run", {}).get("status") in (
        "completed", "partial", "failed", "cancelled", "paused") else None)(
        client.get(f"/api/chat/batch/runs/{rid}").json()), timeout=40) or client.get(f"/api/chat/batch/runs/{rid}").json()
    rr = run["run"]
    _ok("head-only run completed", rr.get("status") == "completed" and rr["progress"]["ok"] == 2
        and rr["progress"]["failed"] == 0, str(rr.get("progress")))
    items = rr["items"]
    _ok("head-only each item exports 2 heads", all(it["status"] == "ok" and it["imagesOk"] == 2 for it in items),
        str([(it["seq"], it["imagesOk"]) for it in items]))
    ok_dirs = True
    for it in items:
        d = Path(it["exportDir"])
        names = sorted(p.name for p in d.iterdir())
        pngs = [n for n in names if n.endswith(".png")]
        if len(pngs) != 2 or not all("_head_" in n for n in pngs) or "manifest.json" not in names:
            ok_dirs = False
        mf = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
        if mf.get("mode") != "head_only" or len(mf.get("designs") or []) != 2:
            ok_dirs = False
        if any((im.get("kind") != "head") for des in mf.get("designs") or [] for im in des.get("images") or []):
            ok_dirs = False
    _ok("head-only dirs contain heads + manifest only", ok_dirs, str(items[0]["exportDir"]))
    img_calls = [c for c in FakeGateway.calls if c["capability"] == Capability.IMAGE_SYNC]
    _ok("head-only no scene image calls (designs only)", len(img_calls) == 4, f"image_calls={len(img_calls)}")
    jid = items[0]["labelJobId"]
    lj = client.get(f"/api/label/jobs/{jid}").json()
    _ok("head-only label job stays review with 0 scene rows",
        lj.get("sceneCount") == 0 and lj.get("stage") == "review"
        and all(not (d.get("images") or []) for d in lj.get("designs") or [])
        and all(d.get("status") == "ok" and d.get("assetId") for d in lj.get("designs") or []),
        f"stage={lj.get('stage')} sceneCount={lj.get('sceneCount')}")
    task = client.get(f"/api/chat/auto/tasks/{tid}").json()["task"]
    _ok("head-only task done", task.get("stage") == "done", task.get("stage"))


def main() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_o, orig_p, orig_e = orchestrator.UnifiedGateway, planner.UnifiedGateway, extract_mod.UnifiedGateway
    orchestrator.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    planner.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    extract_mod.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    FakeGateway.calls = []
    FakeGateway.image_calls = 0
    FakeGateway.fail_image_at = None
    try:
        test_parse_topics()
    except Exception as exc:
        _ok("test_parse_topics crashed", False, repr(exc))
    try:
        with TestClient(app) as client:
            test_modules_and_parser_api(client)
            test_flow_and_runner(client)
            test_head_only_run(client)
    finally:
        orchestrator.UnifiedGateway = orig_o  # type: ignore[assignment]
        planner.UnifiedGateway = orig_p  # type: ignore[assignment]
        extract_mod.UnifiedGateway = orig_e  # type: ignore[assignment]
    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
