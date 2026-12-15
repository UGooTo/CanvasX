"""cx-plugin/v1 P6 + cx-common 单测：app-bridge 沙箱开关 + 通用包 validate/install/registry。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_p6.py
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

TMP = tempfile.mkdtemp(prefix="canvasx-p6-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"
# 沙箱默认关闭（不设 CANVASX_PLUGIN_SANDBOX）

from canvasx.config import get_settings  # noqa: E402
from canvasx.db import init_db  # noqa: E402
from canvasx.plugins import validate as V  # noqa: E402
from canvasx.main import create_app  # noqa: E402

RES = ROOT / "resources" / "plugins"

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def _files(pid: str) -> dict[str, str]:
    d = RES / pid
    return {f.name: f.read_text(encoding="utf-8") for f in d.iterdir() if f.is_file()}


BRIDGE_SANDBOX = (
    "<html><body><script>"
    "window.addEventListener('message', function(e){"
    "var d=e.data||{};if(d.type!=='plugin:execute')return;"
    "parent.postMessage({type:'plugin:result',payload:{text:'ok'}},'*');"
    "});</script></body></html>"
)


def _bridge_files(sandbox_html: str = BRIDGE_SANDBOX, storage: bool = False) -> dict[str, str]:
    return {
        "cx-plugin.json": json.dumps({
            "format": "cx-plugin/v1", "id": "bridge-demo", "name": "沙箱演示",
            "version": "1.0.0", "minAppVersion": "0.1.16",
            "description": "", "author": "t", "license": "MIT",
            "nodes": ["cx-nodes.json"], "templates": [],
        }, ensure_ascii=False),
        "cx-nodes.json": json.dumps({
            "format": "cx-nodes/v1",
            "nodes": [{
                "type": "bridge-demo.tool", "title": "沙箱工具", "category": "通用",
                "defaultSize": {"width": 360, "height": 320},
                "inputs": [{"id": "text", "title": "输入", "type": "text"}],
                "outputs": [{"id": "out", "title": "结果", "type": "text"}],
                "params": {"type": "object", "properties": {"mode": {"type": "string", "title": "模式", "default": "a"}}, "additionalProperties": False},
                "executor": {"type": "app-bridge", "sandboxHtml": sandbox_html, "outputPort": "out", "storage": storage},
                "operations": [],
            }],
        }, ensure_ascii=False),
    }


def main() -> None:
    init_db()
    app = create_app()

    from fastapi.testclient import TestClient
    with TestClient(app) as client:
        # ── 1) cx-common validate + install + registry ──────────────
        res = V.validate(_files("cx-common"))
        fails = [c["id"] for c in res["checks"] if c["level"] != "pass"]
        _ok("cx-common validate ok", res["ok"] is True, f"fails={fails}")
        _ok("cx-common 2 nodes", len(json.loads(_files("cx-common")["cx-nodes.json"])["nodes"]) == 2)

        r = client.post("/api/plugins/install", json={
            "files": _files("cx-common"), "sha256": res["digest"]["sha256"], "confirm": True,
        })
        _ok("cx-common install", r.status_code == 200 and r.json().get("ok") is True)

        reg = client.get("/api/plugins/registry").json()
        types = [n["type"] for n in reg["nodes"]]
        _ok("registry has cx-common.translate", "cx-common.translate" in types)
        _ok("registry has cx-common.reverse-prompt", "cx-common.reverse-prompt" in types)

        # 通用包两个节点都是 chat 能力，输出 text
        tn = next((n for n in reg["nodes"] if n["type"] == "cx-common.translate"), None)
        rp = next((n for n in reg["nodes"] if n["type"] == "cx-common.reverse-prompt"), None)
        _ok("translate capability=chat", tn is not None and tn["executor"]["capability"] == "chat")
        _ok("reverse-prompt capability=chat", rp is not None and rp["executor"]["capability"] == "chat")
        _ok("translate outputPort=text", tn is not None and tn["executor"]["outputPort"] == "text")

        # ── 2) app-bridge 默认关闭：validate 拒绝 ───────────────────
        res_off = V.validate(_bridge_files())
        _ok("app-bridge 默认拒绝", res_off["ok"] is False)
        sem_fails = [c for c in res_off["checks"] if c["level"] == "fail" and "沙箱" in c["detail"]]
        _ok("app-bridge 拒绝含沙箱提示", len(sem_fails) >= 1)

        # ── 3) app-bridge 无 sandboxHtml：语义错误 ──────────────────
        res_empty = V.validate(_bridge_files(sandbox_html=""))
        _ok("app-bridge 空 sandboxHtml 拒绝", res_empty["ok"] is False)

        # ── 4) 开启沙箱后 app-bridge 放行（cache_clear 重读环境变量）──
        os.environ["CANVASX_PLUGIN_SANDBOX"] = "1"
        get_settings.cache_clear()
        _ok("sandbox 开关已开启", get_settings().plugin_sandbox is True)
        res_on = V.validate(_bridge_files())
        fails_on = [c["id"] for c in res_on["checks"] if c["level"] != "pass"]
        _ok("app-bridge 开启后放行", res_on["ok"] is True, f"fails={fails_on}")

        # 沙箱开启后可安装（install 内部会再次 validate）
        r_on = client.post("/api/plugins/install", json={
            "files": _bridge_files(), "sha256": res_on["digest"]["sha256"], "confirm": True,
        })
        _ok("app-bridge 开启后可安装", r_on.status_code == 200 and r_on.json().get("ok") is True)

        # ── 5) 关闭沙箱后：已安装的 app-bridge 仍可卸载，新装被拒 ──
        os.environ.pop("CANVASX_PLUGIN_SANDBOX", None)
        get_settings.cache_clear()
        _ok("sandbox 开关已关闭", get_settings().plugin_sandbox is False)
        r2 = client.post("/api/plugins/install", json={
            "files": _bridge_files(), "sha256": res_on["digest"]["sha256"], "confirm": True,
        })
        _ok("关闭后重装被拒", r2.json().get("ok") is False)

        # ── 5b) storage 声明：storage=true 的 app-bridge 开启沙箱后放行 ──
        os.environ["CANVASX_PLUGIN_SANDBOX"] = "1"
        get_settings.cache_clear()
        res_st = V.validate(_bridge_files(storage=True))
        _ok("app-bridge storage=true 开启后放行", res_st["ok"] is True,
            f"fails={[c['id'] for c in res_st['checks'] if c['level']!='pass']}")

        # ── 5c) storage 桥后端：plugin_data list 端点 + 增删查 ──
        # bridge-demo 已在第 4 步安装（非 storage 版），补一个 storage 版重新安装以带 storage 标记
        r_st = client.post("/api/plugins/install", json={
            "files": _bridge_files(storage=True), "sha256": res_st["digest"]["sha256"], "confirm": True,
        })
        _ok("storage 版 app-bridge 安装", r_st.status_code == 200 and r_st.json().get("ok") is True)
        # 写两条数据
        client.put("/api/plugins/bridge-demo/data/k1", json={"value": "v1"})
        client.put("/api/plugins/bridge-demo/data/k2", json={"value": "v2"})
        r_list = client.get("/api/plugins/bridge-demo/data")
        _ok("storage list 返回 2 键", r_list.status_code == 200 and len(r_list.json()["items"]) == 2)
        keys = [i["key"] for i in r_list.json()["items"]]
        _ok("storage list 键排序", keys == ["k1", "k2"], f"keys={keys}")
        r_get = client.get("/api/plugins/bridge-demo/data/k1")
        _ok("storage get k1", r_get.status_code == 200 and r_get.json()["value"] == "v1")
        client.delete("/api/plugins/bridge-demo/data/k1")
        r_list2 = client.get("/api/plugins/bridge-demo/data")
        _ok("storage delete 后剩 1 键", len(r_list2.json()["items"]) == 1)
        os.environ.pop("CANVASX_PLUGIN_SANDBOX", None)
        get_settings.cache_clear()

        # ── 6) 卸载 cx-common 与 bridge-demo ─────────────────────────
        r = client.post("/api/plugins/cx-common/uninstall", json={"purgeData": True})
        _ok("uninstall cx-common", r.status_code == 200)
        r = client.post("/api/plugins/bridge-demo/uninstall", json={"purgeData": True})
        _ok("uninstall bridge-demo", r.status_code == 200)
        reg = client.get("/api/plugins/registry").json()
        _ok("registry empty after purge", reg["nodes"] == [] and reg["templates"] == [])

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
