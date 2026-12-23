"""标贴套图工作台 API（docs/16）：批量任务台样式二。

任务流：创建（变体规划 + N 款设计稿）→ 选稿 → 套图渲染（白底 + 场景）→ 单款/单张重绘。
所有模型调用走 UnifiedGateway，后台任务由 label.orchestrator 调度，状态全量落 SQLite。
"""
from __future__ import annotations

import base64
import io
import json
import re
import zipfile
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from ..auth import UserCtx, current_user
from ..db import fetchone
from ..label import integrations, media, orchestrator, prompts, store
from ..label.models import DesignPatch, LabelJobIn, RenderIn

router = APIRouter(prefix="/api/label")

ALLOWED_OUTPUT_SIZES = {"1600x1600", "1080x1080", "2048x2048"}
_CATEGORY_IDS = {c["id"] for c in prompts.meta_payload({})["categories"]}


def _state(request: Request):
    from .routes import state
    return state(request)


def _bindings() -> dict[str, str]:
    from .routes import _bindings
    return _bindings()


def _check_ready(st, kind: str = "image") -> None:
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    b = _bindings()
    if kind == "image" and not (b.get("image") or "").strip():
        raise HTTPException(400, "未绑定生图模型，请先在设置里绑定")


def _norm_refs(ids: list[str]) -> list[str]:
    out: list[str] = []
    for aid in ids or []:
        aid = (aid or "").strip()
        if aid and aid not in out:
            out.append(aid)
    if len(out) > 4:
        raise HTTPException(400, "参考图最多 4 张")
    for aid in out:
        if not fetchone("SELECT id FROM assets WHERE id=?", (aid,)):
            raise HTTPException(400, f"参考图不存在：{aid}")
    return out


def _get_job_or_404(jid: str, user: UserCtx) -> dict[str, Any]:
    row = store.get_job(jid, user.sub)
    if not row:
        raise HTTPException(404, "任务不存在")
    return row


def _serialize(jid: str, row: dict[str, Any]) -> dict[str, Any]:
    data = store.serialize_job(row)
    data["running"] = bool(orchestrator.is_job_running(jid))
    return data


@router.get("/meta")
async def label_meta(_user: UserCtx = Depends(current_user)):
    return prompts.meta_payload(_bindings())


def _validated_inputs(body: LabelJobIn) -> dict[str, Any]:
    topic = (body.topic or "").strip()
    if not topic:
        raise HTTPException(400, "请填写主题 / 品类")
    if len(topic) > 120:
        raise HTTPException(400, "主题不能超过 120 字")
    extra = (body.prompt_extra or "").strip()
    if len(extra) > 2000:
        raise HTTPException(400, "补充要求不能超过 2000 字")
    if body.shape not in ("round", "square"):
        raise HTTPException(400, "当前版本仅支持圆形或方形标贴")
    if body.output_size not in ALLOWED_OUTPUT_SIZES:
        raise HTTPException(400, "不支持的输出尺寸")
    category = body.category.strip() if body.category else "other"
    if category not in _CATEGORY_IDS:
        category = "other"
    refs = _norm_refs(body.reference_asset_ids)
    # 装饰元素：默认 10 个由前端管理；支持用户自定义增删，自定义元素按名称 / 描述原样进入提示词
    motifs: list[str] = []
    for m in body.motifs or []:
        mid = str(m or "").strip()[:60]
        if mid and mid not in motifs:
            motifs.append(mid)
    motifs = motifs[:24]
    return {
        "topic": topic, "extra": extra, "category": category, "language": body.language,
        "shape": body.shape, "design_count": int(body.design_count),
        "scene_count": int(body.scene_count), "output_size": body.output_size,
        "refs": refs, "motifs": motifs,
    }


