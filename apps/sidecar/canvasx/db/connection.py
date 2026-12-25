"""SQLite(WAL) 连接与初始化。每线程一连接，避免跨线程共享。"""
from __future__ import annotations

import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator

from ..config import SIDECAR_DIR, get_settings

_local = threading.local()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id(prefix: str = "") -> str:
    return prefix + uuid.uuid4().hex


def _conn() -> sqlite3.Connection:
    c = getattr(_local, "conn", None)
    if c is None:
        s = get_settings()
        c = sqlite3.connect(str(s.db_path), timeout=30, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA busy_timeout=30000")
        c.execute("PRAGMA synchronous=NORMAL")
        _local.conn = c
    return c


@contextmanager
def db(commit: bool = True) -> Iterator[sqlite3.Connection]:
    c = _conn()
    try:
        yield c
        if commit:
            c.commit()
    except Exception:
        c.rollback()
        raise


def init_db() -> None:
    """执行 schema 并写入种子数据；禁止在运行时隐式建表。"""
    schema = (SIDECAR_DIR / "canvasx" / "db" / "schema.sql").read_text(encoding="utf-8")
    with db() as c:
        c.executescript(schema)
        # 增量迁移：已有库的 model_catalog 补 category 列（老版本建表时不带该列）
        cols = {r["name"] for r in c.execute("PRAGMA table_info(model_catalog)").fetchall()}
        if "category" not in cols:
            c.execute("ALTER TABLE model_catalog ADD COLUMN category TEXT NOT NULL DEFAULT ''")
        # 增量迁移：label_jobs 补充装饰元素 / 场景要求 / 后台场景理解列
        lcols = {r["name"] for r in c.execute("PRAGMA table_info(label_jobs)").fetchall()}
        for col, ddl in (
            ("motifs_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("categories_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("scene_prompt", "TEXT NOT NULL DEFAULT ''"),
            ("apply_scene", "TEXT NOT NULL DEFAULT ''"),
            ("fig3_spec", "TEXT NOT NULL DEFAULT '48 Pcs ；1.8inch 4.5cm'"),
            ("fig4_spec", "TEXT NOT NULL DEFAULT '96 Pcs ；1.8inch 4.5cm'"),
            ("scene_guide_json", "TEXT NOT NULL DEFAULT '{}'"),
        ):
            if col not in lcols:
                c.execute(f"ALTER TABLE label_jobs ADD COLUMN {col} {ddl}")
        for tbl in ("label_designs", "label_images"):
            tcols = {r["name"] for r in c.execute(f"PRAGMA table_info({tbl})").fetchall()}
            if "usage_json" not in tcols:
                c.execute("ALTER TABLE " + tbl + " ADD COLUMN usage_json TEXT NOT NULL DEFAULT '{}'")
    _seed()


def _seed() -> None:
    from ..domain.ecommerce import PLATFORM_PRESETS, PROMPT_TEMPLATES

    s = get_settings()
    t = now()
    with db() as c:
        c.execute(
            "INSERT OR IGNORE INTO provider_profiles(id,name,base_url,mode,is_locked,is_active,created_at) "
            "VALUES(?,?,?,?,?,?,?)",
            ("platform", "UGooTo AI", s.provider_base_url, "platform",
             1 if s.provider_locked else 0, 1, t),
        )
        for p in PLATFORM_PRESETS:
            c.execute(
                "INSERT OR IGNORE INTO platform_presets"
                "(id,platform,shot_type,width,height,ratio,background,constraints) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (p["id"], p["platform"], p["shot_type"], p["width"], p["height"],
                 p.get("ratio", ""), p.get("background", ""), p.get("constraints", "{}")),
            )
        for tpl in PROMPT_TEMPLATES:
            c.execute(
                "INSERT OR IGNORE INTO prompt_templates"
                "(id,name,category,content,variables,builtin,created_at) VALUES(?,?,?,?,?,?,?)",
                (tpl["id"], tpl["name"], tpl["category"], tpl["content"],
                 tpl["variables"], 1, t),
            )
        # 本地开发身份（生产由 Casdoor 登录写入）
        c.execute(
            "INSERT OR IGNORE INTO users(sub,display_name,email,created_at,last_login_at) "
            "VALUES(?,?,?,?,?)", ("dev|local", "本地开发者", "", t, t),
        )
        c.execute(
            "INSERT OR IGNORE INTO workspaces(id,owner_sub,name,created_at) VALUES(?,?,?,?)",
            ("ws-dev", "dev|local", "默认工作区", t),
        )
        c.execute(
            "INSERT OR IGNORE INTO wallets(user_sub,balance_credits,synced_at,version) "
            "VALUES(?,?,?,?)", ("dev|local", 0.0, t, 0),
        )


def fetchone(sql: str, args: tuple = ()) -> dict | None:
    with db(commit=False) as c:
        r = c.execute(sql, args).fetchone()
        return dict(r) if r else None


def fetchall(sql: str, args: tuple = ()) -> list[dict]:
    with db(commit=False) as c:
        return [dict(r) for r in c.execute(sql, args).fetchall()]


def execute(sql: str, args: tuple = ()) -> int:
    with db() as c:
        cur = c.execute(sql, args)
        return cur.rowcount
