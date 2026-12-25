"""对话批量任务 API（docs/17）：模块清单 / 任务卡 / 运行卡。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ..auth import UserCtx, current_user
from ..chatbatch import runner, service, store
from ..chatbatch.base import BatchError, BatchNotReady, get_module, list_modules

router = APIRouter(prefix="/api/chat")


def _state(request: Request):
    from .routes import state
    return state(request)


def _raise(exc: BatchError) -> None:
    if isinstance(exc, BatchNotReady):
        raise HTTPException(503, str(exc))
    raise HTTPException(400, str(exc))


def _run_view(run: dict[str, Any]) -> dict[str, Any]:
    data = store.serialize_run(run)
    data["events"] = store.list_events(run["id"], limit=300)
    try:
        data["usageSummary"] = runner.usage_summary(run["id"])
    except Exception:
        data["usageSummary"] = {"calls": 0, "display": 0}
    return data


@router.get("/batch/modules")
async def batch_modules(_user: UserCtx = Depends(current_user)):
    out = []
    for mod in list_modules():
        info = mod.info.to_dict()
        try:
            info["meta"] = mod.public_meta(None)
        except Exception:
            info["meta"] = {}
        out.append(info)
    return {"modules": out}


class TaskBindIn(BaseModel):
    cid: str
    module_id: str = Field(alias="moduleId")

    model_config = {"populate_by_name": True}


@router.post("/auto/tasks")
async def create_auto_task(body: TaskBindIn, user: UserCtx = Depends(current_user)):
    try:
        task, created = service.bind_task(body.cid, user.sub, body.module_id)
        return {"task": service._task_view(task), "created": created}
    except BatchError as exc:
        _raise(exc)


@router.get("/auto/tasks/active")
async def active_auto_task(cid: str, user: UserCtx = Depends(current_user)):
    task = store.get_active_task_by_conv(cid, user.sub)
    return {"task": service._task_view(task) if task else None}


@router.get("/auto/tasks/{tid}")
async def get_auto_task(tid: str, user: UserCtx = Depends(current_user)):
    try:
        task = service.get_task_for_user(tid, user.sub)
        return {"task": service._task_view(task)}
    except BatchError as exc:
        _raise(exc)


class TaskPatchIn(BaseModel):
    patch: dict[str, Any] = Field(default_factory=dict)


@router.patch("/auto/tasks/{tid}")
async def patch_auto_task(tid: str, body: TaskPatchIn, user: UserCtx = Depends(current_user)):
    try:
        task = service.get_task_for_user(tid, user.sub)
        updated = service.patch_task(task, body.patch or {})
        return {"task": service._task_view(updated)}
    except BatchError as exc:
        _raise(exc)


class TaskFileIn(BaseModel):
    asset_id: str = Field(alias="assetId")
    model_config = {"populate_by_name": True}


@router.post("/auto/tasks/{tid}/file")
async def attach_auto_file(tid: str, body: TaskFileIn, user: UserCtx = Depends(current_user)):
    try:
        task = service.get_task_for_user(tid, user.sub)
        updated = service.attach_file(task, body.asset_id, task["conv_id"])
        return {"task": service._task_view(updated)}
    except BatchError as exc:
        _raise(exc)


class TaskConfirmIn(BaseModel):
    output_dir: str | None = Field(default=None, alias="outputDir")
    model_config = {"populate_by_name": True}


@router.post("/auto/tasks/{tid}/confirm")
async def confirm_auto_task(tid: str, request: Request, body: TaskConfirmIn | None = None,
                            user: UserCtx = Depends(current_user)):
    try:
        task = service.get_task_for_user(tid, user.sub)
        st = _state(request)
        run = await service.confirm_task(task, st, user.sub,
                                         output_dir=body.output_dir if body else None, post_card=True)
        return {"runId": run["id"], "run": _run_view(run), "task": service._task_view(
            service.get_task_for_user(tid, user.sub))}
    except BatchError as exc:
        _raise(exc)


@router.post("/auto/tasks/{tid}/detach")
async def detach_auto_task(tid: str, user: UserCtx = Depends(current_user)):
    try:
        task = service.get_task_for_user(tid, user.sub)
        service.detach_task(task)
        return {"ok": True}
    except BatchError as exc:
        _raise(exc)


@router.get("/batch/runs/{rid}")
async def get_batch_run(rid: str, user: UserCtx = Depends(current_user)):
    run = store.get_run(rid, user.sub)
    if not run:
        raise HTTPException(404, "批量任务不存在")
    return {"run": _run_view(run)}


@router.post("/batch/runs/{rid}/cancel")
async def cancel_batch_run(rid: str, request: Request, user: UserCtx = Depends(current_user)):
    run = store.get_run(rid, user.sub)
    if not run:
        raise HTTPException(404, "批量任务不存在")
    st = _state(request)
    updated = await runner.cancel_run(rid, st)
    return {"run": _run_view(updated or run)}


@router.post("/batch/runs/{rid}/retry")
async def retry_batch_run(rid: str, request: Request, user: UserCtx = Depends(current_user)):
    run = store.get_run(rid, user.sub)
    if not run:
        raise HTTPException(404, "批量任务不存在")
    st = _state(request)
    try:
        updated = await runner.retry_run(rid, st)
    except BatchError as exc:
        _raise(exc)
    return {"run": _run_view(updated)}
