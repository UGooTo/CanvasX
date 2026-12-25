"""标贴套图 · SQLite 存取（job / design / image / event），API 序列化为 camelCase。"""
from __future__ import annotations

import json
from typing import Any

from ..db import execute, fetchall, fetchone, new_id, now
from .constants import DEFAULT_FIG3_SPEC, DEFAULT_FIG4_SPEC


def _loads(raw: Any, default: Any) -> Any:
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


# ── jobs ────────────────────────────────────────────────────

def create_job(user_sub: str, *, topic: str, prompt_extra: str, category: str, language: str,
               shape: str, design_count: int, scene_count: int, output_size: str,
               reference_asset_ids: list[str], motifs: list[str] | None = None,
               categories: list[str] | None = None,
               scene_prompt: str = "", apply_scene: str = "",
               fig3_spec: str = DEFAULT_FIG3_SPEC, fig4_spec: str = DEFAULT_FIG4_SPEC) -> dict[str, Any]:
    jid = new_id("lbj-")
    t = now()
    execute(
        "INSERT INTO label_jobs(id,user_sub,title,topic,prompt_extra,category,categories_json,language,shape,"
        "design_count,scene_count,output_size,motifs_json,scene_prompt,apply_scene,fig3_spec,fig4_spec,"
        "scene_guide_json,reference_asset_ids_json,style_summary,avoid_style_json,"
        "stage,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (jid, user_sub, topic[:80], topic, prompt_extra, category,
         _dumps(categories if categories else [category]), language, shape,
         design_count, scene_count, output_size, _dumps(motifs or []), scene_prompt, apply_scene,
         fig3_spec or DEFAULT_FIG3_SPEC, fig4_spec or DEFAULT_FIG4_SPEC, "{}",
         _dumps(reference_asset_ids), "", "{}",
         "designing", "running", "", t, t),
    )
    row = get_job(jid)
    assert row is not None
    return row


def get_job(job_id: str, user_sub: str | None = None) -> dict[str, Any] | None:
    if user_sub is None:
        return fetchone("SELECT * FROM label_jobs WHERE id=?", (job_id,))
    return fetchone("SELECT * FROM label_jobs WHERE id=? AND user_sub=?", (job_id, user_sub))


