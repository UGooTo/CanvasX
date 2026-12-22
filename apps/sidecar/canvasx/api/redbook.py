"""红绿书爆款图文生成器 API（docs/15 · P1：会话 CRUD + 后台大纲任务）。

统一挂 /api 前缀，经 cx_call 调用。P1 只提供会话与大纲；生成/文案/重绘在 P2 接入。
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from ..auth import UserCtx, current_user
from ..db import fetchone
from ..redbook import orchestrator, parser, prompts, service, store

router = APIRouter(prefix="/api/redbook")


def _state(request: Request):
    from .routes import state
    return state(request)


def _check_ready(st, kind: str = "chat") -> None:
    if not st.ctx().api_key:
        raise HTTPException(503, "未配置算力凭据，请先在设置里填写 API Key")
    from .routes import _bindings
    b = _bindings()
    if kind == "image":
        if not (b.get("image") or "").strip():
            raise HTTPException(400, "未绑定生图模型，请先在设置里绑定")
    else:
        if not (b.get("chat") or "").strip():
            raise HTTPException(400, "未绑定聊天模型，请先在设置里绑定")


def _norm_refs(ids: list[str]) -> list[str]:
    out: list[str] = []
    for aid in ids:
        aid = (aid or "").strip()
        if aid and aid not in out:
            out.append(aid)
    if len(out) > 4:
        raise HTTPException(400, "参考图最多 4 张")
    for aid in out:
        if not fetchone("SELECT id FROM assets WHERE id=?", (aid,)):
            raise HTTPException(400, f"参考图不存在：{aid}")
    return out


def _norm_topic(topic: str) -> str:
    t = (topic or "").strip()
    if not t:
        raise HTTPException(400, "主题不能为空")
    if len(t) > 500:
        raise HTTPException(400, "主题不能超过 500 字")
    return t


class SessionIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    topic: str
    page_count: int = Field(default=5, alias="pageCount", ge=2, le=18)
    style_preset: str = Field(default="fresh", alias="stylePreset")
    reference_asset_ids: list[str] = Field(default_factory=list, alias="referenceAssetIds")


class SessionPatch(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    topic: str | None = None
    style_preset: str | None = Field(default=None, alias="stylePreset")
    reference_asset_ids: list[str] | None = Field(default=None, alias="referenceAssetIds")
    outline: dict[str, Any] | None = None


class GenerateIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    page_indexes: list[int] | None = Field(default=None, alias="pageIndexes")
    force: bool = False


class RegenerateIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    force: bool = True


def _get_or_404(sid: str, user: UserCtx) -> dict[str, Any]:
    row = store.get_session_row(sid, user.sub)
    if not row:
        raise HTTPException(404, "会话不存在")
    return row


def _serialize(sid: str, row: dict[str, Any]) -> dict[str, Any]:
    """会话序列化 + 运行态标记（供前端刷新/恢复后判断是否需要继续轮询）。"""
    data = store.serialize_session(row)
    data["generating"] = bool(orchestrator.is_generating(sid))
    data["contentRunning"] = bool(orchestrator.is_content_running(sid))
    return data


@router.get("/meta")
async def redbook_meta(_user: UserCtx = Depends(current_user)):
    """前端工作台所需的静态元数据（风格预设、页数范围）。"""
    return {
        "defaultStyle": prompts.default_style_preset(),
        "styles": prompts.list_style_presets(),
        "pageCount": {"min": 2, "max": 18, "default": 5},
    }


@router.post("/sessions", status_code=201)
async def create_session(body: SessionIn, request: Request, user: UserCtx = Depends(current_user)):
    topic = _norm_topic(body.topic)
    try:
        prompts.get_style_preset(body.style_preset, strict=True)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    refs = _norm_refs(body.reference_asset_ids)
    st = _state(request)
    _check_ready(st)
    row = store.create_session(user.sub, topic, body.style_preset, body.page_count, refs)
    store.add_event(row["id"], "session_created", {
        "topic": topic, "pageCount": body.page_count, "stylePreset": body.style_preset,
    })
    service.start_outline_task(row["id"], st)
    return store.serialize_session(row, [])


@router.get("/sessions")
async def list_sessions(limit: int = 20, offset: int = 0, user: UserCtx = Depends(current_user)):
    limit = max(1, min(100, int(limit)))
    offset = max(0, int(offset))
    rows, total = store.list_sessions(user.sub, limit=limit, offset=offset)
    return {"items": [store.serialize_list_item(r) for r in rows], "total": total}


@router.get("/sessions/{sid}")
async def get_session(sid: str, user: UserCtx = Depends(current_user)):
    row = _get_or_404(sid, user)
    try:
        orchestrator.repair_if_stale(sid)
    except Exception:
        pass
    row = _get_or_404(sid, user)
    return _serialize(sid, row)


@router.patch("/sessions/{sid}")
async def patch_session(sid: str, body: SessionPatch, user: UserCtx = Depends(current_user)):
    row = _get_or_404(sid, user)
    if row["stage"] == "generating":
        raise HTTPException(409, "生成中不可修改")
    kwargs: dict[str, Any] = {}
    if body.topic is not None:
        kwargs["topic"] = _norm_topic(body.topic)
    if body.style_preset is not None:
        try:
            prompts.get_style_preset(body.style_preset, strict=True)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        kwargs["style_preset"] = body.style_preset
    if body.reference_asset_ids is not None:
        kwargs["reference_asset_ids"] = _norm_refs(body.reference_asset_ids)
    if body.outline is not None:
        if row["stage"] != "outline":
            raise HTTPException(409, "当前阶段不可编辑大纲")
        try:
            doc = parser.normalize_outline(body.outline)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        kwargs.update({
            "outline": doc.model_dump(),
            "page_count": len(doc.pages),
            "stage": "outline",
            "status": "done",
            "error": "",
        })
        store.replace_pages(sid, doc.pages)
    if kwargs:
        store.patch_session(sid, user.sub, **kwargs)
    store.add_event(sid, "session_patched", {"fields": sorted(kwargs.keys())})
    return _serialize(sid, _get_or_404(sid, user))


@router.post("/sessions/{sid}/outline/retry", status_code=202)
async def retry_outline(sid: str, request: Request, user: UserCtx = Depends(current_user)):
    """重新生成大纲（仅允许在失败或待确认大纲阶段，避免覆盖已生成结果）。"""
    row = _get_or_404(sid, user)
    if orchestrator.is_generating(sid):
        raise HTTPException(409, "图片生成中，请稍候")
    if row["stage"] == "planning":
        raise HTTPException(409, "大纲正在生成中，请稍候")
    if row["stage"] not in ("failed", "outline"):
        raise HTTPException(409, "当前阶段不可重新生成大纲")
    st = _state(request)
    _check_ready(st, "chat")
    store.patch_session(sid, user.sub, stage="planning", status="running", error="", content={})
    store.add_event(sid, "outline_retry", {"topic": row["topic"]})
    service.start_outline_task(sid, st)
    return {"ok": True}


@router.delete("/sessions/{sid}")
async def delete_session(sid: str, user: UserCtx = Depends(current_user)):
    _get_or_404(sid, user)
    if orchestrator.is_generating(sid) or orchestrator.is_content_running(sid):
        raise HTTPException(409, "生成中不可删除，请先取消")
    store.delete_session(sid, user.sub)
    return {"ok": True}


@router.get("/sessions/{sid}/events")
async def session_events(sid: str, limit: int = 200, user: UserCtx = Depends(current_user)):
    _get_or_404(sid, user)
    return {"events": store.list_events(sid, limit=max(1, min(500, int(limit))))}


@router.post("/sessions/{sid}/generate", status_code=202)
async def start_generate(sid: str, body: GenerateIn, request: Request,
                         user: UserCtx = Depends(current_user)):
    _get_or_404(sid, user)
    if orchestrator.is_generating(sid):
        raise HTTPException(409, "正在生成中，请稍候")
    pages = store.list_pages(sid)
    if not pages:
        raise HTTPException(400, "请先生成大纲")
    st = _state(request)
    _check_ready(st, "image")
    if body.page_indexes is not None:
        valid = {p["idx"] for p in pages}
        bad = [i for i in body.page_indexes if i not in valid]
        if bad:
            raise HTTPException(400, f"页面不存在：{bad}")
    orchestrator.start_generation_task(sid, st, body.page_indexes, bool(body.force))
    return {"ok": True, "stage": "generating"}


@router.post("/sessions/{sid}/pages/{idx}/regenerate", status_code=202)
async def regenerate_page(sid: str, idx: int, request: Request, body: RegenerateIn | None = None,
                          user: UserCtx = Depends(current_user)):
    _get_or_404(sid, user)
    if orchestrator.is_generating(sid):
        raise HTTPException(409, "正在生成中，请稍候")
    pages = store.list_pages(sid)
    if not any(p["idx"] == idx for p in pages):
        raise HTTPException(404, "页面不存在")
    st = _state(request)
    _check_ready(st, "image")
    store.add_event(sid, "page_regenerated", {"idx": idx})
    orchestrator.start_generation_task(sid, st, [idx], True)
    return {"ok": True, "stage": "generating"}


@router.post("/sessions/{sid}/content", status_code=202)
async def start_content(sid: str, request: Request, user: UserCtx = Depends(current_user)):
    row = _get_or_404(sid, user)
    if orchestrator.is_content_running(sid):
        raise HTTPException(409, "文案生成中，请稍候")
    if not store.list_pages(sid):
        raise HTTPException(400, "请先生成大纲")
    st = _state(request)
    _check_ready(st, "chat")
    orchestrator.start_content_task(sid, st)
    return {"ok": True}


@router.post("/sessions/{sid}/cancel")
async def cancel_session(sid: str, request: Request, user: UserCtx = Depends(current_user)):
    _get_or_404(sid, user)
    st = _state(request)
    cancelled = await orchestrator.cancel_session(sid, st)
    return {"ok": True, "cancelled": bool(cancelled)}
