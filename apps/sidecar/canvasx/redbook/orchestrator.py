"""红绿书生成编排（docs/15 · P2）。

覆盖：Style Bible、文案、封面优先并发生图、单页重绘、取消、断点恢复、可选视觉 QA、缓存与用量。
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from typing import Any

from ..db import fetchall
from ..gateway import Capability, GatewayRequest, UnifiedGateway, record_usage
from . import cache, media, parser, prompts, store
from .models import StyleBible

logger = logging.getLogger(__name__)

_TASKS: dict[str, asyncio.Task] = {}
_CANCEL: set[str] = set()
_PROMPT_VERSION = "v1"


def _gen_key(sid: str) -> str:
    return f"{sid}:gen"


def _content_key(sid: str) -> str:
    return f"{sid}:content"


def _loads(raw: Any, default: Any) -> Any:
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def _bindings() -> dict[str, str]:
    from ..api.routes import _bindings as b
    return b()


def _concurrency() -> int:
    try:
        n = int(os.getenv("CANVASX_REDBOOK_CONCURRENCY", "2"))
    except Exception:
        n = 2
    return max(1, min(4, n))


def is_generating(sid: str) -> bool:
    t = _TASKS.get(_gen_key(sid))
    return bool(t and not t.done())


def is_content_running(sid: str) -> bool:
    t = _TASKS.get(_content_key(sid))
    return bool(t and not t.done())


def _outline_text(outline: dict[str, Any]) -> str:
    parts: list[str] = []
    if outline.get("title"):
        parts.append(f"主题：{outline['title']}")
    if outline.get("subtitle"):
        parts.append(f"副标题：{outline['subtitle']}")
    for p in outline.get("pages") or []:
        block = [f"[{p.get('type', 'content')}] {p.get('title', '')}"]
        if p.get("subtitle"):
            block.append(f"副标题：{p['subtitle']}")
        if p.get("content"):
            block.append(str(p["content"]))
        if p.get("visual"):
            block.append(f"配图建议：{p['visual']}")
        parts.append("\n".join(block))
    return "\n\n".join(parts)


def _page_text(page: dict[str, Any]) -> str:
    lines: list[str] = []
    if page.get("title"):
        lines.append(f"标题：{page['title']}")
    if page.get("subtitle"):
        lines.append(f"副标题：{page['subtitle']}")
    if page.get("content"):
        lines.append(f"正文：{page['content']}")
    if page.get("visual"):
        lines.append(f"配图建议：{page['visual']}")
    return "\n".join(lines) or str(page.get("content") or "")


def _style_text(style: dict[str, Any]) -> str:
    return json.dumps(style or {}, ensure_ascii=False)


def _preset_style_bible(style_preset: str) -> dict[str, Any]:
    p = prompts.get_style_preset(style_preset)
    return StyleBible(
        palette=list(p.get("palette") or []),
        typography=str(p.get("typography") or ""),
        layout=str(p.get("layout") or ""),
        motifs=list(p.get("motifs") or []),
        mood=str(p.get("mood") or ""),
        lighting=str(p.get("lighting") or ""),
        notes=str(p.get("description") or ""),
    ).model_dump()


async def ensure_style_bible(sid: str, st, row: dict[str, Any]) -> dict[str, Any]:
    """有视觉模型且存在参考图时生成风格圣经；否则用风格预设确定性生成。"""
    existing = _loads(row.get("style_bible_json"), {})
    if isinstance(existing, dict) and existing.get("palette"):
        return existing
    user_sub = row["user_sub"]
    refs = _loads(row.get("reference_asset_ids_json"), [])
    vision = (_bindings().get("vision") or "").strip()
    if vision and refs:
        try:
            preset = prompts.get_style_preset(row["style_preset"])
            prompt = prompts.render_prompt(
                prompts.load_prompt("style_bible_prompt.md"),
                style_preset=f"{preset.get('name', row['style_preset'])}（{preset.get('description', '')}）",
                reference_count=len(refs),
            )
            content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
            for aid in refs[:4]:
                got = media.load_reference(aid, 200)
                if got:
                    b64, mime = got
                    content.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
            if len(content) > 1:
                res = await UnifiedGateway(st.s).invoke(
                    GatewayRequest(capability=Capability.CHAT, model=vision,
                                   messages=[{"role": "user", "content": content}]),
                    st.ctx(),
                )
                if res.ok:
                    data = parser.extract_json(str(res.data or ""))
                    if isinstance(data, dict):
                        bible = StyleBible(
                            palette=list(data.get("palette") or []),
                            typography=str(data.get("typography") or ""),
                            layout=str(data.get("layout") or ""),
                            motifs=list(data.get("motifs") or []),
                            mood=str(data.get("mood") or ""),
                            lighting=str(data.get("lighting") or ""),
                            notes=str(data.get("notes") or ""),
                        ).model_dump()
                        store.patch_session(sid, user_sub, style_bible=bible)
                        store.add_event(sid, "style_bible_done", {"source": "vision", "model": vision})
                        try:
                            record_usage(user_sub=user_sub, task_id=sid, item_id=None, model=vision,
                                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
                        except Exception:
                            pass
                        return bible
        except Exception as exc:
            logger.debug("redbook style bible via vision failed: %s", exc)
    bible = _preset_style_bible(row["style_preset"])
    store.patch_session(sid, user_sub, style_bible=bible)
    store.add_event(sid, "style_bible_done", {"source": "preset"})
    return bible


async def generate_content_for_session(sid: str, st) -> None:
    """生成标题/正文/标签并落 content_json；失败只写事件，不影响会话阶段。"""
    row = store.get_session_row(sid)
    if not row:
        return
    user_sub = row["user_sub"]
    try:
        if not st.ctx().api_key:
            raise RuntimeError("未配置算力凭据，请先在设置里填写 API Key")
        model = (_bindings().get("chat") or "").strip()
        if not model:
            raise RuntimeError("未绑定聊天模型，请先在设置里绑定")
        outline = _loads(row.get("outline_json"), {})
        if not outline or not outline.get("pages"):
            raise RuntimeError("请先生成大纲")
        outline_text = _outline_text(outline)
        cache_key = cache.sha(model, row["topic"], cache.sha(outline_text), _PROMPT_VERSION)
        hit = cache.cache_get(user_sub, "redbook_content", cache_key)
        if hit and isinstance(hit.get("content"), dict):
            content = parser.parse_content(json.dumps(hit["content"], ensure_ascii=False))
            store.patch_session(sid, user_sub, content=content.model_dump())
            store.add_event(sid, "content_done", {"cached": True})
            return
        prompt = prompts.render_prompt(
            prompts.load_prompt("content_prompt.md"), topic=row["topic"], outline=outline_text,
        )
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(
                capability=Capability.CHAT, model=model,
                messages=[
                    {"role": "system", "content": "你只输出严格 JSON，不要输出解释或寒暄。"},
                    {"role": "user", "content": prompt},
                ],
            ),
            st.ctx(),
        )
        if not res.ok:
            raise RuntimeError(res.error or "文案生成失败")
        content = parser.parse_content(str(res.data or ""))
        store.patch_session(sid, user_sub, content=content.model_dump())
        try:
            cache.cache_put(user_sub, "redbook_content", cache_key, {"content": content.model_dump()})
        except Exception:
            pass
        try:
            record_usage(user_sub=user_sub, task_id=sid, item_id=None, model=model,
                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception:
            pass
        store.add_event(sid, "content_done", {"model": model, "cached": False})
    except Exception as exc:
        msg = str(exc) or "文案生成失败"
        logger.warning("redbook content failed sid=%s: %s", sid, msg)
        store.add_event(sid, "content_failed", {"error": msg[:500]})


async def _content_wrapper(sid: str, st) -> None:
    try:
        await generate_content_for_session(sid, st)
    except Exception as exc:
        logger.warning("redbook content crashed sid=%s: %s", sid, exc)
        store.add_event(sid, "content_failed", {"error": str(exc)[:500]})


def start_content_task(sid: str, st) -> asyncio.Task:
    task = asyncio.create_task(_content_wrapper(sid, st))
    key = _content_key(sid)
    _TASKS[key] = task

    def _cleanup(t: asyncio.Task) -> None:
        if _TASKS.get(key) is t:
            _TASKS.pop(key, None)

    task.add_done_callback(_cleanup)
    return task


async def _qa_page(sid: str, st, page: dict[str, Any], asset_id: str,
                   style_bible: dict[str, Any]) -> dict[str, Any] | None:
    """可选视觉质检：未绑定 vision 模型直接跳过。"""
    vision = (_bindings().get("vision") or "").strip()
    if not vision:
        return None
    got = media.load_asset_bytes(asset_id)
    if not got:
        return None
    raw, mime = got
    compressed = media.compress_for_reference(raw, 200)
    if compressed is not raw:
        mime = "image/jpeg"
    import base64 as _b64
    data_url = f"data:{mime};base64," + _b64.b64encode(compressed).decode()
    prompt = prompts.render_prompt(
        prompts.load_prompt("qa_prompt.md"),
        page_type=page.get("type", "content"),
        page_content=_page_text(page),
        style_bible=_style_text(style_bible),
    )
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": data_url}},
        ],
    }]
    try:
        res = await UnifiedGateway(st.s).invoke(
            GatewayRequest(capability=Capability.CHAT, model=vision, messages=messages), st.ctx(),
        )
        if not res.ok:
            return None
        qa = parser.parse_qa(str(res.data or ""))
        try:
            record_usage(user_sub=row_user_sub(sid), task_id=sid, item_id=None, model=vision,
                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception:
            pass
        return qa
    except Exception as exc:
        logger.debug("redbook qa skipped: %s", exc)
        return None


def row_user_sub(sid: str) -> str:
    row = store.get_session_row(sid)
    return row["user_sub"] if row else ""


async def _generate_one(sid: str, st, row: dict[str, Any], page: dict[str, Any], *,
                        cover_b64: str | None, user_refs: list[str], style_bible: dict[str, Any],
                        outline_text: str, size: str, image_model: str,
                        extra_note: str = "", is_cover: bool = False) -> str:
    """生成单页并落库，返回 assetId。失败抛 RuntimeError。"""
    user_sub = row["user_sub"]
    current = next((p for p in store.list_pages(sid) if p["idx"] == page["idx"]), page)
    tpl = prompts.load_prompt("image_prompt.md") or prompts.load_prompt("image_prompt_short.md")
    prompt = prompts.render_prompt(
        tpl,
        page_type=page.get("type", "content"),
        page_content=_page_text(page),
        user_topic=row["topic"],
        style_bible=_style_text(style_bible),
        full_outline=outline_text,
    )
    if extra_note:
        prompt += extra_note
    if is_cover:
        images = list(user_refs)[:4]
    else:
        images = ([cover_b64] if cover_b64 else []) + list(user_refs)[:3]
        images = images[:4]

    cache_key = ""
    if not images:
        cache_key = cache.sha(image_model, size, prompt, _PROMPT_VERSION)
        hit = cache.cache_get(user_sub, "image_sync", cache_key)
        if hit and hit.get("asset_id"):
            asset_id = str(hit["asset_id"])
            store.update_page(sid, page["idx"], status="ok", asset_id=asset_id, error="", model=image_model)
            store.add_event(sid, "page_done", {"assetId": asset_id, "cached": True}, idx=page["idx"])
            return asset_id

    attempts = int(current.get("attempts") or 0) + 1
    store.update_page(sid, page["idx"], status="generating", attempts=attempts, error="", model=image_model)
    store.add_event(sid, "page_start", {"model": image_model, "attempts": attempts}, idx=page["idx"])

    gw = UnifiedGateway(st.s)
    res = await gw.invoke(
        GatewayRequest(
            capability=Capability.IMAGE_SYNC,
            model=image_model,
            prompt=prompt,
            params={"size": size, "n": 1},
            images=images,
        ),
        st.ctx(),
    )
    if not res.ok:
        raise RuntimeError(res.error or "图片生成失败")
    raws = await media.fetch_generated_images(res.data, limit=1)
    if not raws:
        raise RuntimeError("模型未返回图片")
    asset_id = media.save_image_asset(
        st, raws[0], session_id=sid, page_idx=page["idx"],
        name=f"红绿书 · 第 {page['idx'] + 1} 页",
    )
    store.update_page(sid, page["idx"], status="ok", asset_id=asset_id, error="", model=image_model)
    store.add_event(sid, "page_done", {"assetId": asset_id, "cached": False}, idx=page["idx"])
    try:
        record_usage(user_sub=user_sub, task_id=sid, item_id=None, model=image_model,
                     cap=Capability.IMAGE_SYNC, u=res.usage, mode=st.mode)
    except Exception:
        pass
    if cache_key:
        try:
            cache.cache_put(user_sub, "image_sync", cache_key, {"asset_id": asset_id})
        except Exception:
            pass
    return asset_id


async def _process_page(sid: str, st, row: dict[str, Any], page: dict[str, Any], *,
                        cover_b64: str | None, user_refs: list[str], style_bible: dict[str, Any],
                        outline_text: str, size: str, image_model: str, sem: asyncio.Semaphore,
                        is_cover: bool = False) -> None:
    async with sem:
        if sid in _CANCEL:
            return
        extra_note = ""
        try:
            while True:
                if sid in _CANCEL:
                    return
                asset_id = await _generate_one(
                    sid, st, row, page, cover_b64=cover_b64, user_refs=user_refs,
                    style_bible=style_bible, outline_text=outline_text, size=size,
                    image_model=image_model, extra_note=extra_note, is_cover=is_cover,
                )
                qa = await _qa_page(sid, st, page, asset_id, style_bible)
                if qa is not None:
                    store.update_page(sid, page["idx"], qa_json=qa)
                current = next((p for p in store.list_pages(sid) if p["idx"] == page["idx"]), page)
                if qa is not None and not qa.get("pass", True) and int(current.get("attempts") or 0) < 2 and sid not in _CANCEL:
                    issues = "；".join(qa.get("issues") or []) or "文字清晰度/风格一致性/水印"
                    extra_note = f"\n\n【质检修正】上一张未通过质检：{issues}。请重点修正以上问题，确保文字完整清晰、无平台水印、风格统一。"
                    store.add_event(sid, "qa_retry", {"issues": qa.get("issues") or []}, idx=page["idx"])
                    continue
                break
        except Exception as exc:
            msg = str(exc) or "图片生成失败"
            logger.warning("redbook page failed sid=%s idx=%s: %s", sid, page["idx"], msg)
            store.update_page(sid, page["idx"], status="failed", error=msg[:500])
            store.add_event(sid, "page_failed", {"error": msg[:500]}, idx=page["idx"])


async def run_generation(sid: str, st, page_indexes: list[int] | None = None, force: bool = False) -> None:
    row = store.get_session_row(sid)
    if not row:
        return
    user_sub = row["user_sub"]
    _CANCEL.discard(sid)
    pages = store.list_pages(sid)
    if not pages:
        store.add_event(sid, "generation_failed", {"error": "请先生成大纲"})
        return
    if not st.ctx().api_key:
        msg = "未配置算力凭据，请先在设置里填写 API Key"
        store.patch_session(sid, user_sub, status="failed", error=msg)
        store.add_event(sid, "generation_failed", {"error": msg})
        return
    image_model = (_bindings().get("image") or "").strip()
    if not image_model:
        msg = "未绑定生图模型，请先在设置里绑定"
        store.patch_session(sid, user_sub, status="failed", error=msg)
        store.add_event(sid, "generation_failed", {"error": msg})
        return

    store.patch_session(sid, user_sub, stage="generating", status="running", error="")
    store.add_event(sid, "generation_start", {"pages": page_indexes, "force": force})
    style_bible = await ensure_style_bible(sid, st, row)
    outline = _loads(row.get("outline_json"), {})
    outline_text = _outline_text(outline)
    preset = prompts.get_style_preset(row["style_preset"])
    size = str(preset.get("size") or "1080x1440")
    ref_ids = _loads(row.get("reference_asset_ids_json"), [])
    user_refs: list[str] = []
    for aid in ref_ids[:4]:
        got = media.load_reference(aid, 200)
        if got:
            user_refs.append(got[0])

    pages = store.list_pages(sid)
    by_idx = {p["idx"]: p for p in pages}
    if page_indexes is None:
        selected = [p["idx"] for p in pages]
    else:
        selected = [i for i in page_indexes if i in by_idx]
    if not selected:
        store.patch_session(sid, user_sub, stage="outline", status="failed", error="没有可生成的页面")
        store.add_event(sid, "generation_failed", {"error": "没有可生成的页面"})
        return

    cover = next((p for p in pages if p["type"] == "cover"), pages[0])
    cover_idx = cover["idx"]
    sem = asyncio.Semaphore(_concurrency())
    cover_b64: str | None = None
    cover_needs = cover_idx in selected and (force or cover["status"] != "ok" or not cover["asset_id"])
    if cover_needs:
        await _process_page(
            sid, st, row, cover, cover_b64=None, user_refs=user_refs,
            style_bible=style_bible, outline_text=outline_text, size=size,
            image_model=image_model, sem=sem, is_cover=True,
        )
        cover_now = next((p for p in store.list_pages(sid) if p["idx"] == cover_idx), None)
        if cover_now and cover_now["status"] == "ok" and cover_now["asset_id"]:
            got = media.load_reference(cover_now["asset_id"], 200)
            if got:
                cover_b64 = got[0]
    else:
        if cover["status"] == "ok" and cover["asset_id"]:
            got = media.load_reference(cover["asset_id"], 200)
            if got:
                cover_b64 = got[0]

    content_indices = [i for i in selected if i != cover_idx]
    tasks: list[asyncio.Task] = []
    for idx in content_indices:
        page = by_idx[idx]
        if not force and page["status"] == "ok":
            continue
        tasks.append(asyncio.create_task(_process_page(
            sid, st, row, page, cover_b64=cover_b64, user_refs=user_refs,
            style_bible=style_bible, outline_text=outline_text, size=size,
            image_model=image_model, sem=sem, is_cover=False,
        )))
    if tasks:
        await asyncio.gather(*tasks)

    pages_now = store.list_pages(sid)
    cancelled = sid in _CANCEL
    ok = [p for p in pages_now if p["status"] == "ok"]
    failed = [p["idx"] for p in pages_now if p["status"] == "failed"]
    stage = "result" if ok else "outline"
    if cancelled:
        status, error = "cancelled", ""
    elif failed:
        status, error = "failed", f"{len(failed)} 页生成失败，可单独重试"
    else:
        status, error = "done", ""
    store.patch_session(sid, user_sub, stage=stage, status=status, error=error)
    store.add_event(sid, "generation_done", {
        "stage": stage, "status": status, "completed": len(ok),
        "total": len(pages_now), "failed": failed, "cancelled": cancelled,
    })


async def _gen_wrapper(sid: str, st, page_indexes: list[int] | None, force: bool) -> None:
    try:
        await run_generation(sid, st, page_indexes, force)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.exception("redbook generation crashed sid=%s", sid)
        row = store.get_session_row(sid)
        if row:
            pages = store.list_pages(sid)
            stage = "result" if any(p["status"] == "ok" for p in pages) else "outline"
            store.patch_session(sid, row["user_sub"], stage=stage, status="failed", error=str(exc)[:500])
        store.add_event(sid, "generation_failed", {"error": str(exc)[:500]})
    finally:
        _CANCEL.discard(sid)


def start_generation_task(sid: str, st, page_indexes: list[int] | None = None,
                          force: bool = False) -> asyncio.Task:
    _CANCEL.discard(sid)
    task = asyncio.create_task(_gen_wrapper(sid, st, page_indexes, force))
    key = _gen_key(sid)
    _TASKS[key] = task

    def _cleanup(t: asyncio.Task) -> None:
        if _TASKS.get(key) is t:
            _TASKS.pop(key, None)

    task.add_done_callback(_cleanup)
    return task


async def cancel_session(sid: str, st) -> bool:
    """取消生成：标记取消、取消后台任务、保留已完成页。"""
    _CANCEL.add(sid)
    had = False
    task = _TASKS.get(_gen_key(sid))
    if task and not task.done():
        had = True
        task.cancel()
        try:
            await task
        except BaseException:
            pass
    ctask = _TASKS.get(_content_key(sid))
    if ctask and not ctask.done():
        ctask.cancel()
        try:
            await ctask
        except BaseException:
            pass
    row = store.get_session_row(sid)
    if not row:
        _CANCEL.discard(sid)
        return had
    any_generating = False
    for p in store.list_pages(sid):
        if p["status"] in ("generating", "qa"):
            any_generating = True
            store.update_page(sid, p["idx"], status="failed", error="已取消")
    if not (had or any_generating):
        _CANCEL.discard(sid)
        return False
    pages = store.list_pages(sid)
    any_ok = any(p["status"] == "ok" for p in pages)
    store.patch_session(sid, row["user_sub"], stage="result" if any_ok else "outline",
                        status="cancelled", error="")
    store.add_event(sid, "cancelled", {})
    _CANCEL.discard(sid)
    return True


def _fix_stale_row(row: dict[str, Any]) -> bool:
    sid = row["id"]
    if is_generating(sid) or is_content_running(sid):
        return False
    changed = False
    for p in store.list_pages(sid):
        if p["status"] in ("generating", "qa"):
            store.update_page(sid, p["idx"], status="failed", error="上次生成中断，请重试")
            changed = True
    if row["stage"] == "generating":
        pages = store.list_pages(sid)
        any_ok = any(p["status"] == "ok" for p in pages)
        store.patch_session(sid, row["user_sub"], stage="result" if any_ok else "outline",
                            status="failed", error="上次生成中断，请重试")
        store.add_event(sid, "recovered", {"stage": "generation"})
        changed = True
    elif row["stage"] == "planning":
        from . import service
        if not service.is_outline_running(sid):
            store.patch_session(sid, row["user_sub"], stage="failed", status="failed",
                                error="上次大纲生成中断，请重新生成")
            store.add_event(sid, "recovered", {"stage": "outline"})
            changed = True
    return changed


def repair_if_stale(sid: str) -> bool:
    row = store.get_session_row(sid)
    if not row:
        return False
    return _fix_stale_row(row)


def recover_stale_sessions() -> int:
    rows = fetchall(
        "SELECT * FROM redbook_sessions WHERE stage IN ('planning','generating') OR status='running'"
    )
    n = 0
    for r in rows:
        try:
            if _fix_stale_row(r):
                n += 1
        except Exception:
            pass
    return n
