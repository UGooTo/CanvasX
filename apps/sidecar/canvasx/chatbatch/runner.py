"""对话批量任务 · 运行调度器（顺序/有限并发、导出、取消、重试、恢复）。"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import os
from pathlib import Path
from typing import Any

from ..db import now
from ..label import exporter, orchestrator
from . import store
from .base import BatchError, ItemResult, RunItemCtx, get_module

logger = logging.getLogger(__name__)

_RUN_TASKS: dict[str, asyncio.Task] = {}


def _date_code() -> str:
    return exporter.date_code()


def prepare_run_dir(output_dir: str, run_id: str) -> Path:
    """校验并创建本次批量输出目录：<output_dir>/CanvasX-贴纸图批量-YYMMDD-<runId后4位>[-n]。"""
    raw = os.path.expandvars(os.path.expanduser(str(output_dir or "").strip()))
    if not raw:
        raise BatchError("请先选择保存文件夹")
    base = Path(raw)
    if not base.is_absolute():
        raise BatchError("保存文件夹必须是绝对路径")
    if base.exists() and not base.is_dir():
        raise BatchError("保存位置不是文件夹，请重新选择")
    try:
        base.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        raise BatchError(f"无法创建保存文件夹：{exc}") from None
    date = _date_code()
    suffix = str(run_id)[-4:] or "0000"
    name = f"CanvasX-贴纸图批量-{date}-{suffix}"
    root = base / name
    n = 2
    while root.exists():
        root = base / f"{name}-{n}"
        n += 1
    try:
        root.mkdir(parents=True, exist_ok=False)
        probe = root / ".write_test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except Exception as exc:
        raise BatchError(f"保存文件夹不可写：{exc}") from None
    return root


def write_summary(run_id: str) -> None:
    run = store.get_run(run_id)
    if not run:
        return
    root_raw = run.get("output_root") or ""
    if not root_raw:
        return
    root = Path(root_raw)
    if not root.exists():
        return
    items = store.list_items(run_id)
    counts = store.item_counts(run_id)
    summary = {
        "runId": run["id"], "taskId": run.get("task_id") or "", "moduleId": run["module_id"],
        "title": run.get("title") or "", "status": run["status"],
        "outputRoot": root_raw, "config": _json(run.get("config_json"), {}),
        "createdAt": run["created_at"], "startedAt": run.get("started_at") or "",
        "finishedAt": run.get("finished_at") or "",
        "totals": {"total": len(items), **counts},
        "items": [
            {"seq": it["seq"], "topic": it["topic"], "status": it["status"],
             "labelJobId": it.get("label_job_id") or "", "exportDir": it.get("export_dir") or "",
             "imagesOk": int(it.get("images_ok") or 0), "error": it.get("error") or "",
             "attempts": int(it.get("attempts") or 0)}
            for it in items
        ],
    }
    _atomic_write(root / "run-summary.json", json.dumps(summary, ensure_ascii=False, indent=2))
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["序号", "主题", "状态", "labelJobId", "图片数", "输出目录", "错误"])
    for it in items:
        w.writerow([it["seq"], it["topic"], it["status"], it.get("label_job_id") or "",
                    int(it.get("images_ok") or 0), it.get("export_dir") or "", it.get("error") or ""])
    _atomic_write(root / "run-summary.csv", buf.getvalue())


def _atomic_write(path: Path, text: str) -> None:
    try:
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8-sig" if path.suffix == ".csv" else "utf-8")
        os.replace(tmp, path)
    except Exception as exc:
        logger.debug("chatbatch summary write failed %s: %s", path, exc)


def _json(raw: Any, default: Any) -> Any:
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def active_run_in_memory() -> str:
    for rid, t in list(_RUN_TASKS.items()):
        if not t.done():
            return rid
    return ""


def start_run(run_id: str, st) -> asyncio.Task | None:
    if run_id in _RUN_TASKS and not _RUN_TASKS[run_id].done():
        return _RUN_TASKS[run_id]

    async def _wrapper() -> None:
        try:
            await _execute_run(run_id, st)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("chat batch run crashed run=%s: %s", run_id, exc)
            try:
                store.add_event(run_id, "run_error", {"error": str(exc)[:300]})
                _finalize_run(run_id)
            except Exception:
                pass

    task = asyncio.create_task(_wrapper())
    _RUN_TASKS[run_id] = task

    def _cleanup(t: asyncio.Task) -> None:
        if _RUN_TASKS.get(run_id) is t:
            _RUN_TASKS.pop(run_id, None)

    task.add_done_callback(_cleanup)
    return task


async def _execute_run(run_id: str, st) -> None:
    run = store.get_run(run_id)
    if not run:
        return
    module = get_module(run["module_id"])
    if not module:
        store.update_run(run_id, status="failed", finished_at=now())
        store.add_event(run_id, "run_failed", {"error": "模块不存在"})
        write_summary(run_id)
        return
    draft = _json(run.get("config_json"), {})
    run_dir = Path(run.get("output_root") or "")
    items = [it for it in store.list_items(run_id) if it["status"] == "pending"]
    concurrency = max(1, min(3, int(draft.get("concurrency") or 1)))
    date = _date_code()
    store.add_event(run_id, "run_start", {"total": int(run.get("topics_total") or 0), "concurrency": concurrency})
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    for it in items:
        queue.put_nowait(it)

    async def _worker() -> None:
        while True:
            try:
                item = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            cur = store.get_run(run_id)
            if not cur or cur.get("cancel_requested"):
                store.update_item(item["id"], status="cancelled", error="已取消", finished_at=now())
                store.add_event(run_id, "item_cancelled", {"seq": item["seq"], "topic": item["topic"]})
                continue
            await _process_item(run_id, st, module, run, item, draft, run_dir, date)

    workers = [asyncio.create_task(_worker()) for _ in range(min(concurrency, max(1, len(items))))]
    await asyncio.gather(*workers)
    cur = store.get_run(run_id) or run
    if cur.get("cancel_requested"):
        _mark_cancelled(run_id)
        return
    _finalize_run(run_id)


async def _process_item(run_id: str, st, module: Any, run: dict[str, Any], item: dict[str, Any],
                        draft: dict[str, Any], run_dir: Path, date: str) -> None:
    t = now()
    store.update_item(item["id"], status="running", attempts=int(item.get("attempts") or 0) + 1,
                      started_at=t, finished_at="", error="")
    store.add_event(run_id, "item_start", {"seq": item["seq"], "topic": item["topic"]})
    write_summary(run_id)

    def _emit(event: str, data: dict[str, Any]) -> None:
        store.add_event(run_id, event, data)

    ctx = RunItemCtx(st=st, user_sub=run["user_sub"], run=run, item=item, run_dir=run_dir,
                     date=date, emit=_emit)
    res: ItemResult | None = None
    try:
        res = await module.run_item(ctx, run, item, draft)
    except asyncio.CancelledError:
        store.update_item(item["id"], status="cancelled", error="已取消", finished_at=now())
        raise
    except Exception as exc:
        res = ItemResult(ok=False, error=str(exc)[:500] or "生成失败")
    cur = store.get_run(run_id)
    if cur and cur.get("cancel_requested"):
        store.update_item(item["id"], status="cancelled", error="已取消", finished_at=now())
        store.add_event(run_id, "item_cancelled", {"seq": item["seq"], "topic": item["topic"]})
    elif res and res.ok:
        store.update_item(item["id"], status="ok", images_ok=int(res.images_ok),
                          export_dir=res.export_dir, error="", finished_at=now())
        store.add_event(run_id, "item_done", {"seq": item["seq"], "topic": item["topic"],
                                              "images": int(res.images_ok), "exportDir": res.export_dir})
    else:
        err = (res.error if res else "") or "生成失败"
        store.update_item(item["id"], status="failed", error=err[:500], finished_at=now())
        store.add_event(run_id, "item_failed", {"seq": item["seq"], "topic": item["topic"], "error": err[:300]})
    _refresh_run_counts(run_id)
    write_summary(run_id)


def _refresh_run_counts(run_id: str) -> None:
    counts = store.item_counts(run_id)
    store.update_run(run_id, topics_done=counts["ok"], topics_failed=counts["failed"])


def _finalize_run(run_id: str) -> None:
    run = store.get_run(run_id)
    if not run:
        return
    items = store.list_items(run_id)
    counts = store.item_counts(run_id)
    if run.get("cancel_requested") or (counts["cancelled"] > 0 and counts["pending"] == 0 and counts["running"] == 0):
        status = "cancelled"
    elif counts["running"] > 0 or counts["pending"] > 0:
        status = "paused"
    elif counts["failed"] == 0 and counts["cancelled"] == 0 and counts["ok"] > 0:
        status = "completed"
    elif counts["ok"] > 0:
        status = "partial"
    elif counts["cancelled"] > 0 and counts["failed"] == 0:
        status = "cancelled"
    else:
        status = "failed"
    store.update_run(run_id, status=status, topics_done=counts["ok"], topics_failed=counts["failed"],
                     finished_at=now())
    task_stage = {"completed": "done", "partial": "done", "cancelled": "cancelled"}.get(status, "failed")
    if run.get("task_id"):
        store.update_task(run["task_id"], stage=task_stage)
    store.add_event(run_id, "run_done" if status in ("completed", "partial") else f"run_{status}", {
        "total": len(items), **counts,
    })
    write_summary(run_id)


def _mark_cancelled(run_id: str) -> None:
    run = store.get_run(run_id)
    if not run:
        return
    t = now()
    for it in store.list_items(run_id):
        if it["status"] in ("running", "pending"):
            store.update_item(it["id"], status="cancelled", error="已取消", finished_at=t)
    counts = store.item_counts(run_id)
    store.update_run(run_id, status="cancelled", cancel_requested=1, topics_done=counts["ok"],
                     topics_failed=counts["failed"], finished_at=t)
    if run.get("task_id"):
        store.update_task(run["task_id"], stage="cancelled")
    store.add_event(run_id, "run_cancelled", {"total": len(store.list_items(run_id)), **counts})
    write_summary(run_id)


async def cancel_run(run_id: str, st) -> dict[str, Any] | None:
    run = store.get_run(run_id)
    if not run:
        return None
    if run["status"] != "running" and run_id not in _RUN_TASKS:
        return run
    store.update_run(run_id, cancel_requested=1)
    for it in store.list_items(run_id):
        if it["status"] == "running" and it.get("label_job_id"):
            try:
                await orchestrator.cancel_job(str(it["label_job_id"]), st)
            except Exception as exc:
                logger.debug("cancel label job failed: %s", exc)
    task = _RUN_TASKS.get(run_id)
    if task and not task.done():
        task.cancel()
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout=3)
        except BaseException:
            pass
    _mark_cancelled(run_id)
    return store.get_run(run_id)


async def retry_run(run_id: str, st) -> dict[str, Any]:
    run = store.get_run(run_id)
    if not run:
        raise BatchError("批量任务不存在")
    if run["status"] == "running" or run_id in _RUN_TASKS:
        raise BatchError("批量任务正在运行，请等待完成或先取消")
    other = store.find_active_run(other_than=run_id)
    if other:
        raise BatchError("已有其它批量任务在运行，请等待完成或先取消后再试")
    reset = store.reset_items_for_retry(run_id)
    pending = sum(1 for it in store.list_items(run_id) if it["status"] == "pending")
    if reset == 0 and pending == 0:
        raise BatchError("没有失败或已取消的主题可重试")
    counts = store.item_counts(run_id)
    store.update_run(run_id, status="running", cancel_requested=0, finished_at="",
                     topics_done=counts["ok"], topics_failed=0)
    if run.get("task_id"):
        store.update_task(run["task_id"], stage="running")
    store.add_event(run_id, "run_retry", {"reset": reset, "pending": pending})
    start_run(run_id, st)
    return store.get_run(run_id) or run


def recover_runs() -> int:
    """启动恢复：上次中断的运行置为 paused，剩余项可一键继续/重试。"""
    n = 0
    for run in store.list_running_runs():
        rid = run["id"]
        t = now()
        for it in store.list_items(rid):
            if it["status"] == "running":
                store.update_item(it["id"], status="failed", error="上次运行中断，可点重试继续", finished_at=t)
        counts = store.item_counts(rid)
        store.update_run(rid, status="paused", topics_done=counts["ok"], topics_failed=counts["failed"],
                         finished_at=t)
        if run.get("task_id"):
            store.update_task(run["task_id"], stage="failed")
        store.add_event(rid, "run_paused", {"reason": "应用重启导致中断，可点继续生成剩余主题", **counts})
        write_summary(rid)
        n += 1
    return n


def usage_summary(run_id: str) -> dict[str, Any]:
    """汇总本次批量运行各主题 label_job 的用量（展示用；无记录返回 0）。"""
    items = store.list_items(run_id)
    total_calls = 0
    total_display = 0.0
    for it in items:
        jid = it.get("label_job_id") or ""
        if not jid:
            continue
        rows = []
        from ..db import fetchall
        rows = fetchall("SELECT usage_json FROM label_designs WHERE job_id=?", (jid,)) + fetchall(
            "SELECT usage_json FROM label_images WHERE job_id=?", (jid,))
        for r in rows:
            u = _json(r.get("usage_json"), {})
            if isinstance(u, dict):
                total_calls += int(u.get("calls") or 0)
                total_display += float(u.get("display") or 0)
    return {"calls": total_calls, "display": round(total_display, 2)}
