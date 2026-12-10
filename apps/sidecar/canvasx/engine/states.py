"""任务状态机：显式合法转移 + 乐观锁，避免并发下状态错乱。"""
from __future__ import annotations

import sqlite3
from enum import Enum


class TaskStatus(str, Enum):
    CREATED = "created"
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class BatchStatus(str, Enum):
    DRAFT = "draft"
    QUEUED = "queued"
    RUNNING = "running"
    PAUSED = "paused"
    REVIEWING = "reviewing"   # 生成完待人工复核
    COMPLETED = "completed"
    EXPORTED = "exported"


ALLOWED: dict[str, set[str]] = {
    TaskStatus.CREATED: {TaskStatus.QUEUED, TaskStatus.CANCELLED},
    TaskStatus.QUEUED: {TaskStatus.RUNNING, TaskStatus.CANCELLED},
    TaskStatus.RUNNING: {TaskStatus.SUCCEEDED, TaskStatus.FAILED, TaskStatus.CANCELLED},
    TaskStatus.FAILED: {TaskStatus.QUEUED, TaskStatus.CANCELLED},   # 重试
    TaskStatus.SUCCEEDED: set(),
    TaskStatus.CANCELLED: set(),
}

BATCH_ALLOWED: dict[str, set[str]] = {
    BatchStatus.DRAFT: {BatchStatus.QUEUED},
    BatchStatus.QUEUED: {BatchStatus.RUNNING, BatchStatus.PAUSED},
    BatchStatus.RUNNING: {BatchStatus.REVIEWING, BatchStatus.PAUSED, BatchStatus.COMPLETED},
    BatchStatus.PAUSED: {BatchStatus.QUEUED},
    BatchStatus.REVIEWING: {BatchStatus.COMPLETED, BatchStatus.RUNNING},
    BatchStatus.COMPLETED: {BatchStatus.EXPORTED},
    BatchStatus.EXPORTED: set(),
}


def can_transition(current: str, target: str, batch: bool = False) -> bool:
    table = BATCH_ALLOWED if batch else ALLOWED
    return target in table.get(current, set())


def transition(
    c: sqlite3.Connection,
    table: str,
    row_id: str,
    target: str,
    *,
    fields: dict | None = None,
    batch: bool = False,
) -> bool:
    """带前置状态校验的原子更新。返回是否真的发生了转移。"""
    row = c.execute(f"SELECT status FROM {table} WHERE id=?", (row_id,)).fetchone()
    if row is None:
        return False
    cur = row["status"]
    if not can_transition(cur, target, batch=batch):
        return False
    sets = ["status=?"]
    args: list = [target]
    for k, v in (fields or {}).items():
        sets.append(f"{k}=?")
        args.append(v)
    args.append(row_id)
    cur2 = c.execute(f"UPDATE {table} SET {','.join(sets)} WHERE id=? AND status=?", (*args, cur))
    return cur2.rowcount == 1