@router.post("/jobs", status_code=201)
async def create_job(body: LabelJobIn, request: Request, user: UserCtx = Depends(current_user)):
    v = _validated_inputs(body)
    st = _state(request)
    _check_ready(st, "image")
    row = store.create_job(
        user.sub, topic=v["topic"], prompt_extra=v["extra"], category=v["category"],
        language=v["language"], shape=v["shape"], design_count=v["design_count"],
        scene_count=v["scene_count"], output_size=v["output_size"],
        reference_asset_ids=v["refs"], motifs=v["motifs"],
    )
    store.add_event(row["id"], "job_created", {
        "topic": v["topic"], "category": v["category"], "designCount": v["design_count"],
        "sceneCount": v["scene_count"], "refs": len(v["refs"]), "motifs": v["motifs"],
    })
    orchestrator.start_design_task(row["id"], st)
    return _serialize(row["id"], row)


@router.post("/jobs/{jid}/revise", status_code=202)
async def revise_job(jid: str, body: LabelJobIn, request: Request, user: UserCtx = Depends(current_user)):
    """回退到第一步修改输入：清空旧设计稿/套图并用同一任务 id 重新生成。"""
    row = _get_job_or_404(jid, user)
    if orchestrator.is_job_running(jid) or row["status"] == "running" or row["stage"] in ("designing", "rendering"):
        raise HTTPException(409, "任务进行中，请先取消后再修改")
    v = _validated_inputs(body)
    st = _state(request)
    _check_ready(st, "image")
    store.revise_job(
        jid, topic=v["topic"], prompt_extra=v["extra"], category=v["category"],
        language=v["language"], shape=v["shape"], design_count=v["design_count"],
        scene_count=v["scene_count"], output_size=v["output_size"],
        reference_asset_ids=v["refs"], motifs=v["motifs"],
    )
    store.add_event(jid, "job_revised", {
        "topic": v["topic"], "designCount": v["design_count"], "motifs": v["motifs"],
        "refs": len(v["refs"]),
    })
    orchestrator.start_design_task(jid, st)
    fresh = _get_job_or_404(jid, user)
    return _serialize(jid, fresh)


@router.get("/jobs")
async def list_jobs(limit: int = 30, offset: int = 0, user: UserCtx = Depends(current_user)):
    limit = max(1, min(100, int(limit)))
    offset = max(0, int(offset))
    rows, total = store.list_jobs(user.sub, limit=limit, offset=offset)
    return {"items": [store.serialize_list_item(r) for r in rows], "total": total}


@router.get("/jobs/{jid}")
async def get_job(jid: str, user: UserCtx = Depends(current_user)):
    row = _get_job_or_404(jid, user)
    try:
        orchestrator.repair_if_stale(jid)
    except Exception:
        pass
    row = _get_job_or_404(jid, user)
    return _serialize(jid, row)


@router.delete("/jobs/{jid}")
async def delete_job(jid: str, user: UserCtx = Depends(current_user)):
    row = _get_job_or_404(jid, user)
    if orchestrator.is_job_running(jid) or row["stage"] in ("designing", "rendering"):
        raise HTTPException(409, "任务进行中，请先取消")
    store.delete_job(jid, user.sub)
    return {"ok": True}


@router.post("/jobs/{jid}/cancel")
async def cancel_job(jid: str, request: Request, user: UserCtx = Depends(current_user)):
    _get_job_or_404(jid, user)
    st = _state(request)
    cancelled = await orchestrator.cancel_job(jid, st)
    row = _get_job_or_404(jid, user)
    return {"ok": True, "cancelled": bool(cancelled), "stage": row["stage"], "status": row["status"]}


@router.get("/jobs/{jid}/events")
async def job_events(jid: str, limit: int = 300, user: UserCtx = Depends(current_user)):
    _get_job_or_404(jid, user)
    return {"events": store.list_events(jid, limit=max(1, min(500, int(limit))))}


@router.patch("/jobs/{jid}/designs/{did}")
async def patch_design(jid: str, did: str, body: DesignPatch, user: UserCtx = Depends(current_user)):
    row = _get_job_or_404(jid, user)
    design = store.get_design(did, jid)
    if not design:
        raise HTTPException(404, "设计稿不存在")
    if orchestrator.is_job_running(jid):
        raise HTTPException(409, "任务进行中，请稍候")
    fields: dict[str, Any] = {}
    if body.selected is not None:
        fields["selected"] = bool(body.selected)
    if body.title is not None:
        t = body.title.strip()[:60]
        if t:
            fields["title"] = t
    if fields:
        store.update_design(did, **fields)
        store.add_event(jid, "design_patched", {"fields": sorted(fields.keys())}, design_id=did,
                        idx=design["idx"])
    return _serialize(jid, store.get_job(jid, user.sub) or row)


