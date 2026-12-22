"""红绿书后台任务（docs/15 · P1 大纲生成）。

- 创建会话后异步生成大纲，不阻塞 HTTP；
- 成功写 outline_json + redbook_pages；失败写 stage=failed/error；
- 所有模型调用走 UnifiedGateway(CHAT)，用量落 usage_records。
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import time

from .. import chat_media
from ..db import fetchone
from ..gateway import Capability, GatewayRequest, UnifiedGateway, record_usage
from . import cache, parser, prompts, store

logger = logging.getLogger(__name__)

_TASKS: dict[str, asyncio.Task] = {}


def _fail(sid: str, user_sub: str, message: str) -> None:
    store.patch_session(sid, user_sub, stage="failed", status="failed", error=message[:500])
    store.add_event(sid, "outline_failed", {"error": message[:500]})


async def _reference_note(ref_ids: list[str], st, user_sub: str, sid: str) -> str:
    """参考图摘要：有 vision 模型时逐张描述（最多 4 张）；否则只给数量提示。"""
    ids = [i for i in ref_ids if i][:4]
    if not ids:
        return "无"
    rows = []
    for aid in ids:
        r = fetchone("SELECT id,path,meta FROM assets WHERE id=?", (aid,))
        if r:
            rows.append(r)
    if not rows:
        return "无"

    from ..api.routes import _bindings
    vision = (_bindings().get("vision") or "").strip()
    if not vision:
        return f"用户提供了 {len(rows)} 张参考图（未解析画面内容，请按通用小红书爆款风格处理）"

    descriptions: list[str] = []
    gw = UnifiedGateway(st.s)
    for r in rows:
        try:
            meta = json.loads(r.get("meta") or "{}")
            path = r.get("path") or ""
            raw = open(path, "rb").read() if path else b""
            if not raw:
                continue
            data, mime = chat_media.compress_image(raw, meta.get("mime", "image/jpeg"))
            data_url = f"data:{mime};base64," + base64.b64encode(data).decode()
            messages = [{
                "role": "user",
                "content": [
                    {"type": "text", "text": "用一句话描述这张参考图的主体、配色与风格，用于小红书图文大纲策划。"},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            }]
            res = await gw.invoke(
                GatewayRequest(capability=Capability.CHAT, model=vision, messages=messages),
                st.ctx(),
            )
            if res.ok:
                desc = str(res.data or "").strip().replace("\n", " ")[:200]
                if desc:
                    descriptions.append(desc)
                record_usage(user_sub=user_sub, task_id=sid, item_id=None, model=vision,
                             cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception as exc:  # 视觉描述失败不阻塞大纲
            logger.debug("redbook reference describe skipped: %s", exc)
    if descriptions:
        return f"用户提供了 {len(rows)} 张参考图，画面/风格要点：\n" + "\n".join(f"- {d}" for d in descriptions)
    return f"用户提供了 {len(rows)} 张参考图（未解析画面内容，请按通用小红书爆款风格处理）"


async def generate_outline_for_session(sid: str, st) -> None:
    """后台大纲任务：读取会话 → 调 CHAT → 解析 → 落库。"""
    row = store.get_session_row(sid)
    if not row:
        return
    user_sub = row["user_sub"]
    t0 = time.time()
    model = ""
    try:
        if not st.ctx().api_key:
            _fail(sid, user_sub, "未配置算力凭据，请先在设置里填写 API Key")
            return
        from ..api.routes import _bindings
        model = (_bindings().get("chat") or "").strip()
        if not model:
            _fail(sid, user_sub, "未绑定聊天模型，请先在设置里绑定")
            return

        store.add_event(sid, "outline_start", {"model": model})
        refs = []
        try:
            refs = json.loads(row.get("reference_asset_ids_json") or "[]")
        except Exception:
            refs = []
        cache_key = cache.sha(model, row["topic"], row["page_count"], row["style_preset"],
                              ",".join(str(x) for x in refs), "v1")
        hit = cache.cache_get(user_sub, "redbook_outline", cache_key)
        if hit and isinstance(hit.get("outline"), dict):
            doc = parser.normalize_outline(hit["outline"])
            store.patch_session(
                sid, user_sub,
                outline=doc.model_dump(), page_count=len(doc.pages),
                stage="outline", status="done", error="",
            )
            store.replace_pages(sid, doc.pages)
            store.add_event(sid, "outline_done", {
                "model": model, "pages": len(doc.pages), "cached": True,
                "seconds": round(time.time() - t0, 2),
            })
            return
        ref_note = await _reference_note(refs, st, user_sub, sid)
        patterns = prompts.select_patterns(row["style_preset"], row["topic"])
        prompt = prompts.build_outline_prompt(
            topic=row["topic"],
            page_count=int(row["page_count"]),
            style_preset=row["style_preset"],
            reference_note=ref_note,
            patterns=patterns,
        )
        gw = UnifiedGateway(st.s)
        res = await gw.invoke(
            GatewayRequest(
                capability=Capability.CHAT,
                model=model,
                messages=[
                    {"role": "system", "content": "你只输出严格 JSON，不要输出解释或寒暄。"},
                    {"role": "user", "content": prompt},
                ],
            ),
            st.ctx(),
        )
        if not res.ok:
            raise RuntimeError(res.error or "大纲生成失败")
        doc = parser.parse_outline(str(res.data or ""))
        store.patch_session(
            sid, user_sub,
            outline=doc.model_dump(), page_count=len(doc.pages),
            stage="outline", status="done", error="",
        )
        store.replace_pages(sid, doc.pages)
        try:
            cache.cache_put(user_sub, "redbook_outline", cache_key, {"outline": doc.model_dump()})
        except Exception:
            pass
        try:
            record_usage(user_sub=user_sub, task_id=sid, item_id=None, model=model,
                         cap=Capability.CHAT, u=res.usage, mode=st.mode)
        except Exception as exc:
            logger.warning("redbook record_usage failed: %s", exc)
        store.add_event(sid, "outline_done", {
            "model": model, "pages": len(doc.pages), "seconds": round(time.time() - t0, 2),
        })
    except Exception as exc:
        msg = str(exc) or "大纲生成失败"
        logger.warning("redbook outline failed sid=%s: %s", sid, msg)
        _fail(sid, user_sub, msg)


async def _outline_wrapper(sid: str, st) -> None:
    try:
        await generate_outline_for_session(sid, st)
    except Exception as exc:  # 双保险：任何未捕获异常都落 failed
        row = store.get_session_row(sid)
        if row and row["stage"] == "planning":
            _fail(sid, row["user_sub"], str(exc) or "大纲生成失败")


def start_outline_task(sid: str, st) -> asyncio.Task:
    """在 FastAPI 事件循环中启动后台大纲任务（不阻塞请求）。"""
    task = asyncio.create_task(_outline_wrapper(sid, st))
    _TASKS[sid] = task

    def _cleanup(t: asyncio.Task) -> None:
        if _TASKS.get(sid) is t:
            _TASKS.pop(sid, None)

    task.add_done_callback(_cleanup)
    return task


async def wait_outline(sid: str) -> None:
    """等待大纲任务结束（测试/内部用）。"""
    task = _TASKS.get(sid)
    if task is not None:
        try:
            await task
        except Exception:
            pass


def is_outline_running(sid: str) -> bool:
    t = _TASKS.get(sid)
    return bool(t and not t.done())
