"""标贴套图 · 生成编排（设计稿变体 / 套图渲染 / 单款单张重绘 / 取消 / 恢复）。

运行态保存在 SQLite，进程内用 asyncio.Semaphore 控并发；所有付费调用走 UnifiedGateway 并记账。
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

from ..db import fetchall
from ..gateway import Capability, GatewayRequest, UnifiedGateway, record_usage
from ..redbook.media import fetch_generated_images
from . import cost_policy, media, planner, prompts, store
from .constants import DEFAULT_FIG3_SPEC, DEFAULT_FIG4_SPEC, IMAGE_REQUEST_SIZE, IMAGE_SIZE

logger = logging.getLogger(__name__)

_TASKS: dict[str, asyncio.Task] = {}
_CANCEL: set[str] = set()


def _bindings() -> dict[str, str]:
    from ..api.routes import _bindings
    return _bindings()


def _concurrency() -> int:
    return cost_policy.concurrency()


def _loads(raw: Any, default: Any) -> Any:
    import json
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def is_job_running(job_id: str) -> bool:
    return any(k == job_id or k.startswith(job_id + ":") for k in _TASKS)


def _track(key: str, coro: Any) -> asyncio.Task:
    task = asyncio.create_task(coro)

    def _cleanup(t: asyncio.Task) -> None:
        if _TASKS.get(key) is t:
            _TASKS.pop(key, None)

    _TASKS[key] = task
    task.add_done_callback(_cleanup)
    return task


def _prepare_ref_urls(ref_ids: list[str]) -> list[str]:
    """省算力：设计稿生图最多直传 1 张低分辨率主参考，其余参考图只参与风格摘要。"""
    for aid in (ref_ids or [])[:cost_policy.DIRECT_REF_LIMIT]:
        got = media.load_asset_bytes(aid)
        if not got:
            continue
        raw, mime = got
        return [media.make_model_data_url(
            raw, mime, max_side=cost_policy.REF_IMAGE_MAX_SIDE, max_kb=cost_policy.REF_IMAGE_MAX_KB)]
    return []


def _master_bytes(st, design: dict[str, Any]) -> bytes | None:
    for aid in (design.get("master_asset_id"), design.get("asset_id")):
        if aid:
            got = media.load_asset_bytes(aid)
            if got:
                return got[0]
    return None


def _usage_display(u: dict[str, Any]) -> tuple[float, str]:
    if u.get("platformCost") is not None:
        return round(float(u.get("platformCost") or 0), 2), "credits"
    tokens = int(u.get("tokens") or 0)
    if tokens > 0:
        return float(tokens), "tokens"
    cost = float(u.get("cost") or 0)
    if cost > 0:
        return round(cost, 2), "credits"
    return float(int(u.get("images") or u.get("calls") or 1)), "count"


def _usage_snapshot(res: Any, rec: dict[str, Any] | None, model: str) -> dict[str, Any]:
    raw = dict(getattr(getattr(res, "usage", None), "raw", {}) or {})
    usage_obj = getattr(res, "usage", None)

    def _int(v: Any) -> int:
        try:
            return int(v or 0)
        except Exception:
            return 0

    prompt = _int(getattr(usage_obj, "prompt_tokens", 0)) or _int(raw.get("prompt_tokens") or raw.get("input_tokens"))
    completion = _int(getattr(usage_obj, "completion_tokens", 0)) or _int(raw.get("completion_tokens") or raw.get("output_tokens"))
    total = _int(raw.get("total_tokens")) or (prompt + completion)
    plat: float | None = None
    for key in ("cost", "total_cost", "credits", "points", "fee", "quota", "amount", "charge"):
        val = raw.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            plat = float(val)
            break
    cost = float((rec or {}).get("cost_credits") or 0)
    out: dict[str, Any] = {
        "model": model,
        "calls": 1,
        "tokens": total,
        "promptTokens": prompt,
        "completionTokens": completion,
        "images": _int(getattr(usage_obj, "images", 0)),
        "cost": round(cost, 4),
        "platformCost": round(plat, 4) if plat is not None else None,
        "raw": raw,
    }
    disp, unit = _usage_display(out)
    out["display"] = disp
    out["unit"] = unit
    return out


def _merge_usage(prev: dict[str, Any] | None, add: dict[str, Any]) -> dict[str, Any]:
    if not prev:
        return add
    out: dict[str, Any] = dict(add)
    for k in ("calls", "tokens", "promptTokens", "completionTokens", "images"):
        out[k] = int(prev.get(k) or 0) + int(add.get(k) or 0)
    out["cost"] = round(float(prev.get("cost") or 0) + float(add.get("cost") or 0), 4)
    if prev.get("platformCost") is not None or add.get("platformCost") is not None:
        out["platformCost"] = round(float(prev.get("platformCost") or 0) + float(add.get("platformCost") or 0), 4)
    out["model"] = add.get("model") or prev.get("model") or ""
    out["raw"] = add.get("raw") or prev.get("raw") or {}
    disp, unit = _usage_display(out)
    out["display"] = disp
    out["unit"] = unit
    return out


async def _call_image(st, model: str, prompt: str, images: list[str], size: str, *,
                      user_sub: str, job_id: str, item_id: str) -> tuple[bytes, dict[str, Any]]:
    res = await UnifiedGateway(st.s).invoke(
        GatewayRequest(
            capability=Capability.IMAGE_SYNC,
            model=model,
            prompt=prompt,
            images=list(images or []),
            params={"size": size, "n": 1, "watermark": False},
        ),
        st.ctx(),
    )
    if not res.ok:
        raise RuntimeError(res.error or "图片生成失败")
    raws = await fetch_generated_images(res.data, limit=1)
    if not raws:
        raise RuntimeError("模型未返回图片")
    rec: dict[str, Any] | None = None
    try:
        rec = record_usage(user_sub=user_sub, task_id=job_id, item_id=item_id, model=model,
                           cap=Capability.IMAGE_SYNC, u=res.usage, mode=st.mode)
    except Exception:
        pass
    return raws[0], _usage_snapshot(res, rec, model)


# ── 设计稿 ─────────────────────────────────────────────────

async def _generate_design(job: dict[str, Any], design: dict[str, Any], st,
                           ref_urls: list[str], style_summary: str, sem: asyncio.Semaphore) -> None:
    job_id, did, idx = job["id"], design["id"], design["idx"]
    user_sub = job["user_sub"]
    if job_id in _CANCEL:
        store.update_design(did, status="failed", error="已取消")
        return
    spec = _loads(design.get("spec_json"), {})
    avoid_text = _design_avoid_text(job, job_id, did)
    prompt = prompts.build_design_prompt(job, spec, style_summary, avoid_text)
    attempts = int(design.get("attempts") or 0) + 1
    store.update_design(did, status="generating", attempts=attempts, error="", prompt=prompt)
    store.add_event(job_id, "design_start", {"idx": idx, "title": design.get("title", "")}, design_id=did, idx=idx)
    try:
        model = (_bindings().get("image") or "").strip()
        if not model:
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        async with sem:
            raw, usage_one = await _call_image(st, model, prompt, ref_urls, IMAGE_REQUEST_SIZE,
                                               user_sub=user_sub, job_id=job_id, item_id=did)
        try:
            raw = await asyncio.to_thread(media.normalize_output, raw, IMAGE_SIZE)
        except Exception as exc:
            logger.warning("label design normalize fallback job=%s idx=%s: %s", job_id, idx, exc)
        usage_all = _merge_usage(_loads(design.get("usage_json"), {}), usage_one)
        if job_id in _CANCEL:
            store.update_design(did, status="failed", error="已取消")
            store.add_event(job_id, "design_failed", {"error": "已取消"}, design_id=did, idx=idx)
            return
        asset_id = media.save_bytes_asset(
            st, raw, name=f"标贴设计稿 · {spec.get('title') or idx + 1}",
            source="label_design", job_id=job_id, design_id=did,
            extra={"designIndex": idx, "title": design.get("title", "")},
        )
        try:
            master_png, warn = await asyncio.to_thread(
                media.extract_master, raw, job.get('shape') or 'round', "blur")
        except Exception as exc:
            logger.warning("label master extract fallback: %s", exc)
            master_png, warn = raw, "母版提取失败，已使用原图作为母版"
        master_id = media.save_bytes_asset(
            st, master_png, name=f"标贴母版 · {spec.get('title') or idx + 1}",
            source="label_master", job_id=job_id, design_id=did,
            extra={"designIndex": idx, "title": design.get("title", "")},
        )
        qa = {"master_warning": warn} if warn else {}
        store.update_design(did, status="ok", asset_id=asset_id, master_asset_id=master_id,
                            qa_json=qa, usage_json=usage_all, error="")
        store.add_event(job_id, "design_done",
                        {"idx": idx, "assetId": asset_id, "masterAssetId": master_id, "warning": warn,
                         "usage": usage_one},
                        design_id=did, idx=idx)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "设计稿生成失败"
        logger.warning("label design failed job=%s idx=%s: %s", job_id, idx, msg)
        store.update_design(did, status="failed", error=msg[:500])
        store.add_event(job_id, "design_failed", {"error": msg[:500]}, design_id=did, idx=idx)


def _collect_avoid(job: dict[str, Any]) -> dict[str, list[str]]:
    recent = store.recent_design_specs(job["user_sub"], job["category"], job["id"], limit=60)
    out: dict[str, list[str]] = {
        "titles": [], "elements": [], "compositions": [],
        "papers": [], "typographies": [], "labels": [],
    }

    def add(key: str, value: Any, limit: int) -> None:
        text = str(value or "").strip()
        if text and text not in out[key] and len(out[key]) < limit:
            out[key].append(text)

    for spec in recent:
        add("titles", spec.get("title"), 20)
        for e in spec.get("subject_elements") or []:
            add("elements", e, 30)
        add("compositions", spec.get("composition"), 10)
        add("papers", spec.get("paper"), 10)
        add("typographies", spec.get("typography"), 10)
        add("labels", spec.get("label_text"), 12)
    return out


def _design_avoid_text(job: dict[str, Any], job_id: str, design_id: str) -> str:
    """生图提示词内的差异化记忆：往期历史 + 同批次其他款（逐字避开同质化）。"""
    merged = {k: list(v) for k, v in _loads(job.get("avoid_style_json"), {}).items()}
    for key in ("titles", "elements", "compositions", "papers", "typographies", "labels"):
        merged.setdefault(key, [])
    for d in store.list_designs(job_id):
        if d["id"] == design_id:
            continue
        spec = _loads(d.get("spec_json"), {})
        for key, val in (
            ("titles", d.get("title") or spec.get("title")),
            ("compositions", spec.get("composition")),
            ("papers", spec.get("paper")),
            ("typographies", spec.get("typography")),
            ("labels", spec.get("label_text")),
        ):
            t = str(val or "").strip()
            if t and t not in merged[key]:
                merged[key].append(t)
        for e in spec.get("subject_elements") or []:
            t = str(e or "").strip()
            if t and t not in merged["elements"]:
                merged["elements"].append(t)
    return planner._avoid_text(merged)


async def run_designs(job_id: str, st) -> None:
    job = store.get_job(job_id)
    if not job:
        return
    _CANCEL.discard(job_id)
    user_sub = job["user_sub"]
    store.add_event(job_id, "job_start", {"topic": job["topic"], "designCount": job["design_count"],
                                          "motifs": _loads(job.get("motifs_json"), [])})
    try:
        if not (_bindings().get("image") or "").strip():
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        ref_ids = _loads(job.get("reference_asset_ids_json"), [])
        store.add_event(job_id, "reference_analyzing", {"refs": len(ref_ids)})
        style_summary = await planner.analyze_reference(st, job_id, user_sub, ref_ids)
        store.job_updated(job_id, style_summary=style_summary)
        store.add_event(job_id, "style_ready", {"summary": (style_summary or "")[:160]})
        job = store.get_job(job_id) or job
        avoid = _collect_avoid(job)
        store.job_updated(job_id, avoid_style_json=avoid)
        job["avoid_style_json"] = avoid
        store.add_event(job_id, "variants_planning", {"count": int(job.get("design_count") or 1),
                                                      "memory": sum(len(v) for v in avoid.values())})
        variants = await planner.plan_variants(job, st, user_sub, avoid)
        if not store.list_designs(job_id):
            store.insert_designs(job_id, [v.model_dump() for v in variants])
        designs = store.list_designs(job_id)
        store.add_event(job_id, "designs_planned", {"count": len(designs),
                                                    "source": "chat_or_fallback"})
        ref_urls = _prepare_ref_urls(ref_ids)
        sem = asyncio.Semaphore(_concurrency())
        await asyncio.gather(*[
            _generate_design(job, d, st, ref_urls, style_summary, sem) for d in designs
        ])
        designs_now = store.list_designs(job_id)
        ok = [d for d in designs_now if d["status"] == "ok"]
        failed = [d for d in designs_now if d["status"] == "failed"]
        if job_id in _CANCEL:
            store.job_updated(job_id, stage="review" if ok else "failed", status="cancelled", error="")
            store.add_event(job_id, "job_cancelled", {"ok": len(ok), "failed": len(failed)})
        elif ok:
            err = f"{len(failed)} 款失败，可单款重试" if failed else ""
            store.job_updated(job_id, stage="review", status="done" if not failed else "failed", error=err)
            store.add_event(job_id, "job_done", {"ok": len(ok), "failed": len(failed)})
        else:
            store.job_updated(job_id, stage="failed", status="failed", error="全部设计稿生成失败，可单款重试")
            store.add_event(job_id, "job_done", {"ok": 0, "failed": len(failed)})
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "设计稿任务失败"
        logger.warning("label designs failed job=%s: %s", job_id, msg)
        store.job_updated(job_id, stage="failed", status="failed", error=msg[:500])
        store.add_event(job_id, "job_failed", {"error": msg[:500]})


def start_design_task(job_id: str, st) -> asyncio.Task:
    async def _wrapper() -> None:
        try:
            await run_designs(job_id, st)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("label design wrapper crashed job=%s: %s", job_id, exc)

    return _track(job_id, _wrapper())


# ── 白底图 / 场景套图 ───────────────────────────────────────

async def _compose_white(job: dict[str, Any], design: dict[str, Any], img_row: dict[str, Any], st) -> None:
    """每款第 1 张主图：模糊虚化背景（非纯白底），标贴居中。

    优先复用第一步生成的标准设计图（已是模糊背景，零额外算力、保真度最高）；
    仅当设计稿为旧版纯白底或缺失时才用本地 Pillow 合成虚化氛围背景。
    """
    master = _master_bytes(st, design)
    if not master:
        raise RuntimeError("缺少标贴母版")
    store.update_image(img_row["id"], status="generating", attempts=int(img_row.get("attempts") or 0) + 1, error="")
    store.add_event(job["id"], "image_start", {"kind": "white", "idx": 0, "title": "模糊背景主图"},
                    design_id=design["id"], idx=0)
    png: bytes | None = None
    src_id = str(design.get("asset_id") or "")
    if src_id:
        got = await asyncio.to_thread(media.load_asset_bytes, src_id)
        if got and not await asyncio.to_thread(media.is_white_background, got[0]):
            try:
                png = await asyncio.to_thread(media.normalize_output, got[0], IMAGE_SIZE)
            except Exception as exc:
                logger.warning("label main reuse design fallback job=%s: %s", job["id"], exc)
    if not png:
        png = await asyncio.to_thread(media.compose_blur_bg, master, IMAGE_SIZE)
    asset_id = media.save_bytes_asset(
        st, png, name=f"模糊背景主图 · {design.get('title', '')}", source="label_white",
        mime="image/png", job_id=job["id"], design_id=design["id"],
        extra={"imageId": img_row["id"]},
    )
    store.update_image(img_row["id"], status="ok", asset_id=asset_id, error="", qa_json={})
    store.add_event(job["id"], "image_done",
                    {"kind": "white", "assetId": asset_id, "designId": design["id"]},
                    design_id=design["id"], idx=0)


async def _generate_scene(job: dict[str, Any], design: dict[str, Any], img_row: dict[str, Any],
                          st, sem: asyncio.Semaphore, *, master_url: str = "") -> None:
    job_id, did, iid = job["id"], design["id"], img_row["id"]
    user_sub = job["user_sub"]
    idx = img_row["idx"]
    if job_id in _CANCEL:
        store.update_image(iid, status="failed", error="已取消")
        return
    spec = _loads(design.get("spec_json"), {})
    meta = _loads(img_row.get("meta_json"), {})
    role_val = meta.get("role")
    role: str | None = str(role_val) if role_val is not None else None
    base_prompt = img_row.get("prompt") or prompts.build_scene_prompt(
        job, spec, meta, job.get("style_summary") or "", scene_index=idx, role=role)
    prompt = base_prompt
    attempts = int(img_row.get("attempts") or 0)
    store.update_image(iid, status="generating", attempts=attempts + 1, error="", prompt=prompt)
    store.add_event(job_id, "image_start", {"kind": "scene", "idx": idx, "title": img_row.get("title", "")},
                    design_id=did, idx=idx)
    usage_total = _loads(img_row.get("usage_json"), {})
    latest_asset = ""
    try:
        model = (_bindings().get("image") or "").strip()
        if not model:
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        master = _master_bytes(st, design)
        if not master:
            raise RuntimeError("缺少标贴母版")
        if not master_url:
            master_url = await asyncio.to_thread(
                lambda: media.make_model_data_url(
                    master, "image/png",
                    max_side=cost_policy.MASTER_REF_MAX_SIDE,
                    max_kb=cost_policy.MASTER_REF_MAX_KB))
        # 省算力标准：每张场景仅 1 次生图调用；质检问题不自动重绘（由用户决定是否单张重绘）
        async with sem:
            raw, usage_one = await _call_image(st, model, prompt, [master_url], IMAGE_REQUEST_SIZE,
                                               user_sub=user_sub, job_id=job_id, item_id=iid)
        try:
            raw = await asyncio.to_thread(media.normalize_output, raw, IMAGE_SIZE)
        except Exception as exc:
            logger.warning("label scene normalize fallback job=%s idx=%s: %s", job_id, idx, exc)
        usage_total = _merge_usage(usage_total, usage_one)
        if job_id in _CANCEL:
            store.update_image(iid, status="failed", error="已取消")
            return
        asset_id = media.save_bytes_asset(
            st, raw, name=f"场景图 · {img_row.get('title', '')}", source="label_scene",
            job_id=job_id, design_id=did,
            extra={"imageId": iid, "sceneKey": img_row.get("scene_key", ""),
                   "sceneTitle": img_row.get("title", "")},
        )
        latest_asset = asset_id
        # 级联质检：本地 Pillow 零算力校验始终执行；VLM 仅图3 / 图4 文字标注场景触发
        local_qa = await asyncio.to_thread(media.local_image_check, raw)
        qa_result: dict[str, Any] = dict(local_qa)
        vision_bound = bool((_bindings().get("vision") or "").strip())
        use_vlm, reason = cost_policy.qa_decision(idx, vision_bound, role)
        qa_result["qaReason"] = reason
        if not local_qa.get("pass", True):
            qa_result["pass"] = False
            qa_result["skipped"] = False
            issues = [str(x) for x in (local_qa.get("issues") or []) if str(x).strip()]
            qa_result["issues"] = issues or ["本地图片校验未通过"]
        elif use_vlm:
            store.update_image(iid, status="qa", asset_id=asset_id, usage_json=usage_total)
            qa = await planner.qa_scene(design.get("master_asset_id") or design.get("asset_id") or "",
                                        asset_id, st, job_id, iid, user_sub)
            if qa is None:
                qa_result.update({"skipped": True, "pass": True})
            else:
                qa_result = {**local_qa, **qa, "qaReason": reason}
        else:
            qa_result.update({"skipped": True, "pass": True})
        store.update_image(iid, status="ok", asset_id=asset_id, qa_json=qa_result,
                           usage_json=usage_total, error="", prompt=base_prompt)
        store.add_event(job_id, "image_done",
                        {"kind": "scene", "idx": idx, "title": img_row.get("title", ""),
                         "assetId": asset_id, "qaPass": (qa_result or {}).get("pass", True),
                         "qaReason": reason, "usage": usage_one},
                        design_id=did, idx=idx)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "场景图生成失败"
        logger.warning("label scene failed job=%s design=%s idx=%s: %s", job_id, did, idx, msg)
        store.update_image(iid, status="failed", error=msg[:500], asset_id=latest_asset,
                           usage_json=usage_total)
        store.add_event(job_id, "image_failed", {"kind": "scene", "idx": idx, "error": msg[:500]},
                        design_id=did, idx=idx)


def _render_finalize(job_id: str, *, cancelled: bool = False) -> None:
    job = store.get_job(job_id)
    if not job:
        return
    designs = store.list_designs(job_id)
    imgs = store.list_images(job_id=job_id)
    ok_imgs = [i for i in imgs if i["status"] == "ok"]
    failed_imgs = [i for i in imgs if i["status"] == "failed"]
    ok_designs = [d for d in designs if d["status"] == "ok"]
    if cancelled:
        stage = "completed" if ok_imgs else ("review" if ok_designs else "failed")
        store.job_updated(job_id, stage=stage, status="cancelled", error="")
        store.add_event(job_id, "render_cancelled", {"ok": len(ok_imgs), "failed": len(failed_imgs)})
        return
    if ok_imgs:
        err = f"{len(failed_imgs)} 张套图生成失败，可单独重试" if failed_imgs else ""
        store.job_updated(job_id, stage="completed", status="done" if not failed_imgs else "failed", error=err)
        store.add_event(job_id, "render_done", {"ok": len(ok_imgs), "failed": len(failed_imgs)})
        return
    stage = "review" if ok_designs else "failed"
    store.job_updated(job_id, stage=stage, status="failed", error="套图生成失败，请重试")
    store.add_event(job_id, "render_done", {"ok": 0, "failed": len(failed_imgs)})


async def run_render(job_id: str, st, design_ids: list[str] | None = None,
                     reset_existing: bool = False) -> None:
    job = store.get_job(job_id)
    if not job:
        return
    _CANCEL.discard(job_id)
    user_sub = job["user_sub"]
    store.add_event(job_id, "render_start", {
        "designIds": design_ids or [],
        "sceneCount": job.get("scene_count"),
        "hasScenePrompt": bool(str(job.get("scene_prompt") or "").strip()),
        "hasApplyScene": bool(str(job.get("apply_scene") or "").strip()),
    })
    try:
        if not (_bindings().get("image") or "").strip():
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        all_designs = store.list_designs(job_id)
        if design_ids:
            want = set(design_ids)
            selected = [d for d in all_designs if d["id"] in want]
        else:
            selected = [d for d in all_designs if d["selected"]]
        if not selected:
            raise RuntimeError("请先选择至少一款设计稿")
        store.job_updated(job_id, stage="rendering", status="running", error="")
        # 后台静默理解用户填写的场景 / 应用载体（沿用当前对话模型绑定，不向用户展示中间输出）
        has_scene_req = bool(str(job.get("scene_prompt") or "").strip() or str(job.get("apply_scene") or "").strip())
        if has_scene_req and job_id not in _CANCEL:
            store.add_event(job_id, "scene_understanding", {
                "hasScenePrompt": bool(str(job.get("scene_prompt") or "").strip()),
                "hasApplyScene": bool(str(job.get("apply_scene") or "").strip()),
            })
        if job_id not in _CANCEL:
            existing_guide = _loads(job.get("scene_guide_json"), {})
            if isinstance(existing_guide, dict) and existing_guide:
                # 省算力：场景/载体未变化时复用后台理解结果，不再调用对话模型
                store.add_event(job_id, "scene_guide_reused", {"keys": sorted(existing_guide.keys())})
                guide = existing_guide
            else:
                guide = await planner.plan_scene_guidance(job, st, user_sub)
            if guide:
                store.job_updated(job_id, scene_guide_json=guide)
                job = store.get_job(job_id) or job
                if not (isinstance(existing_guide, dict) and existing_guide):
                    store.add_event(job_id, "scene_guide_ready", {"keys": sorted(guide.keys())})
        if job_id in _CANCEL:
            _render_finalize(job_id, cancelled=True)
            return
        sem = asyncio.Semaphore(_concurrency())
        scene_avoid = store.recent_scene_specs(user_sub, job.get("category") or "other", job_id, limit=80)
        scene_memory = list(scene_avoid)
        scene_tasks: list[tuple[dict[str, Any], dict[str, Any], str, str]] = []
        # 省算力：每款母版只编码一次低分辨率 data URL，复用给该款全部场景
        async def _prep_master_url(d: dict[str, Any]) -> tuple[str, str]:
            master = _master_bytes(st, d)
            if not master:
                return d["id"], ""
            url = await asyncio.to_thread(
                lambda: media.make_model_data_url(
                    master, "image/png",
                    max_side=cost_policy.MASTER_REF_MAX_SIDE,
                    max_kb=cost_policy.MASTER_REF_MAX_KB))
            return d["id"], url
        master_urls = dict(await asyncio.gather(*[_prep_master_url(d) for d in selected]))
        for design in selected:
            if job_id in _CANCEL:
                break
            did = design["id"]
            if reset_existing:
                store.delete_design_images(did)
            elif store.list_images(design_id=did):
                continue
            try:
                wrow = store.insert_image(job_id, did, 0, kind="white", title="模糊背景主图")
                try:
                    await _compose_white(job, design, wrow, st)
                except Exception as exc:
                    store.update_image(wrow["id"], status="failed", error=str(exc)[:500])
                    store.add_event(job_id, "image_failed",
                                    {"kind": "white", "error": str(exc)[:500]}, design_id=did, idx=0)
                if job_id in _CANCEL:
                    break
                total_scenes = max(2, min(30, int(job.get("scene_count") or 5)))
                rest_count = max(0, total_scenes - 2)
                store.add_event(job_id, "scenes_planning",
                                {"count": total_scenes, "mandatory": 2}, design_id=did)
                # 图3 / 图4 必备规格标注图使用品类预设载体（不占用用户指定场景），其余场景按所选数量规划
                fig_bases = planner._fallback_scene_pool(job, 2, None)
                if len(fig_bases) < 2:
                    for sc in planner._fallback_scene_pool(job, 4, planner._custom_scene(job)):
                        if len(fig_bases) >= 2:
                            break
                        if sc.key not in {x.key for x in fig_bases}:
                            fig_bases.append(sc)
                rest_scenes: list[Any] = []
                if rest_count > 0:
                    rest_scenes = await planner.plan_scenes(job, design, st, user_sub,
                                                            avoid_scenes=scene_memory, count=rest_count)
                spec = _loads(design.get("spec_json"), {})
                # 必备优先级：先规划/生成图3、图4 规格标注图，再生成其他场景图
                f3_qty, _ = prompts._fig_spec_parts(job.get("fig3_spec"), DEFAULT_FIG3_SPEC)
                f4_qty, _ = prompts._fig_spec_parts(job.get("fig4_spec"), DEFAULT_FIG4_SPEC)
                mandatory_specs: list[tuple[str, dict[str, Any], str]] = []
                used_keys: set[str] = set()
                for role, base_idx, qty in (("fig3", 0, f3_qty), ("fig4", 1, f4_qty)):
                    base_sc = fig_bases[base_idx]
                    if base_sc.key in used_keys:
                        alt = next((x for x in planner._fallback_scene_pool(
                            job, total_scenes + 4, planner._custom_scene(job)) if x.key not in used_keys), base_sc)
                        base_sc = alt
                    used_keys.add(base_sc.key)
                    meta = base_sc.model_dump()
                    title = f"图{3 if role == 'fig3' else 4} · 规格标注（{qty}）"
                    meta.update({"role": role, "key": f"{role}_qty_spec", "name": title})
                    mandatory_specs.append((role, meta, title))
                # 同批次已规划场景纳入记忆，后续款自动避开重复场景
                memory_add = [sc.model_dump() for sc in rest_scenes] + [m for _, m, _ in mandatory_specs]
                scene_memory = memory_add + scene_memory
                store.add_event(job_id, "scenes_planned",
                                {"count": total_scenes, "mandatory": 2, "memory": len(scene_memory)},
                                design_id=did)
                ordered: list[tuple[int, dict[str, Any], str, str]] = []
                si = 1
                for role, meta, title in mandatory_specs:
                    ordered.append((si, meta, title, role))
                    si += 1
                for sc in rest_scenes:
                    if len(ordered) >= total_scenes:
                        break
                    meta = sc.model_dump()
                    meta["role"] = ""
                    ordered.append((si, meta, sc.name, ""))
                    si += 1
                for idx_img, meta, title, role in ordered:
                    prompt = prompts.build_scene_prompt(job, spec, meta, job.get("style_summary") or "",
                                                        scene_index=idx_img, role=role or None)
                    img = store.insert_image(job_id, did, idx_img, kind="scene",
                                             scene_key=str(meta.get("key") or ""),
                                             title=title, prompt=prompt, meta=meta)
                    scene_tasks.append((design, img, master_urls.get(did, ""), role))
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("label render plan failed design=%s: %s", did, exc)
                store.add_event(job_id, "render_plan_failed",
                                {"designId": did, "error": str(exc)[:500]}, design_id=did)
        # 强制顺序：先并行完成图3 / 图4 必备规格标注图，再并行生成其余场景图
        fig_tasks = [t for t in scene_tasks if t[3] in ("fig3", "fig4")]
        other_tasks = [t for t in scene_tasks if t[3] not in ("fig3", "fig4")]
        if fig_tasks and job_id not in _CANCEL:
            await asyncio.gather(*[
                _generate_scene(job, d, im, st, sem, master_url=murl) for d, im, murl, _ in fig_tasks
            ])
        if other_tasks and job_id not in _CANCEL:
            await asyncio.gather(*[
                _generate_scene(job, d, im, st, sem, master_url=murl) for d, im, murl, _ in other_tasks
            ])
        _render_finalize(job_id, cancelled=(job_id in _CANCEL))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "套图任务失败"
        logger.warning("label render failed job=%s: %s", job_id, msg)
        designs = store.list_designs(job_id)
        stage = "review" if any(d["status"] == "ok" for d in designs) else "failed"
        store.job_updated(job_id, stage=stage, status="failed", error=msg[:500])
        store.add_event(job_id, "render_failed", {"error": msg[:500]})


def start_render_task(job_id: str, st, design_ids: list[str] | None = None,
                      reset_existing: bool = False) -> asyncio.Task:
    async def _wrapper() -> None:
        try:
            await run_render(job_id, st, design_ids, reset_existing)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("label render wrapper crashed job=%s: %s", job_id, exc)

    return _track(job_id, _wrapper())


# ── 单款设计稿重绘 ─────────────────────────────────────────

async def run_design_regen(job_id: str, design_id: str, st) -> None:
    job = store.get_job(job_id)
    design = store.get_design(design_id, job_id)
    if not job or not design:
        return
    _CANCEL.discard(job_id)
    user_sub = job["user_sub"]
    idx = design["idx"]
    store.add_event(job_id, "design_regen_start", {"idx": idx}, design_id=design_id, idx=idx)
    try:
        if not (_bindings().get("image") or "").strip():
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        others = [d for d in store.list_designs(job_id) if d["id"] != design_id]
        hist = _collect_avoid(job)
        avoid_titles = [d["title"] for d in others if d.get("title")] + hist.get("titles", [])
        avoid_elements = [
            e for d in others for e in (_loads(d.get("spec_json"), {}).get("subject_elements") or [])
        ] + hist.get("elements", [])
        avoid_comps = [(_loads(d.get("spec_json"), {}).get("composition") or "") for d in others] + hist.get("compositions", [])
        avoid_papers = [(_loads(d.get("spec_json"), {}).get("paper") or "") for d in others] + hist.get("papers", [])
        avoid_typos = [(_loads(d.get("spec_json"), {}).get("typography") or "") for d in others] + hist.get("typographies", [])
        avoid_labels = [(_loads(d.get("spec_json"), {}).get("label_text") or "") for d in others] + hist.get("labels", [])
        variant = prompts.fallback_variant(job, idx + 1, avoid_titles=avoid_titles,
                                           avoid_elements=avoid_elements,
                                           avoid_compositions=avoid_comps,
                                           avoid_papers=avoid_papers,
                                           avoid_typographies=avoid_typos,
                                           avoid_labels=avoid_labels)
        spec = variant.model_dump()
        spec["index"] = idx + 1
        spec["regenerated"] = int(design.get("attempts") or 0) + 1
        store.update_design(design_id, title=variant.title, spec_json=spec, error="")
        refreshed = store.get_design(design_id, job_id) or design
        ref_ids = _loads(job.get("reference_asset_ids_json"), [])
        ref_urls = _prepare_ref_urls(ref_ids)
        await _generate_design(job, refreshed, st, ref_urls, job.get("style_summary") or "",
                               asyncio.Semaphore(1))
        dnow = store.get_design(design_id, job_id)
        ok = bool(dnow and dnow["status"] == "ok")
        if ok:
            store.delete_design_images(design_id)
            store.job_updated(job_id, stage="review", status="done", error="")
        else:
            store.job_updated(job_id, stage="review" if any(
                d["status"] == "ok" for d in store.list_designs(job_id)) else "failed",
                status="failed", error="设计稿重绘失败，请重试")
        store.add_event(job_id, "design_regen_done", {"ok": ok, "idx": idx, "title": variant.title},
                        design_id=design_id, idx=idx)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "设计稿重绘失败"
        store.update_design(design_id, status="failed", error=msg[:500])
        store.job_updated(job_id, status="failed", error=msg[:500])
        store.add_event(job_id, "design_regen_failed", {"error": msg[:500]}, design_id=design_id, idx=idx)


def start_design_regen_task(job_id: str, design_id: str, st) -> asyncio.Task:
    async def _wrapper() -> None:
        try:
            await run_design_regen(job_id, design_id, st)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("label design regen wrapper crashed: %s", exc)

    return _track(f"{job_id}:design:{design_id}", _wrapper())


# ── 单张套图重试/重绘 ───────────────────────────────────────

async def run_image_regen(job_id: str, image_id: str, st) -> None:
    job = store.get_job(job_id)
    img = store.get_image(image_id, job_id)
    if not job or not img:
        return
    design = store.get_design(img["design_id"], job_id)
    if not design:
        return
    _CANCEL.discard(job_id)
    store.add_event(job_id, "image_regen_start", {"imageId": image_id},
                    design_id=design["id"], idx=img["idx"])
    try:
        if not (_bindings().get("image") or "").strip():
            raise RuntimeError("未绑定生图模型，请先在设置里绑定")
        if img["kind"] == "white":
            await _compose_white(job, design, img, st)
        else:
            await _generate_scene(job, design, img, st, asyncio.Semaphore(1))
        imgs = store.list_images(job_id=job_id)
        failed = [i for i in imgs if i["status"] == "failed"]
        ok = [i for i in imgs if i["status"] == "ok"]
        stage = "completed" if ok else job["stage"]
        store.job_updated(job_id, stage=stage,
                          status="done" if not failed else "failed",
                          error=f"{len(failed)} 张套图生成失败，可单独重试" if failed else "")
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        msg = str(exc) or "套图重绘失败"
        if img["kind"] == "white":
            store.update_image(image_id, status="failed", error=msg[:500])
        store.job_updated(job_id, status="failed", error=msg[:500])
        store.add_event(job_id, "image_regen_failed", {"imageId": image_id, "error": msg[:500]},
                        design_id=design["id"], idx=img["idx"])


def start_image_regen_task(job_id: str, image_id: str, st) -> asyncio.Task:
    async def _wrapper() -> None:
        try:
            await run_image_regen(job_id, image_id, st)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("label image regen wrapper crashed: %s", exc)

    return _track(f"{job_id}:image:{image_id}", _wrapper())


# ── 取消 / 恢复 ────────────────────────────────────────────

def _finalize_cancelled(job_id: str) -> None:
    for d in store.list_designs(job_id):
        if d["status"] in ("pending", "generating", "qa"):
            store.update_design(d["id"], status="failed", error="已取消")
    for im in store.list_images(job_id=job_id):
        if im["status"] in ("pending", "generating", "qa"):
            store.update_image(im["id"], status="failed", error="已取消")
    designs = store.list_designs(job_id)
    imgs = store.list_images(job_id=job_id)
    ok_imgs = [i for i in imgs if i["status"] == "ok"]
    ok_designs = [d for d in designs if d["status"] == "ok"]
    if ok_imgs:
        stage = "completed"
    elif ok_designs:
        stage = "review"
    else:
        stage = "failed"
    store.job_updated(job_id, stage=stage, status="cancelled", error="")
    store.add_event(job_id, "job_cancelled", {"okDesigns": len(ok_designs), "okImages": len(ok_imgs)})


async def cancel_job(job_id: str, st) -> bool:
    row = store.get_job(job_id)
    if not row:
        return False
    running = is_job_running(job_id) or row["status"] == "running" or row["stage"] in ("designing", "rendering")
    if not running:
        return False
    _CANCEL.add(job_id)
    for key, task in list(_TASKS.items()):
        if key == job_id or key.startswith(job_id + ":"):
            task.cancel()
    await asyncio.sleep(0)
    _finalize_cancelled(job_id)
    _CANCEL.discard(job_id)
    return True


def _repair_stale(job_id: str) -> bool:
    job = store.get_job(job_id)
    if not job or is_job_running(job_id):
        return False
    dangling = any(d["status"] in ("pending", "generating", "qa") for d in store.list_designs(job_id)) or any(
        im["status"] in ("pending", "generating", "qa") for im in store.list_images(job_id=job_id))
    active_job = job["status"] == "running" or job["stage"] in ("designing", "rendering")
    if not dangling and not active_job:
        return False
    for d in store.list_designs(job_id):
        if d["status"] in ("pending", "generating", "qa"):
            store.update_design(d["id"], status="failed", error="上次任务中断，请重试")
    for im in store.list_images(job_id=job_id):
        if im["status"] in ("pending", "generating", "qa"):
            store.update_image(im["id"], status="failed", error="上次任务中断，请重试")
    designs = store.list_designs(job_id)
    imgs = store.list_images(job_id=job_id)
    ok_imgs = [i for i in imgs if i["status"] == "ok"]
    ok_designs = [d for d in designs if d["status"] == "ok"]
    if ok_imgs:
        stage = "completed"
    elif ok_designs:
        stage = "review"
    else:
        stage = "failed"
    store.job_updated(job_id, stage=stage, status="failed", error="上次任务中断，请重试")
    store.add_event(job_id, "job_recovered", {"stage": stage})
    return True


def repair_if_stale(job_id: str) -> bool:
    if is_job_running(job_id):
        return False
    return _repair_stale(job_id)


def recover_stale_jobs() -> int:
    rows = fetchall("SELECT id FROM label_jobs WHERE stage IN ('designing','rendering') OR status='running'")
    n = 0
    for r in rows:
        try:
            if _repair_stale(r["id"]):
                n += 1
        except Exception as exc:
            logger.debug("label recover failed job=%s: %s", r["id"], exc)
    return n