def job_updated(job_id: str, **fields: Any) -> None:
    allowed = {"title", "style_summary", "avoid_style_json", "stage", "status", "error",
               "scene_count", "scene_prompt", "apply_scene", "fig3_spec", "fig4_spec",
               "scene_guide_json"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k in ("avoid_style_json", "scene_guide_json") and not isinstance(v, str):
            v = _dumps(v)
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE label_jobs SET {', '.join(sets)} WHERE id=?", (*args, job_id))


def revise_job(job_id: str, *, topic: str, prompt_extra: str, category: str, language: str,
               shape: str, design_count: int, scene_count: int, output_size: str,
               reference_asset_ids: list[str], motifs: list[str] | None = None,
               categories: list[str] | None = None,
               fig3_spec: str = DEFAULT_FIG3_SPEC, fig4_spec: str = DEFAULT_FIG4_SPEC) -> dict[str, Any]:
    """回退修改输入并重新开始：清空旧设计稿与套图，保留任务 id / 历史事件。"""
    t = now()
    execute(
        "UPDATE label_jobs SET title=?, topic=?, prompt_extra=?, category=?, categories_json=?, language=?, shape=?, "
        "design_count=?, scene_count=?, output_size=?, motifs_json=?, scene_prompt='', apply_scene='', "
        "fig3_spec=?, fig4_spec=?, scene_guide_json='{}', reference_asset_ids_json=?, style_summary='', "
        "avoid_style_json='{}', stage='designing', status='running', error='', updated_at=? WHERE id=?",
        (topic[:80], topic, prompt_extra, category,
         _dumps(categories if categories else [category]), language, shape, design_count, scene_count,
         output_size, _dumps(motifs or []), fig3_spec or DEFAULT_FIG3_SPEC,
         fig4_spec or DEFAULT_FIG4_SPEC, _dumps(reference_asset_ids), t, job_id),
    )
    execute("DELETE FROM label_images WHERE job_id=?", (job_id,))
    execute("DELETE FROM label_designs WHERE job_id=?", (job_id,))
    row = get_job(job_id)
    assert row is not None
    return row


def list_jobs(user_sub: str, limit: int = 30, offset: int = 0) -> tuple[list[dict[str, Any]], int]:
    total = fetchone("SELECT COUNT(*) AS n FROM label_jobs WHERE user_sub=?", (user_sub,))["n"]
    rows = fetchall(
        "SELECT * FROM label_jobs WHERE user_sub=? ORDER BY updated_at DESC, rowid DESC LIMIT ? OFFSET ?",
        (user_sub, limit, offset),
    )
    return rows, int(total)


def delete_job(job_id: str, user_sub: str) -> bool:
    row = get_job(job_id, user_sub)
    if not row:
        return False
    execute("DELETE FROM label_events WHERE job_id=?", (job_id,))
    execute("DELETE FROM label_images WHERE job_id=?", (job_id,))
    execute("DELETE FROM label_designs WHERE job_id=?", (job_id,))
    execute("DELETE FROM label_jobs WHERE id=? AND user_sub=?", (job_id, user_sub))
    return True


def recent_design_specs(user_sub: str, category: str, exclude_job_id: str, limit: int = 30) -> list[dict[str, Any]]:
    rows = fetchall(
        "SELECT d.spec_json FROM label_designs d JOIN label_jobs j ON d.job_id=j.id "
        "WHERE j.user_sub=? AND j.category=? AND j.id!=? AND d.status='ok' "
        "ORDER BY j.updated_at DESC LIMIT ?",
        (user_sub, category, exclude_job_id, limit),
    )
    out: list[dict[str, Any]] = []
    for r in rows:
        spec = _loads(r.get("spec_json"), {})
        if isinstance(spec, dict) and spec:
            out.append(spec)
    return out


def get_ref_summary(cache_key: str) -> str:
    row = fetchone("SELECT summary FROM label_ref_cache WHERE cache_key=?", (cache_key,))
    return str(row.get("summary") or "") if row else ""


def save_ref_summary(cache_key: str, summary: str) -> None:
    execute(
        "INSERT INTO label_ref_cache(cache_key,summary,created_at) VALUES(?,?,?) "
        "ON CONFLICT(cache_key) DO UPDATE SET summary=excluded.summary, created_at=excluded.created_at",
        (cache_key, summary[:500], now()),
    )


def recent_scene_specs(user_sub: str, category: str, exclude_job_id: str, limit: int = 80) -> list[dict[str, Any]]:
    """往期已完成场景（跨任务记忆）：用于新任务场景规划去同质化。"""
    rows = fetchall(
        "SELECT i.meta_json FROM label_images i JOIN label_designs d ON i.design_id=d.id "
        "JOIN label_jobs j ON i.job_id=j.id WHERE j.user_sub=? AND j.category=? AND j.id!=? "
        "AND i.kind='scene' AND i.status='ok' ORDER BY i.updated_at DESC LIMIT ?",
        (user_sub, category, exclude_job_id, limit),
    )
    out: list[dict[str, Any]] = []
    for r in rows:
        meta = _loads(r.get("meta_json"), {})
        if isinstance(meta, dict) and meta:
            out.append(meta)
    return out


# ── designs ─────────────────────────────────────────────────

def insert_designs(job_id: str, variants: list[dict[str, Any]]) -> list[dict[str, Any]]:
    t = now()
    for i, v in enumerate(variants):
        spec = dict(v)
        spec["index"] = i + 1
        execute(
            "INSERT INTO label_designs(id,job_id,idx,title,spec_json,prompt,status,asset_id,master_asset_id,"
            "selected,attempts,qa_json,error,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (new_id("ld-"), job_id, i, str(v.get("title") or f"Design {i + 1}")[:80],
             _dumps(spec), "", "pending", "", "", 0, 0, "{}", "", t),
        )
    return list_designs(job_id)


