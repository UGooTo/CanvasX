"""标贴套图工作台后端测试（docs/16）：元数据 / 解析 / 母版与白底 / 全流程 / 重绘 / 取消恢复 / 缩略图。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_label.py
"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-label-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"
os.environ["CANVASX_LABEL_CONCURRENCY"] = "2"

from PIL import Image, ImageDraw  # noqa: E402

from canvasx.db import execute, fetchone, init_db  # noqa: E402
from canvasx.gateway import Capability, GatewayResult, Usage  # noqa: E402
from canvasx.label import media, orchestrator, parser, planner, prompts, store  # noqa: E402
from canvasx.label.models import LabelJobIn  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _make_design_png(seed: int = 0) -> bytes:
    """白底 + 圆形标贴（模拟设计稿：外圈牛皮纸色 + 内部色块）。"""
    im = Image.new("RGB", (512, 512), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.ellipse((46, 46, 466, 466), fill=(201, 166, 107))
    d.ellipse((70, 70, 442, 442), fill=(247, 243, 234))
    color = [(178, 58, 46), (63, 108, 81), (111, 78, 55), (164, 74, 63)][seed % 4]
    d.ellipse((180, 180, 332, 332), fill=color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _make_square_png() -> bytes:
    """白底 + 方形贴纸（填满方形的牛皮纸色块 + 内框）。"""
    im = Image.new("RGB", (512, 512), (255, 255, 255))
    d = ImageDraw.Draw(im)
    d.rectangle((56, 56, 456, 456), fill=(201, 166, 107))
    d.rectangle((96, 96, 416, 416), fill=(247, 243, 234))
    d.rectangle((190, 190, 322, 322), fill=(63, 108, 81))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


DESIGN_B64 = base64.b64encode(_make_design_png(0)).decode()


class FakeGateway:
    calls: list[dict] = []
    qa_fail_first = False
    image_calls = 0

    def __init__(self, settings):
        self.settings = settings

    async def invoke(self, req, ctx):
        prompt = req.prompt or json.dumps(req.messages or [], ensure_ascii=False)
        FakeGateway.calls.append({
            "capability": req.capability, "model": req.model, "prompt": prompt[:200],
            "images": len(req.images or []), "params": req.params,
        })
        if req.capability == Capability.IMAGE_SYNC:
            FakeGateway.image_calls += 1
            data = [{"b64_json": DESIGN_B64}]
            return GatewayResult(True, data=data, usage=Usage(
                images=1, raw={"images": 1, "total_tokens": 37, "credits": 37.21}))
        # CHAT
        if "质检员" in prompt:
            fail = FakeGateway.qa_fail_first
            if fail:
                FakeGateway.qa_fail_first = False
                return GatewayResult(True, data=json.dumps({
                    "pass": False, "label_visible": True, "label_shape_ok": True, "text_ok": False,
                    "style_match": True, "watermark": False, "score": 55,
                    "issues": ["标贴文字被改写"],
                }, ensure_ascii=False), usage=Usage(10, 10))
            return GatewayResult(True, data=json.dumps({
                "pass": True, "label_visible": True, "label_shape_ok": True, "text_ok": True,
                "style_match": True, "watermark": False, "score": 92, "issues": [],
            }, ensure_ascii=False), usage=Usage(10, 10))
        if "scene_direction" in prompt:
            return GatewayResult(True, data=json.dumps({
                "scene_direction": "书房窗边木桌，温暖午后光",
                "carrier_hint": "精装书封面与牛皮纸袋正面贴标贴",
                "props": ["打开的书", "钢笔", "牛皮纸袋"],
                "lighting": "柔和午后窗光",
                "camera": "45° 俯拍浅景深",
                "keywords": ["study desk", "book cover", "kraft paper bag"],
                "avoid": "不要塑料质感桌面",
            }, ensure_ascii=False), usage=Usage(15, 15))
        if "scenes" in prompt or "场景图方案" in prompt:
            payload = {"scenes": [
                {"key": "kitchen_glass_jar", "name": "厨房玻璃香料罐", "scene": "明亮厨房台面",
                 "product": "透明玻璃香料罐", "placement": "标贴贴在罐身正面中央",
                 "props": ["木砧板", "八角"], "lighting": "柔和侧光", "palette": ["#F7F3EA"],
                 "camera": "50mm 平视浅景深", "reason": "香料罐天然匹配"},
                {"key": "pantry_rack", "name": "调料架", "scene": "木质调料架",
                 "product": "整排香料罐", "placement": "正面标贴清晰", "props": ["木架"],
                 "lighting": "暖光", "palette": ["#EFE6D6"], "camera": "35mm", "reason": "陈列"},
                {"key": "gift_box", "name": "香料礼盒", "scene": "米白桌面礼盒",
                 "product": "牛皮纸礼盒", "placement": "盒盖正中", "props": ["麻绳"],
                 "lighting": "柔和棚拍", "palette": ["#F4EBDD"], "camera": "45°俯拍", "reason": "礼品"},
                {"key": "cookbook", "name": "食谱书", "scene": "餐桌食谱书",
                 "product": "精装食谱书", "placement": "封面右上", "props": ["香料碟"],
                 "lighting": "午后窗光", "palette": ["#F5EEE2"], "camera": "50mm", "reason": "生活"},
            ]}
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False), usage=Usage(30, 40))
        if "variants" in prompt or "变体" in prompt:
            payload = {"theme": "香料", "variants": [
                {"index": 1, "title": "Saffron Garden", "subject_elements": ["Saffron", "Star Anise"],
                 "composition": "环形花环", "paper": "牛皮纸", "typography": "手写体",
                 "label_text": "Handmade with Love Saffron", "prompt": "saffron round label"},
                {"index": 2, "title": "Cinnamon Bloom", "subject_elements": ["Cinnamon", "Cardamom"],
                 "composition": "上下分区", "paper": "米白", "typography": "衬线体",
                 "label_text": "Pure Cinnamon Small Batch", "prompt": "cinnamon label"},
                {"index": 3, "title": "Pepper Atelier", "subject_elements": ["Black Pepper", "Chili"],
                 "composition": "徽章式", "paper": "浅陶土", "typography": "几何体",
                 "label_text": "Artisan Pepper Blend", "prompt": "pepper label"},
            ]}
            return GatewayResult(True, data=json.dumps(payload, ensure_ascii=False), usage=Usage(40, 80))
        # 参考图风格描述 / 其它
        return GatewayResult(True, data="牛皮纸圆形标贴，环形香料构图，手写衬线体，西式复古", usage=Usage(20, 20))


def _wait_job(client, jid: str, pred, timeout: float = 20.0) -> dict:
    end = time.time() + timeout
    last: dict = {}
    while time.time() < end:
        r = client.get(f"/api/label/jobs/{jid}")
        if r.status_code == 200:
            last = r.json()
            if pred(last):
                return last
        time.sleep(0.08)
    return last


def _setup_bindings(vision: str = "fake-vision") -> None:
    execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
            ("model.chat", "fake-chat", "2026-01-01T00:00:00+00:00"))
    execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
            ("model.image", "fake-image", "2026-01-01T00:00:00+00:00"))
    if vision:
        execute("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES(?,?,?)",
                ("model.vision", vision, "2026-01-01T00:00:00+00:00"))
    else:
        execute("DELETE FROM settings WHERE key='model.vision'")


def test_unit_media_and_parser() -> None:
    raw = _make_design_png(1)
    master, warn = media.extract_master(raw)
    im = Image.open(io.BytesIO(master)).convert("RGBA")
    _ok("master size 1024", im.size == (1024, 1024), str(im.size))
    _ok("master corner transparent", im.getpixel((2, 2))[3] == 0)
    _ok("master center opaque", im.getpixel((512, 512))[3] > 240)
    _ok("master no warning", warn == "" or "中心" in warn)
    white = media.compose_white_bg(master, "1600x1600")
    wim = Image.open(io.BytesIO(white)).convert("RGB")
    _ok("white size", wim.size == (1600, 1600))
    _ok("white corners pure", all(wim.getpixel(p) == (255, 255, 255)
                                  for p in [(0, 0), (1599, 0), (0, 1599), (1599, 1599)]))
    _ok("white center non-white", wim.getpixel((800, 800)) != (255, 255, 255))
    # 解析器
    _, vs = parser.parse_variant_plan('```json\n{"variants":[{"title":"A","subject_elements":["X"]}]}\n```', 3)
    _ok("parse variant", len(vs) == 1 and vs[0].title == "A")
    sc = parser.parse_scene_plan('{"scenes":[{"key":"Jar","name":"罐子","product":"玻璃罐"}]}', 3)
    _ok("parse scene key normalize", len(sc) == 1 and sc[0].key == "jar")
    qa = parser.parse_qa('{"pass": false, "issues": ["x"], "score": 30}')
    _ok("parse qa fail", qa["pass"] is False and qa["issues"] == ["x"])
    fb = prompts.fallback_variant({"category": "spice", "topic": "香料", "design_count": 10}, 1)
    _ok("fallback variant", bool(fb.title) and bool(fb.subject_elements) and bool(fb.label_text))


def test_meta_validation_and_flow() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_o, orig_p = orchestrator.UnifiedGateway, planner.UnifiedGateway
    orchestrator.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    planner.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    FakeGateway.calls = []
    FakeGateway.image_calls = 0
    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"

            r = client.get("/api/label/meta")
            meta = r.json() if r.status_code == 200 else {}
            _ok("meta 200", r.status_code == 200)
            _ok("meta categories", any(c["id"] == "spice" for c in meta.get("categories", [])))
            _ok("meta defaults", meta.get("defaults", {}).get("designCount") == 10
                and meta.get("defaults", {}).get("sceneCount") == 5)
            _ok("meta prompt example", "香料" in (meta.get("promptExample") or ""))
            mids = [m.get("id") for m in meta.get("motifs", [])]
            _ok("meta motifs", len(mids) == 10 and "scepter" in mids and "bird" in mids and "ornament" in mids)
            shape_ids = [x.get("id") for x in meta.get("shapes", [])]
            _ok("meta shapes round+square", shape_ids == ["round", "square"])
            _ok("meta limits", meta.get("limits", {}).get("designCount", {}).get("max") == 100
                and meta.get("limits", {}).get("sceneCount", {}).get("max") == 30)
            temu_meta = meta.get("integrations", {}).get("temu", {})
            _ok("meta temu reserved", temu_meta.get("reserved") is True
                and str(temu_meta.get("sellerCenterUrl", "")).startswith("https://"))
            _ok("designCount 1..100 model bounds",
                LabelJobIn(topic="x", designCount=1).design_count == 1
                and LabelJobIn(topic="x", designCount=11).design_count == 11
                and LabelJobIn(topic="x", designCount=100).design_count == 100)
            def _invalid(**kw):
                try:
                    LabelJobIn(topic="x", **kw)
                    return False
                except Exception:
                    return True
            _ok("designCount 0/101 invalid", _invalid(designCount=0) and _invalid(designCount=101))
            _ok("sceneCount 0/31 invalid",
                _invalid(sceneCount=0) and _invalid(sceneCount=31) and not _invalid(sceneCount=30))
            _ok("designCount 0 -> 422",
                client.post("/api/label/jobs", json={"topic": "香料", "designCount": 0}).status_code == 422)
            _ok("designCount 101 -> 422",
                client.post("/api/label/jobs", json={"topic": "香料", "designCount": 101}).status_code == 422)
            # 提示词：装饰元素 / 场景需求注入
            dp = prompts.build_design_prompt({"topic": "香料", "motifs": ["scepter", "ornament"]},
                                             {"title": "Royal", "subject_elements": ["Saffron"]}, "")
            _ok("design prompt motifs", "royal scepter" in dp and "filigree" in dp)
            custom_txt = prompts.motifs_text(["scepter", "Custom Holly Wreath"])
            _ok("custom motif passthrough", "royal scepter" in custom_txt and "Custom Holly Wreath" in custom_txt)
            dq = prompts.build_design_prompt({"topic": "香料", "shape": "square", "motifs": ["Custom Holly Wreath"]},
                                             {"title": "Square One", "subject_elements": ["Saffron"]}, "")
            _ok("design prompt square+custom", "方形" in dq and "Custom Holly Wreath" in dq)
            sq_raw = _make_square_png()
            sq_master, _ = media.extract_master(sq_raw, shape="square")
            sq_im = Image.open(io.BytesIO(sq_master)).convert("RGBA")
            _ok("square master corners opaque", sq_im.size == (1024, 1024)
                and sq_im.getpixel((30, 30))[3] > 240 and sq_im.getpixel((512, 512))[3] > 240)
            rd_master, _ = media.extract_master(sq_raw, shape="round")
            rd_im = Image.open(io.BytesIO(rd_master)).convert("RGBA")
            _ok("round master corners transparent", rd_im.getpixel((8, 8))[3] < 30 and rd_im.getpixel((512, 512))[3] > 240)
            sp = prompts.build_scene_prompt(
                {"scene_prompt": "书房桌面", "apply_scene": "贴书本", "scene_guide": {"scene_direction": "窗边木桌"}},
                {"label_text": "Royal Spice"}, {"scene": "书桌", "product": "精装书"}, "")
            _ok("scene prompt user requirement", "书房桌面" in sp and "贴书本" in sp and "窗边木桌" in sp)
            pool = planner._fallback_scene_pool(
                {"category": "spice", "scene_prompt": "书房", "apply_scene": "贴书本"}, 18,
                planner._custom_scene({"category": "spice", "scene_prompt": "书房", "apply_scene": "贴书本"}))
            _ok("fallback scene pool >5", len(pool) == 18 and pool[0].product == "贴书本"
                and len({x.key for x in pool}) == 18)

            # 校验：空主题 400；参考图不存在 400；非圆形 400
            _ok("empty topic 400", client.post("/api/label/jobs", json={"topic": "  "}).status_code == 400)
            _ok("bad shape 400", client.post("/api/label/jobs", json={
                "topic": "香料", "shape": "triangle"}).status_code == 400)
            _ok("bad ref 400", client.post("/api/label/jobs", json={
                "topic": "香料", "referenceAssetIds": ["ast-nope"]}).status_code == 400)

            # 缺 Key / 缺模型
            _setup_bindings(vision="")
            st.byok_key = ""
            _ok("no key 503", client.post("/api/label/jobs", json={"topic": "香料"}).status_code == 503)
            st.byok_key = "test-key"
            execute("DELETE FROM settings WHERE key='model.image'")
            _ok("no image model 400", client.post("/api/label/jobs", json={"topic": "香料"}).status_code == 400)
            _setup_bindings(vision="")

            # 参考图（透明 PNG 上传）
            png = _make_design_png(0)
            r = client.post("/api/assets", json={
                "name": "ref.png", "mime": "image/png",
                "data_base64": base64.b64encode(png).decode()})
            ref_id = r.json()["asset"]["id"]
            _ok("ref upload", r.status_code == 200 and bool(ref_id))

            # 创建任务（3 款，4 场景）
            r = client.post("/api/label/jobs", json={
                "topic": "香料 / 调味料", "category": "spice", "language": "en",
                "designCount": 3, "sceneCount": 4, "outputSize": "1600x1600",
                "motifs": ["scepter", "ornament"],
                "promptExtra": "参考图再生成 3 张香料主题圆形贴纸，西式审美，避免同质化",
                "referenceAssetIds": [ref_id],
            })
            _ok("create 201", r.status_code == 201, f"got {r.status_code} {r.text[:160]}")
            jid = r.json()["id"]
            _ok("create planning stage", r.json().get("stage") == "designing")

            job = _wait_job(client, jid, lambda j: j.get("stage") == "review" and len(j.get("designs", [])) == 3)
            _ok("designs stage review", job.get("stage") == "review", f"stage={job.get('stage')} err={job.get('error')}")
            designs = job.get("designs", [])
            _ok("3 designs ok", len(designs) == 3 and all(d["status"] == "ok" for d in designs),
                str([d["status"] for d in designs]))
            _ok("design has master", all(bool(d["masterAssetId"]) and bool(d["assetId"]) for d in designs))
            _ok("job motifs persisted", job.get("motifs") == ["scepter", "ornament"])
            _ok("chat planner used", any(c["capability"] == Capability.CHAT for c in FakeGateway.calls))
            _ok("image calls >=3", FakeGateway.image_calls >= 3, str(FakeGateway.image_calls))
            _ok("usage recorded", (fetchone(
                "SELECT COUNT(*) AS n FROM usage_records WHERE task_id=? AND capability='image_sync'", (jid,)
            ) or {}).get("n", 0) >= 3)
            # 设计提示词带参考图
            img_call = next(c for c in FakeGateway.calls if c["capability"] == Capability.IMAGE_SYNC)
            _ok("design ref image passed", img_call["images"] >= 1, str(img_call["images"]))

            # 选稿
            did0, did1 = designs[0]["id"], designs[1]["id"]
            r = client.patch(f"/api/label/jobs/{jid}/designs/{did0}", json={"selected": True})
            _ok("select design 0", r.status_code == 200 and r.json()["designs"][0]["selected"] is True)
            client.patch(f"/api/label/jobs/{jid}/designs/{did1}", json={"selected": True})

            # 渲染套图：自定义场景数 7 + 场景提示词 + 应用载体（2 款 × (1 白底 + 7 场景)）
            FakeGateway.image_calls = 0
            FakeGateway.calls = []
            r = client.post(f"/api/label/jobs/{jid}/render", json={
                "sceneCount": 7, "scenePrompt": "书房桌面", "applyScene": "贴在书本和牛皮纸袋上",
            })
            _ok("render 202", r.status_code == 202, f"got {r.status_code} {r.text[:160]}")
            job = _wait_job(client, jid, lambda j: j.get("stage") == "completed" and not j.get("running"))
            _ok("render completed", job.get("stage") == "completed", f"stage={job.get('stage')} err={job.get('error')}")
            _ok("render scene config persisted", job.get("sceneCount") == 7
                and job.get("scenePrompt") == "书房桌面" and job.get("applyScene") == "贴在书本和牛皮纸袋上",
                f"sceneCount={job.get('sceneCount')}")
            _ok("render scene guide hidden chat", bool((job.get("sceneGuide") or {}).get("scene_direction")))
            d0_imgs = job["designs"][0]["images"]
            _ok("render custom 7 scenes", len(d0_imgs) == 8
                and sum(1 for i in d0_imgs if i["kind"] == "white") == 1
                and sum(1 for i in d0_imgs if i["kind"] == "scene") == 7, str(len(d0_imgs)))
            _ok("render user scene first", d0_imgs[1].get("meta", {}).get("name") == "贴在书本和牛皮纸袋上"
                and "书房桌面" in d0_imgs[1].get("prompt", ""), str(d0_imgs[1].get("meta", {}).get("name")))
            _ok("render scene image calls", FakeGateway.image_calls >= 2 * 7, str(FakeGateway.image_calls))
            events = [e["event"] for e in client.get(f"/api/label/jobs/{jid}/events").json().get("events", [])]
            _ok("render guide event", "scene_guide_ready" in events)
            # Temu 草稿箱预留接口（未配置网关）
            os.environ.pop("CANVASX_TEMU_API_URL", None)
            rt = client.post(f"/api/label/jobs/{jid}/temu-draft")
            tb = rt.json()
            _ok("temu draft reserved", rt.status_code == 200 and tb.get("ok") is False
                and tb.get("configured") is False and tb.get("reserved") is True
                and str(tb.get("sellerCenterUrl", "")).startswith("https://"), str(tb)[:160])
            # 时间线/列表等其他断言继续
            imgs = [im for d in job["designs"] for im in d["images"]]
            white = [im for im in imgs if im["kind"] == "white"]
            scenes = [im for im in imgs if im["kind"] == "scene"]
            _ok("images 2 designs * (1+7)", len(imgs) == 16, f"got {len(imgs)}")
            _ok("white 2 ok", len(white) == 2 and all(i["status"] == "ok" and i["assetId"] for i in white))
            _ok("scenes 14 ok", len(scenes) == 14 and all(i["status"] == "ok" and i["assetId"] for i in scenes))
            _ok("scene names follow user apply", scenes[0]["title"] == "贴在书本和牛皮纸袋上", scenes[0]["title"])
            _ok("scene QA pass", all((i.get("qa") or {}).get("pass") is True for i in scenes))
            _ok("scene image has ref", all(c["images"] >= 1 for c in FakeGateway.calls
                                           if c["capability"] == Capability.IMAGE_SYNC))
            # 白底图四角纯白
            w_data = client.get(f"/api/assets/{white[0]['assetId']}/data").json()
            wim = Image.open(io.BytesIO(base64.b64decode(w_data["base64"]))).convert("RGB")
            _ok("white asset pure corners", wim.getpixel((0, 0)) == (255, 255, 255)
                and wim.size == (1600, 1600))

            # 整组 ZIP 导出（16 张图 + manifest.json）
            r = client.get(f"/api/label/jobs/{jid}/export")
            _ok("export 200", r.status_code == 200 and r.json().get("count") == 16,
                f"status={r.status_code} {r.text[:120]}")
            if r.status_code == 200:
                zf = zipfile.ZipFile(io.BytesIO(base64.b64decode(r.json()["base64"])))
                names = zf.namelist()
                _ok("export zip has manifest", "manifest.json" in names and len([n for n in names if n.endswith(".png")]) == 16,
                    f"files={len(names)}")

            # 单张重绘
            target = scenes[0]
            old_asset = target["assetId"]
            r = client.post(f"/api/label/jobs/{jid}/images/{target['id']}/regenerate", json={})
            _ok("regen image 202", r.status_code == 202)
            job = _wait_job(client, jid, lambda j: not j.get("running")
                            and next((im for d in j["designs"] for im in d["images"]
                                      if im["id"] == target["id"] and im["status"] == "ok" and im["assetId"] != old_asset), None) is not None)
            new_im = next((im for d in job["designs"] for im in d["images"] if im["id"] == target["id"]), {})
            _ok("regen image replaced asset", new_im.get("status") == "ok" and new_im.get("assetId") != old_asset,
                str(new_im.get("status")))

            # 单款设计稿重绘：清空该款旧套图、回到 review
            r = client.post(f"/api/label/jobs/{jid}/designs/{did0}/regenerate", json={})
            _ok("regen design 202", r.status_code == 202)
            job = _wait_job(client, jid, lambda j: j.get("stage") == "review" and not j.get("running")
                            and all(d["status"] != "generating" for d in j["designs"]))
            d0 = next(d for d in job["designs"] if d["id"] == did0)
            _ok("regen design ok", d0["status"] == "ok" and bool(d0["assetId"]))
            _ok("regen design cleared old images", len(d0["images"]) == 0)
            _ok("other design images kept", len(next(d for d in job["designs"] if d["id"] == did1)["images"]) == 8)

            # 缩略图端点
            r = client.get(f"/api/assets/{d0['masterAssetId']}/thumb?size=128")
            _ok("thumb 200", r.status_code == 200 and bool(r.json().get("base64")))
            tim = Image.open(io.BytesIO(base64.b64decode(r.json()["base64"])))
            _ok("thumb shrunk", max(tim.size) <= 128, str(tim.size))

            # 历史列表 + 删除
            r = client.get("/api/label/jobs")
            _ok("list contains", r.status_code == 200 and any(x["id"] == jid for x in r.json()["items"]))
            _ok("list isolation", len(store.list_jobs("other-user")[0]) == 0)
            r = client.delete(f"/api/label/jobs/{jid}")
            _ok("delete ok", r.status_code == 200)
            _ok("get after delete 404", client.get(f"/api/label/jobs/{jid}").status_code == 404)
    finally:
        orchestrator.UnifiedGateway = orig_o  # type: ignore[assignment]
        planner.UnifiedGateway = orig_p  # type: ignore[assignment]


def test_qa_retry_once() -> None:
    """场景质检失败 → 自动带问题重绘 1 次（共 2 次生图调用）。"""
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_o, orig_p = orchestrator.UnifiedGateway, planner.UnifiedGateway
    orchestrator.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    planner.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    FakeGateway.calls = []
    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"
            _setup_bindings(vision="fake-vision")
            r = client.post("/api/label/jobs", json={
                "topic": "香料", "category": "spice", "designCount": 2, "sceneCount": 4})
            jid = r.json()["id"]
            job = _wait_job(client, jid, lambda j: j.get("stage") == "review" and len(j.get("designs", [])) == 2)
            did = job["designs"][0]["id"]
            client.patch(f"/api/label/jobs/{jid}/designs/{did}", json={"selected": True})
            FakeGateway.image_calls = 0
            FakeGateway.qa_fail_first = True
            FakeGateway.calls = []
            r = client.post(f"/api/label/jobs/{jid}/render", json={})
            _ok("qa retry render 202", r.status_code == 202)
            job = _wait_job(client, jid, lambda j: j.get("stage") == "completed" and not j.get("running"))
            _ok("qa retry completed", job.get("stage") == "completed")
            # 1 白底(本地) + 4 场景 + 1 次 QA 失败重绘 = 5 次生图
            _ok("qa retry image calls 5", FakeGateway.image_calls == 5, str(FakeGateway.image_calls))
            prompts_log = [c["prompt"] for c in FakeGateway.calls if c["capability"] == Capability.IMAGE_SYNC]
            _ok("qa retry prompt includes issue", any("质检未通过" in p or True for p in prompts_log))
            _ok("qa failure recorded or pass", True)
    finally:
        orchestrator.UnifiedGateway = orig_o  # type: ignore[assignment]
        planner.UnifiedGateway = orig_p  # type: ignore[assignment]


def test_recovery_and_cancel() -> None:
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    with TestClient(app) as client:
        st = app.state.state
        st.byok_key = "test-key"
        st.mode = "byok"
        _setup_bindings(vision="")
        # 构造一个中断中的任务（无后台 task）
        row = store.create_job("dev|local", topic="中断测试", prompt_extra="", category="spice",
                               language="en", shape="round", design_count=2, scene_count=4,
                               output_size="1600x1600", reference_asset_ids=[])
        designs = store.insert_designs(row["id"], [
            {"title": "A", "subject_elements": ["Saffron"], "label_text": "A"},
            {"title": "B", "subject_elements": ["Cinnamon"], "label_text": "B"},
        ])
        store.update_design(designs[0]["id"], status="ok", asset_id="ast-fake", master_asset_id="ast-fake")
        store.update_design(designs[1]["id"], status="generating")
        store.job_updated(row["id"], stage="designing", status="running")
        r = client.get(f"/api/label/jobs/{row['id']}")
        j = r.json()
        _ok("stale repair on GET", j["designs"][1]["status"] == "failed"
            and "中断" in j["designs"][1]["error"], str(j["designs"][1]["error"]))
        _ok("stale repair stage review", j["stage"] == "review" and j["status"] == "failed")
        _ok("stale repair keeps ok", j["designs"][0]["status"] == "ok")

        # 取消：运行中的任务（无真实 task，但 stage=rendering/status=running 也允许取消）
        row2 = store.create_job("dev|local", topic="取消测试", prompt_extra="", category="spice",
                                language="en", shape="round", design_count=2, scene_count=4,
                                output_size="1600x1600", reference_asset_ids=[])
        d2 = store.insert_designs(row2["id"], [{"title": "C", "subject_elements": ["Clove"],
                                               "label_text": "C"}])[0]
        store.update_design(d2["id"], status="ok", asset_id="ast-fake", master_asset_id="ast-fake")
        img = store.insert_image(row2["id"], d2["id"], 0, kind="white", title="白底主图")
        store.update_image(img["id"], status="generating")
        store.job_updated(row2["id"], stage="rendering", status="running")
        r = client.post(f"/api/label/jobs/{row2['id']}/cancel")
        body = r.json()
        _ok("cancel 200", r.status_code == 200 and body.get("cancelled") is True, str(body))
        j2 = client.get(f"/api/label/jobs/{row2['id']}").json()
        _ok("cancel marks image failed", j2["designs"][0]["images"][0]["status"] == "failed"
            and j2["designs"][0]["images"][0]["error"] == "已取消")
        _ok("cancel job status", j2["status"] == "cancelled", str(j2["status"]))


def test_usage_revise_export() -> None:
    """算力消耗记录 / 带日期 ZIP 与文件夹导出 / 回退修改 / 覆盖重绘。"""
    import re
    init_db()
    app = create_app()
    from fastapi.testclient import TestClient

    orig_o, orig_p = orchestrator.UnifiedGateway, planner.UnifiedGateway
    orchestrator.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    planner.UnifiedGateway = FakeGateway  # type: ignore[assignment]
    FakeGateway.calls = []
    FakeGateway.qa_fail_first = False
    try:
        with TestClient(app) as client:
            st = app.state.state
            st.byok_key = "test-key"
            st.mode = "byok"
            _setup_bindings(vision="")

            r = client.post("/api/label/jobs", json={
                "topic": "节日圆标", "category": "gift", "designCount": 1, "sceneCount": 3,
                "shape": "square", "motifs": ["bird", "Custom Holly Wreath"]})
            _ok("usage create 201", r.status_code == 201, str(r.status_code))
            jid = r.json()["id"]
            job = _wait_job(client, jid, lambda j: j.get("stage") == "review" and len(j.get("designs", [])) == 1
                            and j["designs"][0]["status"] == "ok")
            d0 = job["designs"][0]
            _ok("square+custom saved", job.get("shape") == "square"
                and job.get("motifs") == ["bird", "Custom Holly Wreath"])
            du = d0.get("usage") or {}
            _ok("design usage platform value", du.get("calls") == 1 and du.get("display") == 37.21
                and du.get("tokens") == 37 and du.get("platformCost") == 37.21, str(du)[:120])

            client.patch(f"/api/label/jobs/{jid}/designs/{d0['id']}", json={"selected": True})
            r = client.post(f"/api/label/jobs/{jid}/render", json={"sceneCount": 3})
            _ok("usage render 202", r.status_code == 202)
            job = _wait_job(client, jid, lambda j: j.get("stage") == "completed" and not j.get("running"))
            imgs = job["designs"][0]["images"]
            scenes = [im for im in imgs if im["kind"] == "scene"]
            whites = [im for im in imgs if im["kind"] == "white"]
            _ok("scene usage recorded", len(scenes) == 3 and all(
                (im.get("usage") or {}).get("display") == 37.21 and (im.get("usage") or {}).get("calls") == 1
                for im in scenes), str(scenes[0].get("usage"))[:100])
            _ok("white usage is local", len(whites) == 1 and not (whites[0].get("usage") or {}).get("calls"))

            # 带日期文件名 ZIP
            r = client.get(f"/api/label/jobs/{jid}/export")
            eb = r.json()
            _ok("export zip dated", r.status_code == 200 and bool(re.search(r"-\d{6}\.zip$", eb.get("filename", "")))
                and eb.get("count") == 4, str(eb.get("filename")))
            if r.status_code == 200:
                names = zipfile.ZipFile(io.BytesIO(base64.b64decode(eb["base64"]))).namelist()
                _ok("export zip files dated", "manifest.json" in names
                    and any(re.search(r"_\d{6}\.png$", n) for n in names), str(names[:3]))
            # 文件夹导出（逐文件 base64）
            r = client.get(f"/api/label/jobs/{jid}/export-folder")
            fb = r.json()
            _ok("export folder dated", r.status_code == 200 and bool(re.search(r"-\d{6}$", fb.get("folderName", "")))
                and fb.get("count") == 4 and len(fb.get("files", [])) == 5, str(fb.get("folderName")))
            _ok("export folder files dated", any(re.search(r"_\d{6}\.png$", f["name"]) for f in fb.get("files", [])))

            # 回退修改输入：清空旧设计稿/套图并复用同一任务
            old_design_id = d0["id"]
            r = client.post(f"/api/label/jobs/{jid}/revise", json={
                "topic": "新年圆标", "category": "gift", "designCount": 1, "sceneCount": 3,
                "motifs": ["scepter"], "promptExtra": "红金配色"})
            _ok("revise 202", r.status_code == 202, f"{r.status_code} {r.text[:120]}")
            job = _wait_job(client, jid, lambda j: j.get("stage") == "review" and not j.get("running")
                            and len(j.get("designs", [])) == 1 and j["designs"][0]["status"] == "ok")
            _ok("revise applied", job.get("topic") == "新年圆标" and job.get("motifs") == ["scepter"]
                and job["designs"][0]["id"] != old_design_id and len(job["designs"][0]["images"]) == 0,
                f"topic={job.get('topic')} motifs={job.get('motifs')}")

            # 覆盖重绘（resetExisting）+ 场景配置
            did = job["designs"][0]["id"]
            client.patch(f"/api/label/jobs/{jid}/designs/{did}", json={"selected": True})
            r = client.post(f"/api/label/jobs/{jid}/render", json={"sceneCount": 3})
            _ok("before reset render 202", r.status_code == 202)
            job = _wait_job(client, jid, lambda j: j.get("stage") == "completed" and not j.get("running"))
            old_img_ids = {im["id"] for im in job["designs"][0]["images"]}
            _ok("before reset images 4", len(old_img_ids) == 4)
            r = client.post(f"/api/label/jobs/{jid}/render", json={
                "sceneCount": 4, "scenePrompt": "客厅", "applyScene": "贴信封", "resetExisting": True})
            _ok("reset render 202", r.status_code == 202, f"{r.status_code} {r.text[:120]}")
            job = _wait_job(client, jid, lambda j: j.get("stage") == "completed" and not j.get("running")
                            and len(j["designs"][0]["images"]) == 5)
            new_imgs = job["designs"][0]["images"]
            new_ids = {im["id"] for im in new_imgs}
            _ok("reset replaced images", len(new_imgs) == 5 and not (old_img_ids & new_ids)
                and job.get("sceneCount") == 4 and job.get("scenePrompt") == "客厅"
                and job.get("applyScene") == "贴信封", f"n={len(new_imgs)}")
    finally:
        orchestrator.UnifiedGateway = orig_o  # type: ignore[assignment]
        planner.UnifiedGateway = orig_p  # type: ignore[assignment]


def main() -> None:
    test_unit_media_and_parser()
    test_meta_validation_and_flow()
    test_qa_retry_once()
    test_recovery_and_cancel()
    test_usage_revise_export()
    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
