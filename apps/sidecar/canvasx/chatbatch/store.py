"""对话批量任务 · SQLite 存取（task / run / item / event）。"""
from __future__ import annotations

import json
from typing import Any

from ..db import execute, fetchall, fetchone, new_id, now


def _loads(raw: Any, default: Any) -> Any:
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


# ── tasks ──────────────────────────────────────────────────

ACTIVE_STAGES = ("await_file", "collecting", "confirming", "running")


def create_task(conv_id: str, user_sub: str, module_id: str, draft: dict[str, Any]) -> dict[str, Any]:
    tid = new_id("cat-")
    t = now()
    execute(
        "INSERT INTO chat_auto_tasks(id,conv_id,user_sub,module_id,stage,source_asset_id,source_name,"
        "topics_json,draft_json,run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, conv_id, user_sub, module_id, "await_file", "", "", "[]", _dumps(draft), "", t, t),
    )
    row = get_task(tid)
    assert row is not None
    return row


def get_task(task_id: str, user_sub: str | None = None) -> dict[str, Any] | None:
    if user_sub is None:
        return fetchone("SELECT * FROM chat_auto_tasks WHERE id=?", (task_id,))
    return fetchone("SELECT * FROM chat_auto_tasks WHERE id=? AND user_sub=?", (task_id, user_sub))


def get_active_task_by_conv(conv_id: str, user_sub: str | None = None) -> dict[str, Any] | None:
    args: list[Any] = [conv_id]
    sql = ("SELECT * FROM chat_auto_tasks WHERE conv_id=? AND stage IN ('await_file','collecting','confirming','running')")
    if user_sub is not None:
        sql += " AND user_sub=?"
        args.append(user_sub)
    return fetchone(sql + " ORDER BY updated_at DESC, rowid DESC LIMIT 1", tuple(args))


def update_task(task_id: str, **fields: Any) -> None:
    allowed = {"stage", "source_asset_id", "source_name", "topics_json", "draft_json", "run_id"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k in ("topics_json", "draft_json") and not isinstance(v, str):
            v = _dumps(v)
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE chat_auto_tasks SET {', '.join(sets)} WHERE id=?", (*args, task_id))


def delete_task(task_id: str) -> None:
    execute("DELETE FROM chat_auto_tasks WHERE id=?", (task_id,))


def find_active_run(other_than: str = "") -> dict[str, Any] | None:
    if other_than:
        return fetchone("SELECT * FROM chat_batch_runs WHERE status='running' AND id!=? LIMIT 1", (other_than,))
    return fetchone("SELECT * FROM chat_batch_runs WHERE status='running' LIMIT 1")


# ── runs ───────────────────────────────────────────────────

def create_run(*, task_id: str, conv_id: str, user_sub: str, module_id: str, title: str,
               config: dict[str, Any], output_root: str, topics_total: int,
               run_id: str = "") -> dict[str, Any]:
    rid = run_id or new_id("cbr-")
    t = now()
    execute(
        "INSERT INTO chat_batch_runs(id,task_id,conv_id,user_sub,module_id,title,config_json,output_root,"
        "topics_total,topics_done,topics_failed,status,cancel_requested,created_at,started_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (rid, task_id, conv_id, user_sub, module_id, title[:120], _dumps(config), output_root,
         topics_total, 0, 0, "running", 0, t, t, t),
    )
    row = get_run(rid)
    assert row is not None
    return row


def get_run(run_id: str, user_sub: str | None = None) -> dict[str, Any] | None:
    if user_sub is None:
        return fetchone("SELECT * FROM chat_batch_runs WHERE id=?", (run_id,))
    return fetchone("SELECT * FROM chat_batch_runs WHERE id=? AND user_sub=?", (run_id, user_sub))