def list_designs(job_id: str) -> list[dict[str, Any]]:
    return fetchall("SELECT * FROM label_designs WHERE job_id=? ORDER BY idx ASC", (job_id,))


def get_design(design_id: str, job_id: str | None = None) -> dict[str, Any] | None:
    if job_id is None:
        return fetchone("SELECT * FROM label_designs WHERE id=?", (design_id,))
    return fetchone("SELECT * FROM label_designs WHERE id=? AND job_id=?", (design_id, job_id))


def update_design(design_id: str, **fields: Any) -> None:
    allowed = {"title", "spec_json", "prompt", "status", "asset_id", "master_asset_id",
               "selected", "attempts", "qa_json", "usage_json", "error"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k in ("spec_json", "qa_json", "usage_json") and not isinstance(v, str):
            v = _dumps(v)
        if k == "selected":
            v = 1 if v else 0
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE label_designs SET {', '.join(sets)} WHERE id=?", (*args, design_id))


# ── images ──────────────────────────────────────────────────

def insert_image(job_id: str, design_id: str, idx: int, *, kind: str, scene_key: str = "",
                 title: str = "", prompt: str = "", meta: dict[str, Any] | None = None) -> dict[str, Any]:
    iid = new_id("li-")
    execute(
        "INSERT INTO label_images(id,job_id,design_id,idx,kind,scene_key,title,prompt,meta_json,status,"
        "asset_id,attempts,qa_json,error,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (iid, job_id, design_id, idx, kind, scene_key, title[:120], prompt, _dumps(meta or {}),
         "pending", "", 0, "{}", "", now()),
    )
    row = get_image(iid)
    assert row is not None
    return row


def list_images(job_id: str | None = None, design_id: str | None = None) -> list[dict[str, Any]]:
    if design_id is not None:
        return fetchall("SELECT * FROM label_images WHERE design_id=? ORDER BY idx ASC, rowid ASC", (design_id,))
    if job_id is not None:
        return fetchall("SELECT * FROM label_images WHERE job_id=? ORDER BY design_id ASC, idx ASC, rowid ASC", (job_id,))
    return []


def get_image(image_id: str, job_id: str | None = None) -> dict[str, Any] | None:
    if job_id is None:
        return fetchone("SELECT * FROM label_images WHERE id=?", (image_id,))
    return fetchone("SELECT * FROM label_images WHERE id=? AND job_id=?", (image_id, job_id))