@router.post("/jobs/{jid}/designs/{did}/regenerate", status_code=202)
async def regenerate_design(jid: str, did: str, request: Request, user: UserCtx = Depends(current_user)):
    _get_job_or_404(jid, user)
    design = store.get_design(did, jid)
    if not design:
        raise HTTPException(404, "设计稿不存在")
    if orchestrator.is_job_running(jid):
        raise HTTPException(409, "任务进行中，请稍候")
    st = _state(request)
    _check_ready(st, "image")
    orchestrator.start_design_regen_task(jid, did, st)
    return {"ok": True}


@router.post("/jobs/{jid}/render", status_code=202)
async def render_job(jid: str, request: Request, body: RenderIn | None = None,
                     user: UserCtx = Depends(current_user)):
    row = _get_job_or_404(jid, user)
    if orchestrator.is_job_running(jid) or row["status"] == "running" or row["stage"] in ("designing", "rendering"):
        raise HTTPException(409, "任务进行中，请稍候")
    designs = store.list_designs(jid)
    design_ids: list[str] | None = None
    if body and body.design_ids is not None:
        valid = {d["id"] for d in designs}
        bad = [x for x in body.design_ids if x not in valid]
        if bad:
            raise HTTPException(400, f"设计稿不存在：{bad[:3]}")
        design_ids = list(dict.fromkeys(body.design_ids))
        if not design_ids:
            raise HTTPException(400, "请先选择至少一款设计稿")
    else:
        selected = [d for d in designs if d["selected"]]
        if not selected:
            raise HTTPException(400, "请先选择至少一款设计稿")
    st = _state(request)
    _check_ready(st, "image")
    fields: dict[str, Any] = {}
    if body is not None:
        if body.scene_count is not None:
            fields["scene_count"] = int(body.scene_count)
        if body.scene_prompt is not None:
            sp = body.scene_prompt.strip()
            if len(sp) > 300:
                raise HTTPException(400, "场景提示词不能超过 300 字")
            fields["scene_prompt"] = sp
        if body.apply_scene is not None:
            ap = body.apply_scene.strip()
            if len(ap) > 300:
                raise HTTPException(400, "应用场景 / 载体不能超过 300 字")
            fields["apply_scene"] = ap
    if fields:
        changed_scene = (
            ("scene_prompt" in fields and fields["scene_prompt"] != (row.get("scene_prompt") or ""))
            or ("apply_scene" in fields and fields["apply_scene"] != (row.get("apply_scene") or ""))
        )
        if changed_scene:
            fields["scene_guide_json"] = {}
        store.job_updated(jid, **fields)
        store.add_event(jid, "render_config", {
            "sceneCount": fields.get("scene_count", row.get("scene_count")),
            "scenePrompt": bool(fields.get("scene_prompt", row.get("scene_prompt"))),
            "applyScene": bool(fields.get("apply_scene", row.get("apply_scene"))),
        })
    reset_existing = bool(body.reset_existing) if body is not None else False
    store.job_updated(jid, stage="rendering", status="running", error="")
    orchestrator.start_render_task(jid, st, design_ids, reset_existing=reset_existing)
    return {"ok": True, "stage": "rendering", "resetExisting": reset_existing}


@router.post("/jobs/{jid}/images/{iid}/regenerate", status_code=202)
async def regenerate_image(jid: str, iid: str, request: Request, user: UserCtx = Depends(current_user)):
    _get_job_or_404(jid, user)
    img = store.get_image(iid, jid)
    if not img:
        raise HTTPException(404, "套图不存在")
    if orchestrator.is_job_running(jid):
        raise HTTPException(409, "任务进行中，请稍候")
    st = _state(request)
    _check_ready(st, "image")
    orchestrator.start_image_regen_task(jid, iid, st)
    return {"ok": True}


def _date_code() -> str:
    """导出文件名日期码：如 261224（YYMMDD，本地时间）。"""
    return datetime.now().strftime("%y%m%d")


