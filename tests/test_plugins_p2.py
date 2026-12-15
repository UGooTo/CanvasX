"""cx-plugin/v1 注册表（P2）单测：快照合并 / rev 失效 / 启停影响 / 端点冒烟。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_p2.py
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

TMP = tempfile.mkdtemp(prefix="canvasx-registry-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db  # noqa: E402
from canvasx.plugins import registry, store, validate as V  # noqa: E402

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

    # 空注册表
    s0 = registry.snapshot()
    _ok("empty snapshot", s0["rev"] == 0 and s0["nodes"] == [] and s0["templates"] == [])

    # 安装 → 快照含节点 + 模板，rev 递增
    store.install(files, sha, True, "dev|local")
    s1 = registry.snapshot()
    _ok("snapshot has node", s1["rev"] > s0["rev"] and len(s1["nodes"]) == 1)
    _ok("snapshot node type", s1["nodes"][0]["type"] == "sticker-kit.design-gen")
    _ok("snapshot node _pluginId", s1["nodes"][0]["_pluginId"] == pid)
    _ok("snapshot has template", len(s1["templates"]) == 1 and s1["templates"][0]["id"] == "sticker-flow")

    # 缓存命中：rev 不变时不重建
    s1b = registry.snapshot()
    _ok("cache hit same rev", s1b["rev"] == s1["rev"])

    # 停用 → 节点/模板从快照消失
    store.set_enabled(pid, False, "dev|local")
    s2 = registry.snapshot()
    _ok("disable hides nodes", s2["rev"] > s1["rev"] and s2["nodes"] == [] and s2["templates"] == [])

    # 启用 → 恢复
    store.set_enabled(pid, True, "dev|local")
    s3 = registry.snapshot()
    _ok("re-enable restores", len(s3["nodes"]) == 1 and len(s3["templates"]) == 1)

    # 卸载（保留数据）→ missing 不进快照
    store.uninstall(pid, False, "dev|local")
    s4 = registry.snapshot()
    _ok("uninstall removes from snapshot", s4["nodes"] == [] and s4["templates"] == [])

    # 端点冒烟：GET /plugins/registry 返回快照 + ETag
    from fastapi.testclient import TestClient
    from canvasx.main import create_app
    app = create_app()
    with TestClient(app) as client:
        r = client.get("/api/plugins/registry")
        _ok("registry endpoint 200", r.status_code == 200)
        body = r.json()
        _ok("registry endpoint shape", "rev" in body and "nodes" in body and "templates" in body)
        etag = r.headers.get("ETag", "")
        _ok("registry endpoint etag", etag.startswith('W/"plugins-'))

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
