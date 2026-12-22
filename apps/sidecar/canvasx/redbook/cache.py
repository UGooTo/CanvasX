"""红绿书缓存工具（复用 generation_cache 表，7 天有效）。"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Any

from ..db import execute, fetchone, new_id, now


def sha(*parts: Any) -> str:
    return hashlib.sha256("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()


def days_ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")


def cache_get(user_sub: str, capability: str, key: str) -> dict[str, Any] | None:
    row = fetchone(
        "SELECT result FROM generation_cache WHERE user_sub=? AND capability=? AND hash=? "
        "AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
        (user_sub, capability, key, days_ago(7)),
    )
    if not row:
        return None
    try:
        val = json.loads(row["result"])
        return val if isinstance(val, dict) else None
    except Exception:
        return None


def cache_put(user_sub: str, capability: str, key: str, result: dict[str, Any]) -> None:
    execute(
        "INSERT INTO generation_cache(id,user_sub,capability,hash,result,created_at) VALUES(?,?,?,?,?,?)",
        (new_id("gc-"), user_sub, capability, key, json.dumps(result, ensure_ascii=False), now()),
    )
