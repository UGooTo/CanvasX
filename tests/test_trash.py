"""回收站多选/全部清理与健康版本自测。"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))
TMP = tempfile.mkdtemp(prefix="canvasx-trash-test-")
os.environ["CANVASX_DATA_DIR"] = TMP
os.environ["CANVASX_DEV_MODE"] = "1"

from fastapi.testclient import TestClient  # noqa: E402

from canvasx.config import APP_VERSION, get_settings  # noqa: E402
from canvasx.main import create_app  # noqa: E402

PASS: list[str] = []
FAIL: list[str] = []


def _ok(name: str, cond: bool, extra: str = "") -> None:
    (PASS if cond else FAIL).append(f"{name} {extra}".strip())


def main() -> None:
    app = create_app()
    with TestClient(app) as client:
        s = get_settings()
        h = client.get("/api/health").json()
        _ok("health version", h.get("version") == APP_VERSION and APP_VERSION.startswith("1.0"),
            f"{h.get('version')} / {APP_VERSION}")
        _ok("health author", "丁玉春" in str(h.get("author") or ""), str(h.get("author")))
        ids = []
        for title in ("A", "B", "C"):
            r = client.post("/api/canvases", json={"title": title})
            _ok(f"create {title}", r.status_code == 200 and bool(r.json().get("id")), r.text[:120])
            ids.append(r.json()["id"])
        # 软删 A/B（C 保留在画布列表）
        for cid in ids[:2]:
            _ok("soft delete", client.delete(f"/api/canvases/{cid}").status_code == 200)
        # 模拟封面文件
        for cid in ids[:2]:
            (s.data_dir / f"canvas-{cid}.cover").write_text("data:image/png;base64,xx", encoding="utf-8")
        tr = client.get("/api/canvases/trash").json()["canvases"]
        _ok("trash lists 2", len(tr) == 2 and {c["id"] for c in tr} == set(ids[:2]), str(len(tr)))
        # 多选清理 A
        r = client.post("/api/canvases/trash/clear", json={"ids": [ids[0]]})
        b = r.json() if r.status_code == 200 else {}
        _ok("clear selected one", r.status_code == 200 and b.get("removed") == 1
            and b.get("ids") == [ids[0]], str(b))
        tr = client.get("/api/canvases/trash").json()["canvases"]
        _ok("trash left B", len(tr) == 1 and tr[0]["id"] == ids[1])
        _ok("A doc and cover removed", not (s.data_dir / f"canvas-{ids[0]}.json").exists()
            and not (s.data_dir / f"canvas-{ids[0]}.cover").exists())
        _ok("B files kept", (s.data_dir / f"canvas-{ids[1]}.json").exists()
            and (s.data_dir / f"canvas-{ids[1]}.cover").exists())
        # B 与 C 均可清：ids 只清已删除的 B，不误删 C
        r = client.post("/api/canvases/trash/clear", json={"ids": [ids[1], ids[2]]})
        _ok("clear ignores non-trash C", r.status_code == 200 and r.json().get("removed") == 1)
        _ok("C still active", any(c["id"] == ids[2] for c in client.get("/api/canvases").json()["canvases"]))
        # 删除 C 后全部清理
        client.delete(f"/api/canvases/{ids[2]}")
        r = client.post("/api/canvases/trash/clear", json={})
        _ok("clear all", r.status_code == 200 and r.json().get("removed") == 1)
        _ok("trash empty", len(client.get("/api/canvases/trash").json()["canvases"]) == 0)
    print(f"PASS {len(PASS)}  FAIL {len(FAIL)}")
    for f in FAIL:
        print("FAIL:", f)
    raise SystemExit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
