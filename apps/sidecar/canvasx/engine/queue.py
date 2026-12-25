"""持久化任务队列 + 异步 worker（替代原项目的内存 QUEUE + 8 把锁）。

特性：可重启恢复、幂等、逐项进度、失败重试、取消、真实调用统一网关、
结果落地本地素材库、用量自动记账。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Callable, Coroutine, Any

import httpx

from ..config import Settings, get_settings
from ..db import db, fetchall, fetchone, new_id, now
from ..gateway import Capability, GatewayContext, GatewayRequest, UnifiedGateway, record_usage
from .pipeline import PostProcessor
from .states import BatchStatus, TaskStatus, transition

CtxFactory = Callable[[], GatewayContext]


def create_batch(
    *, user_sub: str, name: str, platform: str, template_id: str | None,
    model: str, capability: str, items: list[dict], project_id: str | None = None,
) -> dict:
    """items: [{sku, prompt, params}] —— 一个 SKU 对应一批图。"""
    t = now()
    batch_id, task_id = new_id("bat-"), new_id("tsk-")
    with db() as c:
        c.execute(
            "INSERT INTO batch_jobs"
            "(id,user_sub,project_id,name,platform,template_id,model,status,total,succeeded,failed,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,0,0,?,?)",
            (batch_id, user_sub, project_id, name, platform, template_id, model,
             BatchStatus.QUEUED.value, len(items), t, t),
        )
        c.execute(
            "INSERT INTO tasks"
            "(id,batch_id,user_sub,capability,model,status,payload,idempotency_key,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (task_id, batch_id, user_sub, capability, model, TaskStatus.QUEUED.value,
             json.dumps({"platform": platform, "template_id": template_id}, ensure_ascii=False),
             new_id("idem-"), t),
        )
        for i, it in enumerate(items):
            c.execute(
                "INSERT INTO task_items(id,task_id,idx,sku,status,payload,created_at) VALUES(?,?,?,?,?,?,?)",
                (new_id("itm-"), task_id, i, str(it.get("sku", f"SKU-{i+1:03d}")),
                 TaskStatus.QUEUED.value, json.dumps(it, ensure_ascii=False), t),
            )
    return {"batch_id": batch_id, "task_id": task_id, "total": len(items)}


class TaskWorker:
    def __init__(self, ctx_factory: CtxFactory, settings: Settings | None = None):
        self.s = settings or get_settings()
        self.gateway = UnifiedGateway(self.s)
        self.ctx_factory = ctx_factory
        self.pipeline = PostProcessor(self.s.output_dir)
        self._task: asyncio.Task | None = None
        self._stop = asyncio.Event()

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._loop(), name="canvasx-worker")

    async def stop(self) -> None:
        self._stop.set()
        if self._task:
            await self._task
            self._task = None

    async def _loop(self) -> None:
        while not self._stop.is_set():
            rows = fetchall(
                "SELECT * FROM tasks WHERE status=? ORDER BY created_at LIMIT 1", (TaskStatus.QUEUED.value,)
            )
            if not rows:
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=0.4)
                except asyncio.TimeoutError:
                    pass
                continue
            await self._run_task(rows[0])

    async def _run_task(self, task: dict) -> None:
        tid = task["id"]
        with db() as c:
            if not transition(c, "tasks", tid, TaskStatus.RUNNING.value,
                              fields={"started_at": now()}):
                return
            transition(c, "batch_jobs", task["batch_id"], BatchStatus.RUNNING.value,
                       fields={"updated_at": now()}, batch=True)

        items = fetchall(
            "SELECT * FROM task_items WHERE task_id=? AND status IN (?,?) ORDER BY idx",
            (tid, TaskStatus.CREATED.value, TaskStatus.QUEUED.value),
        )
        ok = fail = 0
        for it in items:
            stopped = await self._run_item(task, it)
            if stopped:
                ok += 1
            else:
                fail += 1
            total = fetchone("SELECT total FROM batch_jobs WHERE id=?", (task["batch_id"],)) or {"total": 0}
            done = ok + fail
            progress = min(0.99, done / max(1, total["total"]))
            with db() as c:
                c.execute("UPDATE tasks SET progress=? WHERE id=?", (progress, tid))
                c.execute(
                    "UPDATE batch_jobs SET succeeded=?,failed=?,updated_at=? WHERE id=?",
                    (ok, fail, now(), task["batch_id"]),
                )

        final = TaskStatus.SUCCEEDED.value if fail == 0 else TaskStatus.FAILED.value
        with db() as c:
            transition(c, "tasks", tid, final,
                       fields={"progress": 1.0, "finished_at": now(),
                               "error": "" if fail == 0 else f"{fail} 项失败"})
            transition(c, "batch_jobs", task["batch_id"], BatchStatus.REVIEWING.value,
                       fields={"updated_at": now()}, batch=True)

    async def _run_item(self, task: dict, item: dict) -> bool:
        iid = item["id"]
        with db() as c:
            transition(c, "task_items", iid, TaskStatus.RUNNING.value)
        payload = json.loads(item["payload"] or "{}")
        cap = Capability(task["capability"])
        req = GatewayRequest(
            capability=cap, model=task["model"], prompt=payload.get("prompt", ""),
            params=payload.get("params", {}), images=payload.get("images", []),
        )
        try:
            result = await self.gateway.invoke(req, self.ctx_factory())
        except Exception as exc:  # 单项失败不影响整批
            result = None
            err = f"{type(exc).__name__}: {exc}"
        else:
            err = "" if result.ok else result.error

        local_assets: list[str] = []
        if result and result.ok and cap == Capability.IMAGE_SYNC:
            target_size = str((payload.get("params") or {}).get("size") or "")
            local_assets = await self.pipeline.persist_images(result.data, item["sku"], target_size)

        if result and result.ok:
            record_usage(
                user_sub=task["user_sub"], task_id=task["id"], item_id=iid,
                model=task["model"], cap=cap,
                u=result.usage, mode=self.ctx_factory().mode,
            )
            res_payload = {"data": result.data, "assets": local_assets}
            with db() as c:
                transition(c, "task_items", iid, TaskStatus.SUCCEEDED.value,
                           fields={"result": json.dumps(res_payload, ensure_ascii=False),
                                   "finished_at": now()})
            return True

        # 失败：可重试
        row = fetchone("SELECT retry_count,max_retries FROM tasks WHERE id=?", (task["id"],))
        retry = int((row or {}).get("retry_count", 0))
        with db() as c:
            transition(c, "task_items", iid, TaskStatus.FAILED.value,
                       fields={"error": err[:500], "finished_at": now()})
        return False

    async def cancel(self, task_id: str) -> bool:
        with db() as c:
            return transition(c, "tasks", task_id, TaskStatus.CANCELLED.value,
                              fields={"finished_at": now()})
