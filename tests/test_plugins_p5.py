"""cx-plugin/v1 电商插件包（P5）单测：内置三包 validate / install / registry / 模板连线 / 卸载。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_p5.py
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

TMP = tempfile.mkdtemp(prefix="canvasx-p5-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from canvasx.db import init_db  # noqa: E402
from canvasx.plugins import registry, validate as V  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PACKS = ["sticker-kit", "gear-kit", "apparel-kit"]
RES = ROOT / "resources" / "plugins"

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _files(pid: str) -> dict[str, str]:
    d = RES / pid
    return {f.name: f.read_text(encoding="utf-8") for f in d.iterdir() if f.is_file()}


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        # 1) builtin 清单：电商三包齐全（cx-common 通用包由 P6 测试单独覆盖），且都 validate 通过
        r = client.get("/api/plugins/builtin")
        _ok("builtin 200", r.status_code == 200)
        packs = [p for p in r.json()["packs"] if p["id"] in PACKS]
        ids = [p["id"] for p in packs]
        _ok("builtin has 3 ecom packs", set(ids) == set(PACKS), f"ids={ids}")
        for p in packs:
            _ok(f"builtin {p['id']} validate ok", p["ok"] is True, f"fails={[c['id'] for c in p['checks'] if c['level']!='pass']}")
            _ok(f"builtin {p['id']} 5 nodes", p["nodeCount"] == 5, f"n={p['nodeCount']}")
            _ok(f"builtin {p['id']} 1 template", p["templateCount"] == 1, f"t={p['templateCount']}")

        # 2) 逐包 install-builtin → registry 出现 5 节点 + 1 模板
        all_types: set[str] = set()
        for pid in PACKS:
            r = client.post(f"/api/plugins/install-builtin/{pid}", json={"confirm": True})
            _ok(f"install {pid}", r.status_code == 200 and r.json().get("ok") is True)
        r = client.get("/api/plugins/registry")
        reg = r.json()
        types = [n["type"] for n in reg["nodes"]]
        for pid in PACKS:
            for name in ["design-gen", "dieline", "white-ink", "imposition", "diecut-preview"] if pid == "sticker-kit" else \
                         ["white-bg", "scene", "copy", "multisize", "upscale"] if pid == "gear-kit" else \
                         ["on-model", "flatlay", "sku-batch", "multi-angle", "detail-layout"]:
                t = f"{pid}.{name}"
                _ok(f"registry has {t}", t in types)
                all_types.add(t)
        _ok("registry 15 nodes", len(types) == 15, f"n={len(types)}")
        _ok("registry 3 templates", len(reg["templates"]) == 3, f"t={len(reg['templates'])}")

        # 3) 模板连线端口：sticker-flow（2 节点）/ gear-listing / apparel-detail（各 3 节点）
        for pid, tpl_id, node_n, edge_n in [
            ("sticker-kit", "sticker-flow", 2, 1),
            ("gear-kit", "gear-listing", 3, 2),
            ("apparel-kit", "apparel-detail", 3, 2),
        ]:
            tpl = next((t for t in reg["templates"] if t["id"] == tpl_id), None)
            _ok(f"template {tpl_id} exists", tpl is not None)
            if tpl:
                _ok(f"template {tpl_id} edges", len(tpl["edges"]) == edge_n, f"e={len(tpl['edges'])}")
                _ok(f"template {tpl_id} nodes", len(tpl["nodes"]) == node_n, f"n={len(tpl['nodes'])}")

        # 4) 卸载三包（purge）→ registry 清空
        for pid in PACKS:
            r = client.post(f"/api/plugins/{pid}/uninstall", json={"purgeData": True})
            _ok(f"uninstall {pid}", r.status_code == 200)
        r = client.get("/api/plugins/registry")
        _ok("registry empty after purge", r.json()["nodes"] == [] and r.json()["templates"] == [])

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
