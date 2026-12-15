"""cx-plugin/v1 存储层生命周期单测（安装/启停/卸载/墓碑/数据隔离/回滚）。

用临时 CANVASX_DATA_DIR，不碰真实数据。运行：
apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_store.py
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-plugin-test-")
os.environ["CANVASX_DATA_DIR"] = TMP

from canvasx.db import fetchall, fetchone, init_db  # noqa: E402
from canvasx.plugins import store, validate as V  # noqa: E402

FIX = ROOT / "tests" / "fixtures" / "plugins" / "sticker-kit"

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _files() -> dict[str, str]:
    return {f.name: f.read_text(encoding="utf-8") for f in FIX.iterdir()}


def main() -> None:
    init_db()
    files = _files()
    sha = V.validate(files)["digest"]["sha256"]
    pid = "sticker-kit"

    # 未确认 / 摘要不符拒绝
    try:
        store.install(files, sha, False, "dev|local")
        _ok("install requires confirm", False)
    except store.PluginError:
        _ok("install requires confirm", True)
    try:
        store.install(files, "deadbeef", True, "dev|local")
        _ok("install rejects bad sha", False)
    except store.PluginError:
        _ok("install rejects bad sha", True)

    # 正常安装
    r = store.install(files, sha, True, "dev|local")
    _ok("install ok", r["ok"] is True, str(r)[:120])
    row = fetchone("SELECT status,enabled FROM plugins WHERE id=?", (pid,))
    _ok("installed active+enabled", row and row["status"] == "active" and row["enabled"] == 1)
    _ok("node rows", len(fetchall("SELECT 1 FROM plugin_nodes WHERE plugin_id=?", (pid,))) == 1)
    _ok("template rows", len(fetchall("SELECT 1 FROM plugin_templates WHERE plugin_id=?", (pid,))) == 1)
    _ok("version history", len(fetchall("SELECT 1 FROM plugin_versions WHERE plugin_id=?", (pid,))) == 1)

    # 数据隔离：两个用户各写各的
    store.data_set(pid, "k", "user-a", "u1")
    store.data_set(pid, "k", "user-b", "u2")
    _ok("data isolation", store.data_get(pid, "k", "u1")["value"] == "user-a"
        and store.data_get(pid, "k", "u2")["value"] == "user-b")

    # 停用 → 启用
    store.set_enabled(pid, False, "dev|local")
    _ok("disable", fetchone("SELECT enabled FROM plugins WHERE id=?", (pid,))["enabled"] == 0)
    store.set_enabled(pid, True, "dev|local")
    _ok("re-enable", fetchone("SELECT enabled FROM plugins WHERE id=?", (pid,))["enabled"] == 1)

    # 卸载（保留数据）→ missing 墓碑 + 数据仍在
    store.uninstall(pid, False, "dev|local")
    row = fetchone("SELECT status,enabled,error FROM plugins WHERE id=?", (pid,))
    _ok("uninstall tombstone", row and row["status"] == "missing" and row["enabled"] == 0)
    _ok("data kept after uninstall", store.data_get(pid, "k", "u1")["value"] == "user-a")

    # 重装恢复 + 回滚
    store.install(files, sha, True, "dev|local")
    _ok("reinstall", fetchone("SELECT status FROM plugins WHERE id=?", (pid,))["status"] == "active")
    store.rollback(pid, "1.0.0", "dev|local")
    _ok("rollback", fetchone("SELECT version FROM plugins WHERE id=?", (pid,))["version"] == "1.0.0")

    # 彻底清除（purge）→ 插件行 + 数据 + 版本历史全删
    store.uninstall(pid, True, "dev|local")
    _ok("purge row", fetchone("SELECT 1 FROM plugins WHERE id=?", (pid,)) is None)
    _ok("purge versions", len(fetchall("SELECT 1 FROM plugin_versions WHERE plugin_id=?", (pid,))) == 0)
    _ok("purge data", len(fetchall("SELECT 1 FROM plugin_data WHERE plugin_id=?", (pid,))) == 0)

    print(f"PASS: {len(PASS)}  FAIL: {len(FAIL)}")
    for p in PASS:
        print(f"  [ok] {p}")
    for f in FAIL:
        print(f"  [x] {f}")
    shutil.rmtree(TMP, ignore_errors=True)
    if FAIL:
        sys.exit(1)


if __name__ == "__main__":
    main()
