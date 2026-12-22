"""红绿书会话/页面/事件 SQLite 存取（docs/15 · P1）。

DB 列使用 snake_case；对外 API 序列化为 camelCase（与 docs/15 契约一致）。
"""
from __future__ import annotations

import json
from typing import Any

from ..db import db, execute, fetchall, fetchone, new_id, now
from .models import OutlinePage


def _loads(raw: str | None, default: Any) -> Any:
    try:
        val = json.loads(raw or "")
        return val if val is not None else default
    except Exception:
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def create_session(user_sub: str, topic: str, style_preset: str, page_count: int,
                   reference_asset_ids: list[str]) -> dict[str, Any]:
    sid = new_id("rb-")
    t = now()
    execute(
        "INSERT INTO redbook_sessions"
        "(id,user_sub,topic,style_preset,page_count,stage,status,outline_json,style_bible_json,"
        "content_json,reference_asset_ids_json,prompt_version,error,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (sid, user_sub, topic, style_preset, page_count, "planning", "running",
         "{}", "{}", "{}", _dumps(reference_asset_ids), "v1", "", t, t),
    )
    row = get_session_row(sid)
    assert row is not None
    return row


def get_session_row(sid: str, user_sub: str | None = None) -> dict[str, Any] | None:
    if user_sub is None:
        return fetchone("SELECT * FROM redbook_sessions WHERE id=?", (sid,))
    return fetchone("SELECT * FROM redbook_sessions WHERE id=? AND user_sub=?", (sid, user_sub))


def list_sessions(user_sub: str, limit: int = 20, offset: int = 0) -> tuple[list[dict[str, Any]], int]:
    total = fetchone("SELECT COUNT(*) AS n FROM redbook_sessions WHERE user_sub=?", (user_sub,))["n"]
    rows = fetchall(
        "SELECT * FROM redbook_sessions WHERE user_sub=? ORDER BY updated_at DESC LIMIT ? OFFSET ?",
        (user_sub, limit, offset),
    )
    return rows, int(total)


def patch_session(sid: str, user_sub: str, *, topic: str | None = None,
                  style_preset: str | None = None, page_count: int | None = None,
                  stage: str | None = None, status: str | None = None,
                  outline: dict[str, Any] | None = None, style_bible: dict[str, Any] | None = None,
                  content: dict[str, Any] | None = None,
                  reference_asset_ids: list[str] | None = None,
                  error: str | None = None, prompt_version: str | None = None) -> dict[str, Any] | None:
    sets: list[str] = []
    args: list[Any] = []
    if topic is not None:
        sets.append("topic=?"); args.append(topic)
    if style_preset is not None:
        sets.append("style_preset=?"); args.append(style_preset)
    if page_count is not None:
        sets.append("page_count=?"); args.append(page_count)
    if stage is not None:
        sets.append("stage=?"); args.append(stage)
    if status is not None:
        sets.append("status=?"); args.append(status)
    if outline is not None:
        sets.append("outline_json=?"); args.append(_dumps(outline))
    if style_bible is not None:
        sets.append("style_bible_json=?"); args.append(_dumps(style_bible))
    if content is not None:
        sets.append("content_json=?"); args.append(_dumps(content))
    if reference_asset_ids is not None:
        sets.append("reference_asset_ids_json=?"); args.append(_dumps(reference_asset_ids))
    if error is not None:
        sets.append("error=?"); args.append(error)
    if prompt_version is not None:
        sets.append("prompt_version=?"); args.append(prompt_version)
    if sets:
        sets.append("updated_at=?"); args.append(now())
        execute(f"UPDATE redbook_sessions SET {', '.join(sets)} WHERE id=? AND user_sub=?",
                (*args, sid, user_sub))
    return get_session_row(sid, user_sub)


def delete_session(sid: str, user_sub: str) -> bool:
    row = get_session_row(sid, user_sub)
    if not row:
        return False
    with db() as c:
        c.execute("DELETE FROM redbook_events WHERE session_id=?", (sid,))
        c.execute("DELETE FROM redbook_pages WHERE session_id=?", (sid,))
        c.execute("DELETE FROM redbook_sessions WHERE id=? AND user_sub=?", (sid, user_sub))
    return True