def update_run(run_id: str, **fields: Any) -> None:
    allowed = {"status", "cancel_requested", "topics_done", "topics_failed", "finished_at", "output_root", "title"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE chat_batch_runs SET {', '.join(sets)} WHERE id=?", (*args, run_id))


def list_running_runs() -> list[dict[str, Any]]:
    return fetchall("SELECT * FROM chat_batch_runs WHERE status='running'")


def latest_run_for_task(task_id: str) -> dict[str, Any] | None:
    return fetchone("SELECT * FROM chat_batch_runs WHERE task_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (task_id,))


# ── items ──────────────────────────────────────────────────

def insert_items(run_id: str, topics: list[str]) -> list[dict[str, Any]]:
    t = now()
    with_ids: list[tuple[str, str]] = []
    for seq, topic in enumerate(topics, start=1):
        iid = new_id("cbi-")
        execute(
            "INSERT INTO chat_batch_items(id,run_id,seq,topic,status,label_job_id,export_dir,images_ok,error,"
            "attempts,started_at,finished_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (iid, run_id, seq, topic, "pending", "", "", 0, "", 0, "", "", t),
        )
        with_ids.append((iid, topic))
    return list_items(run_id)


def list_items(run_id: str, limit: int = 1000) -> list[dict[str, Any]]:
    return fetchall("SELECT * FROM chat_batch_items WHERE run_id=? ORDER BY seq ASC LIMIT ?", (run_id, limit))


def get_item(item_id: str) -> dict[str, Any] | None:
    return fetchone("SELECT * FROM chat_batch_items WHERE id=?", (item_id,))


def update_item(item_id: str, **fields: Any) -> None:
    allowed = {"status", "label_job_id", "export_dir", "images_ok", "error", "attempts",
               "started_at", "finished_at"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE chat_batch_items SET {', '.join(sets)} WHERE id=?", (*args, item_id))


def item_counts(run_id: str) -> dict[str, int]:
    rows = fetchall("SELECT status, COUNT(*) AS n FROM chat_batch_items WHERE run_id=? GROUP BY status", (run_id,))
    out = {"pending": 0, "running": 0, "ok": 0, "failed": 0, "cancelled": 0}
    for r in rows:
        if r["status"] in out:
            out[r["status"]] = int(r["n"])
    return out


def reset_items_for_retry(run_id: str) -> int:
    rows = fetchall("SELECT id, attempts FROM chat_batch_items WHERE run_id=? AND status IN ('failed','cancelled')",
                    (run_id,))
    for r in rows:
        execute(
            "UPDATE chat_batch_items SET status='pending', label_job_id='', export_dir='', images_ok=0, "
            "error='', started_at='', finished_at='', updated_at=? WHERE id=?",
            (now(), r["id"]),
        )
    return len(rows)


# ── events ─────────────────────────────────────────────────

def add_event(run_id: str, event: str, data: dict[str, Any] | None = None) -> None:
    execute("INSERT INTO chat_batch_events(run_id,event,data_json,created_at) VALUES(?,?,?,?)",
            (run_id, event, _dumps(data or {}), now()))


def list_events(run_id: str, limit: int = 100) -> list[dict[str, Any]]:
    rows = fetchall(
        "SELECT id,run_id,event,data_json,created_at FROM chat_batch_events WHERE run_id=? "
        "ORDER BY id DESC LIMIT ?", (run_id, limit))
    rows.reverse()
    return [{"id": r["id"], "event": r["event"], "data": _loads(r["data_json"], {}),
             "createdAt": r["created_at"]} for r in rows]


# ── serializers ────────────────────────────────────────────

def serialize_task(row: dict[str, Any]) -> dict[str, Any]:
    topics = _loads(row.get("topics_json"), [])
    if not isinstance(topics, list):
        topics = []
    draft = _loads(row.get("draft_json"), {})
    if not isinstance(draft, dict):
        draft = {}
    return {
        "id": row["id"], "convId": row["conv_id"], "moduleId": row["module_id"],
        "stage": row["stage"], "sourceAssetId": row.get("source_asset_id") or "",
        "sourceName": row.get("source_name") or "",
        "topics": [str(t) for t in topics], "topicsCount": len(topics),
        "topicsPreview": [str(t) for t in topics[:8]],
        "draft": draft, "runId": row.get("run_id") or "",
        "createdAt": row["created_at"], "updatedAt": row["updated_at"],
    }


def serialize_item(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"], "runId": row["run_id"], "seq": row["seq"], "topic": row["topic"],
        "status": row["status"], "labelJobId": row.get("label_job_id") or "",
        "exportDir": row.get("export_dir") or "", "imagesOk": int(row.get("images_ok") or 0),
        "error": row.get("error") or "", "attempts": int(row.get("attempts") or 0),
        "startedAt": row.get("started_at") or "", "finishedAt": row.get("finished_at") or "",
        "updatedAt": row["updated_at"],
    }


def serialize_run(row: dict[str, Any], items: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    its = items if items is not None else list_items(row["id"])
    counts = {"pending": 0, "running": 0, "ok": 0, "failed": 0, "cancelled": 0}
    for it in its:
        st = it["status"] if it["status"] in counts else "pending"
        counts[st] += 1
    config = _loads(row.get("config_json"), {})
    return {
        "id": row["id"], "taskId": row.get("task_id") or "", "convId": row["conv_id"],
        "moduleId": row["module_id"], "title": row.get("title") or "",
        "config": config if isinstance(config, dict) else {},
        "outputRoot": row.get("output_root") or "",
        "topicsTotal": int(row.get("topics_total") or 0),
        "status": row["status"], "cancelRequested": bool(row.get("cancel_requested")),
        "createdAt": row["created_at"], "startedAt": row.get("started_at") or "",
        "finishedAt": row.get("finished_at") or "", "updatedAt": row["updated_at"],
        "progress": {"total": len(its), **counts},
        "items": [serialize_item(it) for it in its],
    }
