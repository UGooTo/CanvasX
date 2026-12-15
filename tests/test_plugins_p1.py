"""cx-plugin/v1 校验器 P1 单测（params / 模板 / 端口 / 占位符 / 执行器 / 操作）。

运行：apps/sidecar/.venv/Scripts/python.exe tests/test_plugins_p1.py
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


def _fail_ids(r: dict) -> list[str]:
    return [c["id"] for c in r["checks"] if c["level"] != "pass"]


def load_fixture() -> dict[str, str]:
    return {f.name: f.read_text(encoding="utf-8") for f in FIX.iterdir()}


def _with_node(files: dict, mutate) -> dict:
    n = json.loads(files["cx-nodes.json"])
    mutate(n["nodes"][0])
    files["cx-nodes.json"] = json.dumps(n, ensure_ascii=False)
    return files


def _with_template(files: dict, mutate) -> dict:
    t = json.loads(files["cx-templates.json"])
    mutate(t["templates"][0])
    files["cx-templates.json"] = json.dumps(t, ensure_ascii=False)
    return files


# ── 正向 ──────────────────────────────────────────────────────
def test_valid_template_with_edge() -> None:
    files = load_fixture()
    files["cx-nodes-2.json"] = json.dumps({"format": "cx-nodes/v1", "nodes": [
        {"type": "sticker-kit.white-ink", "title": "白墨版",
         "inputs": [{"id": "imgs", "title": "图", "type": "media.image[]", "multiple": True}],
         "outputs": [{"id": "images", "title": "白墨版", "type": "media.image[]"}],
         "executor": {"type": "gateway", "capability": "image_sync", "outputPort": "images"}}]}, ensure_ascii=False)
    m = json.loads(files["cx-plugin.json"])
    m["nodes"] = ["cx-nodes.json", "cx-nodes-2.json"]
    files["cx-plugin.json"] = json.dumps(m, ensure_ascii=False)
    files = _with_template(files, lambda t: t.update({
        "nodes": [
            {"ref": "n1", "nodeType": "sticker-kit.design-gen", "x": 0, "y": 0},
            {"ref": "n2", "nodeType": "sticker-kit.white-ink", "x": 300, "y": 0},
        ],
        "edges": [{"from": "n1", "to": "n2", "fromPort": "images", "toPort": "imgs"}],
    }))
    r = validate(files)
    _ok("valid template edge", r["ok"], f"fails={_fail_ids(r)}")


# ── 反向 ──────────────────────────────────────────────────────
def test_reject_params_ref() -> None:
    files = _with_node(load_fixture(), lambda n: n.update({"params": {
        "type": "object", "properties": {"x": {"$ref": "#/defs/x"}},
        "required": ["x"], "additionalProperties": False,
    }}))
    r = validate(files)
    _ok("reject params $ref", (not r["ok"]) and "nodes.semantic" in _fail_ids(r))


def test_reject_unknown_placeholder() -> None:
    files = load_fixture()
    n = json.loads(files["cx-nodes.json"])
    n["nodes"][0]["executor"]["promptTemplate"] = "{{text}} {{params.not_exist}}"
    files["cx-nodes.json"] = json.dumps(n, ensure_ascii=False)
    r = validate(files)
    _ok("reject unknown placeholder", (not r["ok"]) and "nodes.semantic" in _fail_ids(r))


def test_reject_executor_output_mismatch() -> None:
    files = load_fixture()
    n = json.loads(files["cx-nodes.json"])
    n["nodes"][0]["executor"]["capability"] = "chat"  # chat 期望 text 输出
    files["cx-nodes.json"] = json.dumps(n, ensure_ascii=False)
    r = validate(files)
    _ok("reject executor output mismatch", (not r["ok"]) and "nodes.semantic" in _fail_ids(r))


def test_reject_paid_never() -> None:
    files = load_fixture()
    n = json.loads(files["cx-nodes.json"])
    n["nodes"][0]["operations"][0]["confirmation"] = "never"  # sideEffect=paid
    files["cx-nodes.json"] = json.dumps(n, ensure_ascii=False)
    r = validate(files)
    _ok("reject paid+never", (not r["ok"]) and "nodes.semantic" in _fail_ids(r))


def test_reject_template_unknown_node() -> None:
    files = _with_template(load_fixture(), lambda t: t["nodes"][0].update({"nodeType": "ghost-kit.x"}))
    r = validate(files)
    _ok("reject template unknown node", (not r["ok"]) and "templates.semantic" in _fail_ids(r))


def test_reject_template_dangling_edge() -> None:
    files = _with_template(load_fixture(), lambda t: t.update({
        "edges": [{"from": "n9", "to": "n1", "fromPort": "x", "toPort": "y"}],
    }))
    r = validate(files)
    _ok("reject dangling edge", (not r["ok"]) and "templates.semantic" in _fail_ids(r))


def test_reject_template_port_mismatch() -> None:
    # 设计稿 images(media.image[]) → 图片生成 text 输入，类型不兼容
    files = _with_template(load_fixture(), lambda t: t.update({
        "nodes": [
            {"ref": "n1", "nodeType": "sticker-kit.design-gen", "x": 0, "y": 0},
            {"ref": "n2", "nodeType": "image-generator", "x": 300, "y": 0},
        ],
        "edges": [{"from": "n1", "to": "n2", "fromPort": "images", "toPort": "text"}],
    }))
    r = validate(files)
    _ok("reject port mismatch", (not r["ok"]) and "templates.semantic" in _fail_ids(r))


def main() -> None:
    for fn in [test_valid_template_with_edge, test_reject_params_ref, test_reject_unknown_placeholder,
               test_reject_executor_output_mismatch, test_reject_paid_never,
               test_reject_template_unknown_node, test_reject_template_dangling_edge,
               test_reject_template_port_mismatch]:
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
