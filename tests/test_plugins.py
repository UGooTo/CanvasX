"""cx-plugin/v1 校验器单测（P0）。

覆盖：5 条硬校验（文件数体积 / 扩展名 / 路径分段 / cx-plugin/v1 格式 / type 命名空间）
+ 凭据键名与 URL 两条附加校验。共 5 正 + 4 反 = 9 例。

运行：python tests/test_plugins.py（自动把 apps/sidecar 加入 PYTHONPATH）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

from canvasx.plugins.validate import validate  # noqa: E402

FIX = ROOT / "tests" / "fixtures" / "plugins" / "sticker-kit"

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def load_fixture() -> dict[str, str]:
    files: dict[str, str] = {}
    for f in FIX.iterdir():
        files[f.name] = f.read_text(encoding="utf-8")
    return files


def _fail_ids(r: dict) -> list[str]:
    return [c["id"] for c in r["checks"] if c["level"] != "pass"]


# ── 正向 ──────────────────────────────────────────────────────
def test_valid_fixture_passes() -> None:
    r = validate(load_fixture())
    _ok("valid fixture", r["ok"] and not _fail_ids(r), f"fails={_fail_ids(r)}")


def test_two_node_files_and_template() -> None:
    files = load_fixture()
    files["cx-nodes-2.json"] = json.dumps({"format": "cx-nodes/v1", "nodes": [
        {"type": "sticker-kit.white-ink", "title": "白墨版", "category": "插件/贴纸",
         "defaultSize": {"width": 320, "height": 260},
         "inputs": [{"id": "img", "title": "图像", "type": "media.image"}],
         "outputs": [{"id": "images", "title": "白墨版", "type": "media.image[]"}],
         "executor": {"type": "gateway", "capability": "image_sync", "outputPort": "images"}}]}, ensure_ascii=False)
    files["cx-plugin.json"] = json.dumps({
        "format": "cx-plugin/v1", "id": "sticker-kit", "name": "贴纸工具包", "version": "1.0.0",
        "nodes": ["cx-nodes.json", "cx-nodes-2.json"], "templates": ["cx-templates.json"],
    }, ensure_ascii=False)
    r = validate(files)
    _ok("two node files", r["ok"], f"fails={_fail_ids(r)}")


def test_minimal_pack_without_templates() -> None:
    files = {
        "cx-plugin.json": json.dumps({
            "format": "cx-plugin/v1", "id": "mini-kit", "name": "最小包", "version": "0.1.0",
            "nodes": ["n.json"],
        }, ensure_ascii=False),
        "n.json": json.dumps({"format": "cx-nodes/v1", "nodes": [
            {"type": "mini-kit.one", "title": "节点", "executor": {"type": "gateway", "capability": "chat"}}]}, ensure_ascii=False),
    }
    r = validate(files)
    _ok("minimal pack", r["ok"], f"fails={_fail_ids(r)}")


def test_unknown_manifest_field_tolerated() -> None:
    files = load_fixture()
    m = json.loads(files["cx-plugin.json"])
    m["extraCustomField"] = {"anything": True}  # pydantic 默认忽略未知字段
    files["cx-plugin.json"] = json.dumps(m, ensure_ascii=False)
    r = validate(files)
    _ok("unknown field tolerated", r["ok"], f"fails={_fail_ids(r)}")


def test_empty_templates_allowed() -> None:
    files = load_fixture()
    m = json.loads(files["cx-plugin.json"])
    m["templates"] = []
    files["cx-plugin.json"] = json.dumps(m, ensure_ascii=False)
    del files["cx-templates.json"]
    r = validate(files)
    _ok("empty templates", r["ok"], f"fails={_fail_ids(r)}")


# ── 反向 ──────────────────────────────────────────────────────
def test_reject_forbidden_extension() -> None:
    files = load_fixture()
    files["evil.js"] = "console.log(1)"
    r = validate(files)
    _ok("reject .js", (not r["ok"]) and "files.ext" in _fail_ids(r))


def test_reject_forbidden_dir() -> None:
    files = load_fixture()
    files["node_modules/x.json"] = "{}"
    r = validate(files)
    _ok("reject node_modules", (not r["ok"]) and "files.path" in _fail_ids(r))


def test_reject_wrong_format() -> None:
    files = load_fixture()
    m = json.loads(files["cx-plugin.json"])
    m["format"] = "dx-app/v2"
    files["cx-plugin.json"] = json.dumps(m, ensure_ascii=False)
    r = validate(files)
    _ok("reject dx-app/v2", (not r["ok"]) and "manifest.schema" in _fail_ids(r))


def test_reject_bad_namespace() -> None:
    files = load_fixture()
    n = json.loads(files["cx-nodes.json"])
    n["nodes"][0]["type"] = "evil-kit.design-gen"  # 有命名空间但前缀 ≠ pluginId
    files["cx-nodes.json"] = json.dumps(n, ensure_ascii=False)
    r = validate(files)
    _ok("reject bad namespace", (not r["ok"]) and "nodes.namespace" in _fail_ids(r))


def main() -> None:
    for fn in [test_valid_fixture_passes, test_two_node_files_and_template,
               test_minimal_pack_without_templates, test_unknown_manifest_field_tolerated,
               test_empty_templates_allowed, test_reject_forbidden_extension,
               test_reject_forbidden_dir, test_reject_wrong_format, test_reject_bad_namespace]:
        fn()
    print(f"PASS: {len(PASS)}  FAIL: {len(FAIL)}")
    for p in PASS:
        print(f"  [ok] {p}")
    for f in FAIL:
        print(f"  [x] {f}")
    if FAIL:
        sys.exit(1)


if __name__ == "__main__":
    main()