def _safe_part(text: str, limit: int = 22) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "_", str(text or "")).strip("._ ")
    return (cleaned[:limit] or "design")


def _export_bundle(data: dict[str, Any]) -> tuple[str, list[tuple[str, bytes]], dict[str, Any]]:
    """生成导出基础名（带日期）+ 文件清单（图片带日期）+ manifest。"""
    date = _date_code()
    base = f"CanvasX-贴纸图-{_safe_part(data.get('topic') or '')}-{date}"
    manifest: dict[str, Any] = {
        "topic": data["topic"], "category": data["category"], "language": data["language"],
        "outputSize": data["outputSize"], "styleSummary": data["styleSummary"],
        "scenePrompt": data.get("scenePrompt") or "", "applyScene": data.get("applyScene") or "",
        "motifs": data.get("motifs") or [], "dateCode": date, "designs": [],
    }
    files: list[tuple[str, bytes]] = []
    for d in data["designs"]:
        entry: dict[str, Any] = {
            "index": d["idx"] + 1, "title": d["title"], "spec": d["spec"], "images": [],
        }
        for im in d["images"]:
            if im["status"] != "ok" or not im["assetId"]:
                continue
            got = media.load_asset_bytes(im["assetId"])
            if not got:
                continue
            raw, mime = got
            ext = ".jpg" if "jpeg" in (mime or "") else ".png"
            kind = "white" if im["kind"] == "white" else "scene"
            safe = _safe_part(f"{d['idx'] + 1:02d}_{d['title'] or 'design'}_{kind}_{im['idx']}_{date}", 72)
            arc = f"{safe}{ext}"
            files.append((arc, raw))
            entry["images"].append({
                "file": arc, "kind": im["kind"], "title": im["title"],
                "sceneKey": im["sceneKey"], "meta": im.get("meta") or {},
                "prompt": im.get("prompt") or "", "qa": im.get("qa") or {},
                "usage": im.get("usage") or {},
            })
        if entry["images"]:
            manifest["designs"].append(entry)
    return base, files, manifest


@router.get("/jobs/{jid}/export")
async def export_job(jid: str, user: UserCtx = Depends(current_user)):
    """打包下载 ZIP：所有已完成图片 + manifest.json，文件名带日期（YYMMDD）。"""
    row = _get_job_or_404(jid, user)
    data = store.serialize_job(row)
    base, files, manifest = _export_bundle(data)
    if not files:
        raise HTTPException(400, "还没有可导出的图片，请先生成套图")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for arc, raw in files:
            zf.writestr(arc, raw)
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return {
        "filename": f"{base}.zip",
        "count": len(files),
        "base64": base64.b64encode(buf.getvalue()).decode(),
    }


@router.get("/jobs/{jid}/export-folder")
async def export_folder(jid: str, user: UserCtx = Depends(current_user)):
    """导出文件夹：返回带日期的文件夹名与逐张图片 + manifest（前端自选保存目录后写入）。"""
    row = _get_job_or_404(jid, user)
    data = store.serialize_job(row)
    base, files, manifest = _export_bundle(data)
    if not files:
        raise HTTPException(400, "还没有可导出的图片，请先生成套图")
    out_files = [{"name": arc, "base64": base64.b64encode(raw).decode()} for arc, raw in files]
    out_files.append({
        "name": "manifest.json",
        "base64": base64.b64encode(json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")).decode(),
    })
    return {
        "folderName": base,
        "dateCode": manifest["dateCode"],
        "count": len(files),
        "files": out_files,
    }


@router.post("/jobs/{jid}/temu-draft")
async def publish_temu_draft_endpoint(jid: str, user: UserCtx = Depends(current_user)):
    """预留：把当前套图任务发送到 Temu 商品草稿箱（未配置网关时返回提示与卖家后台链接）。"""
    row = _get_job_or_404(jid, user)
    data = store.serialize_job(row)
    ok_images = sum(
        1 for d in data.get("designs") or [] for im in d.get("images") or []
        if im.get("status") == "ok" and im.get("assetId")
    )
    if ok_images == 0:
        raise HTTPException(400, "还没有可发布的套图，请先生成场景图")
    return await integrations.publish_temu_draft(data)
