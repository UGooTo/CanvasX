"""cx-plugin/v1 注册表：enabled 插件的节点 + 模板合并快照（内存缓存 + rev）。

- `snapshot()` 从 SQLite 读取 enabled 插件，返回 {rev, nodes, templates, plugins}。
- `bump()` 在 store 增删改后调用，使缓存失效（rev 自增），下次 snapshot 重建。
- 供 `/plugins/registry` 端点做 ETag / 304，前端 specOf() 合并内置 + 插件节点。
"""
from __future__ import annotations

import json
import threading

from ..db import fetchall

_lock = threading.Lock()
_rev = 0
_cache: dict | None = None


def bump() -> None:
    """store 安装/启停/卸载/回滚后调用，失效缓存。"""
    global _rev
    with _lock:
        _rev += 1


def _build() -> dict:
    rows = fetchall(
        "SELECT id,name,version FROM plugins WHERE enabled=1 AND status='active' ORDER BY id")
    pid_set = [r["id"] for r in rows]

    node_rows: list[dict] = []
    tpl_rows: list[dict] = []
    if pid_set:
        marks = ",".join("?" for _ in pid_set)
        node_rows = fetchall(
            f"SELECT plugin_id,type,definition FROM plugin_nodes "
            f"WHERE plugin_id IN ({marks}) ORDER BY plugin_id, ord",
            tuple(pid_set))
        tpl_rows = fetchall(
            f"SELECT plugin_id,tid,definition FROM plugin_templates "
            f"WHERE plugin_id IN ({marks}) ORDER BY plugin_id, tid",
            tuple(pid_set))

    nodes: list[dict] = []
    for r in node_rows:
        try:
            nd = json.loads(r["definition"])
        except Exception:  # noqa: BLE001
            continue
        nd["_pluginId"] = r["plugin_id"]
        nodes.append(nd)

    templates: list[dict] = []
    for r in tpl_rows:
        try:
            tp = json.loads(r["definition"])
        except Exception:  # noqa: BLE001
            continue
        tp["_pluginId"] = r["plugin_id"]
        templates.append(tp)

    return {
        "nodes": nodes,
        "templates": templates,
        "plugins": [{"id": r["id"], "name": r["name"], "version": r["version"]} for r in rows],
    }


def snapshot() -> dict:
    """返回带 rev 的合并快照；缓存命中直接返回（rev 一致）。"""
    global _cache
    with _lock:
        if _cache is not None and _cache["rev"] == _rev:
            return _cache
        data = _build()
        _cache = {"rev": _rev, **data}
        return _cache