def replace_pages(sid: str, pages: list[OutlinePage]) -> None:
    t = now()
    with db() as c:
        c.execute("DELETE FROM redbook_pages WHERE session_id=?", (sid,))
        for p in pages:
            c.execute(
                "INSERT INTO redbook_pages"
                "(session_id,idx,type,title,subtitle,content,visual,status,asset_id,error,attempts,qa_json,model,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (sid, p.idx, p.type, p.title, p.subtitle, p.content, p.visual,
                 "pending", "", "", 0, "{}", "", t),
            )


def list_pages(sid: str) -> list[dict[str, Any]]:
    return fetchall("SELECT * FROM redbook_pages WHERE session_id=? ORDER BY idx ASC", (sid,))


def update_page(sid: str, idx: int, **fields: Any) -> None:
    allowed = {"type", "title", "subtitle", "content", "visual", "status",
               "asset_id", "error", "attempts", "qa_json", "model"}
    sets: list[str] = []
    args: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        if k == "qa_json" and not isinstance(v, str):
            v = _dumps(v)
        sets.append(f"{k}=?")
        args.append(v)
    if not sets:
        return
    sets.append("updated_at=?")
    args.append(now())
    execute(f"UPDATE redbook_pages SET {', '.join(sets)} WHERE session_id=? AND idx=?",
            (*args, sid, idx))


def add_event(sid: str, event: str, data: dict[str, Any] | None = None, idx: int = -1) -> None:
    execute(
        "INSERT INTO redbook_events(id,session_id,idx,event,data_json,created_at) VALUES(?,?,?,?,?,?)",
        (new_id("rbe-"), sid, idx, event, _dumps(data or {}), now()),
    )


def list_events(sid: str, limit: int = 200) -> list[dict[str, Any]]:
    rows = fetchall(
        "SELECT * FROM redbook_events WHERE session_id=? ORDER BY created_at ASC, rowid ASC LIMIT ?",
        (sid, limit),
    )
    return [
        {
            "id": r["id"],
            "idx": r["idx"],
            "event": r["event"],
            "data": _loads(r["data_json"], {}),
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


def serialize_page(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "idx": row["idx"],
        "type": row["type"],
        "title": row["title"],
        "subtitle": row["subtitle"],
        "content": row["content"],
        "visual": row["visual"],
        "status": row["status"],
        "assetId": row["asset_id"],
        "error": row["error"],
        "attempts": row["attempts"],
        "qa": _loads(row["qa_json"], {}) or None,
        "model": row["model"],
        "updatedAt": row["updated_at"],
    }


def serialize_session(row: dict[str, Any], pages: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    pages = list_pages(row["id"]) if pages is None else pages
    outline = _loads(row["outline_json"], {})
    if not isinstance(outline, dict) or not outline:
        outline = {"title": "", "subtitle": "", "keywords": [], "pages": []}
    style_bible = _loads(row["style_bible_json"], {})
    content = _loads(row["content_json"], {})
    refs = _loads(row["reference_asset_ids_json"], [])
    return {
        "id": row["id"],
        "topic": row["topic"],
        "stylePreset": row["style_preset"],
        "pageCount": row["page_count"],
        "stage": row["stage"],
        "status": row["status"],
        "outline": outline,
        "styleBible": style_bible or None,
        "content": content or None,
        "referenceAssetIds": refs if isinstance(refs, list) else [],
        "pages": [serialize_page(p) for p in pages],
        "error": row["error"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def serialize_list_item(row: dict[str, Any]) -> dict[str, Any]:
    cover = fetchone(
        "SELECT asset_id FROM redbook_pages WHERE session_id=? AND type='cover' AND asset_id != '' LIMIT 1",
        (row["id"],),
    )
    if not cover:
        cover = fetchone(
            "SELECT asset_id FROM redbook_pages WHERE session_id=? AND asset_id != '' ORDER BY idx ASC LIMIT 1",
            (row["id"],),
        )
    return {
        "id": row["id"],
        "topic": row["topic"],
        "stylePreset": row["style_preset"],
        "pageCount": row["page_count"],
        "stage": row["stage"],
        "status": row["status"],
        "coverAssetId": (cover or {}).get("asset_id", ""),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }
