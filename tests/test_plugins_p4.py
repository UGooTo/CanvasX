"""cx-plugin/v1 开发者中心（P4）单测：scaffold / bundle 端点。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_p4.py
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

TMP = tempfile.mkdtemp(prefix="canvasx-dev-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        # docs 端点返回 guide/starterFiles/limits，appVersion 与 config 一致
        r = client.get("/api/plugins/dev/docs")
        _ok("dev docs 200", r.status_code == 200)
        body = r.json()
        _ok("dev docs shape", "guide" in body and "starterFiles" in body and "limits" in body)
        from canvasx.config import APP_VERSION
        _ok("dev docs appVersion", body["limits"]["appVersion"] == APP_VERSION)

        # scaffold：表单输入 → 三件套 JSON + validate 通过
        payload = {
            "pluginId": "dev-kit",
            "name": "开发样例",
            "description": "P4 表单向导样例",
            "author": "CanvasX",
            "category": "插件/通用",
            "nodes": [
                {"name": "gen", "title": "生成", "capability": "image_sync", "promptTemplate": "{{text}}"}
            ],
        }
        r = client.post("/api/plugins/dev/scaffold", json=payload)
        _ok("scaffold 200", r.status_code == 200)
        sc = r.json()
        _ok("scaffold files 3 件套", set(sc["files"]) == {"cx-plugin.json", "cx-nodes.json", "cx-templates.json"})
        _ok("scaffold validate ok", sc["ok"] is True, f"checks={sc.get('checks')}")
        _ok("scaffold digest", sc["digest"]["sha256"])

        # scaffold 产物的 type 命名空间正确
        import json
        nodes = json.loads(sc["files"]["cx-nodes.json"])
        _ok("scaffold type namespace", nodes["nodes"][0]["type"] == "dev-kit.gen")

        # 非法 pluginId（无命名空间下 name 会生成非法 type）→ validate 不 ok
        bad = dict(payload, pluginId="DEV-KIT")
        r = client.post("/api/plugins/dev/scaffold", json=bad)
        _ok("scaffold bad id not ok", r.status_code == 200 and r.json()["ok"] is False)

        # bundle：导出单个 JSON 包（复用 scaffold 产物）
        r = client.post("/api/plugins/dev/bundle", json={"files": sc["files"]})
        _ok("bundle 200", r.status_code == 200)
        b = r.json()
        _ok("bundle ok", b["ok"] is True)
        _ok("bundle echoes files", set(b["bundle"]) == {"cx-plugin.json", "cx-nodes.json", "cx-templates.json"})

        # install（确认 + 摘要）→ 插件进入列表 + registry
        r = client.post("/api/plugins/install", json={
            "files": sc["files"], "sha256": sc["digest"]["sha256"], "confirm": True})
        _ok("install 200", r.status_code == 200 and r.json().get("ok") is True)
        r = client.get("/api/plugins")
        ids = [p["id"] for p in r.json()["plugins"]]
        _ok("install appears in list", "dev-kit" in ids)
        r = client.get("/api/plugins/registry")
        types = [n["type"] for n in r.json()["nodes"]]
        _ok("registry has scaffolded node", "dev-kit.gen" in types)

        # 卸载（purge）清理
        r = client.post("/api/plugins/dev-kit/uninstall", json={"purgeData": True})
        _ok("uninstall purge ok", r.status_code == 200)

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