def update_image(image_id: str, **fields: Any) -> None:
    allowed = {"title", "prompt", "meta_json", "status", "asset_id", "attempts", "qa_json", "usage_json", "error"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k in ("meta_json", "qa_json", "usage_json") and not isinstance(v, str):
            v = _dumps(v)
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE label_images SET {', '.join(sets)} WHERE id=?", (*args, image_id))


def delete_design_images(design_id: str) -> None:
    execute("DELETE FROM label_images WHERE design_id=?", (design_id,))


# ── events ──────────────────────────────────────────────────

def add_event(job_id: str, event: str, data: dict[str, Any] | None = None,
              design_id: str = "", idx: int = -1) -> None:
    execute(
        "INSERT INTO label_events(id,job_id,design_id,idx,event,data_json,created_at) VALUES(?,?,?,?,?,?,?)",
        (new_id("lbe-"), job_id, design_id, idx, event, _dumps(data or {}), now()),
    )


def list_events(job_id: str, limit: int = 300) -> list[dict[str, Any]]:
    rows = fetchall(
        "SELECT * FROM label_events WHERE job_id=? ORDER BY created_at ASC, rowid ASC LIMIT ?",
        (job_id, limit),
    )
    return [
        {"id": r["id"], "designId": r["design_id"], "idx": r["idx"], "event": r["event"],
         "data": _loads(r["data_json"], {}), "createdAt": r["created_at"]}
        for r in rows
    ]


# ── 序列化 ──────────────────────────────────────────────────

def serialize_image(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "jobId": row["job_id"],
        "designId": row["design_id"],
        "idx": row["idx"],
        "kind": row["kind"],
        "sceneKey": row["scene_key"],
        "title": row["title"],
        "prompt": row["prompt"],
        "meta": _loads(row.get("meta_json"), {}),
        "status": row["status"],
        "assetId": row["asset_id"],
        "attempts": row["attempts"],
        "qa": _loads(row.get("qa_json"), {}) or None,
        "usage": _loads(row.get("usage_json"), {}),
        "error": row["error"],
        "updatedAt": row["updated_at"],
    }


def serialize_design(row: dict[str, Any], images: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "id": row["id"],
        "jobId": row["job_id"],
        "idx": row["idx"],
        "title": row["title"],
        "spec": _loads(row.get("spec_json"), {}),
        "prompt": row["prompt"],
        "status": row["status"],
        "assetId": row["asset_id"],
        "masterAssetId": row["master_asset_id"],
        "selected": bool(row["selected"]),
        "attempts": row["attempts"],
        "qa": _loads(row.get("qa_json"), {}) or None,
        "usage": _loads(row.get("usage_json"), {}),
        "error": row["error"],
        "updatedAt": row["updated_at"],
        "images": [serialize_image(i) for i in (images or [])],
    }


def serialize_job(row: dict[str, Any], designs: list[dict[str, Any]] | None = None,
                  images: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    d_rows = list_designs(row["id"]) if designs is None else designs
    i_rows = list_images(job_id=row["id"]) if images is None else images
    by_design: dict[str, list[dict[str, Any]]] = {}
    for im in i_rows:
        by_design.setdefault(im["design_id"], []).append(im)
    refs = _loads(row.get("reference_asset_ids_json"), [])
    motifs = _loads(row.get("motifs_json"), [])
    cats = _loads(row.get("categories_json"), [])
    guide = _loads(row.get("scene_guide_json"), {})
    return {
        "id": row["id"],
        "title": row["title"],
        "topic": row["topic"],
        "promptExtra": row["prompt_extra"],
        "category": row["category"],
        "categories": cats if isinstance(cats, list) and cats else [row["category"]],
        "language": row["language"],
        "shape": row["shape"],
        "designCount": row["design_count"],
        "sceneCount": row["scene_count"],
        "outputSize": row["output_size"],
        "motifs": motifs if isinstance(motifs, list) else [],
        "scenePrompt": row.get("scene_prompt") or "",
        "applyScene": row.get("apply_scene") or "",
        "fig3Spec": row.get("fig3_spec") or DEFAULT_FIG3_SPEC,
        "fig4Spec": row.get("fig4_spec") or DEFAULT_FIG4_SPEC,
        "sceneGuide": guide if isinstance(guide, dict) else {},
        "referenceAssetIds": refs if isinstance(refs, list) else [],
        "styleSummary": row["style_summary"],
        "stage": row["stage"],
        "status": row["status"],
        "error": row["error"],
        "designs": [serialize_design(d, by_design.get(d["id"], [])) for d in d_rows],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def serialize_list_item(row: dict[str, Any]) -> dict[str, Any]:
    cover = fetchone(
        "SELECT COALESCE(NULLIF(asset_id,''), master_asset_id) AS aid FROM label_designs "
        "WHERE job_id=? AND (asset_id!='' OR master_asset_id!='') ORDER BY idx ASC LIMIT 1",
        (row["id"],),
    )
    return {
        "id": row["id"],
        "topic": row["topic"],
        "category": row["category"],
        "designCount": row["design_count"],
        "sceneCount": row["scene_count"],
        "stage": row["stage"],
        "status": row["status"],
        "coverAssetId": (cover or {}).get("aid", "") or "",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }
