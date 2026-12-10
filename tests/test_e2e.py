"""CanvasX 端到端 HTTP 验证（需先启动 sidecar，见 scripts/dev.ps1 / dev.sh）。

只读探测 + 一次真实聊天调用 + 一个 2 条 SKU 的批量任务闭环。
不写入任何凭据：主令牌由启动时的环境变量注入，本文件不含密钥。

    python tests/test_e2e.py
"""
from __future__ import annotations

import os
import sys
import time

import httpx

BASE = os.getenv("CANVASX_E2E_URL", "http://127.0.0.1:8787/api")
C = httpx.Client(base_url=BASE, timeout=90.0, trust_env=False)
PASS: list[str] = []


def ok(name: str, extra: str = "") -> None:
    PASS.append(name)
    print(f"  [OK] {name}" + (f" · {extra}" if extra else ""))


def get(path: str) -> dict:
    r = C.get(path)
    assert r.status_code == 200, f"GET {path} -> {r.status_code}: {r.text[:300]}"
    return r.json()


def post(path: str, body: dict) -> tuple[int, dict]:
    r = C.post(path, json=body)
    return r.status_code, r.json()


def main() -> None:
    h = get("/health")
    assert h["app"] == "CanvasX" and h["worker"] is True
    ok("服务存活 / worker 已启动", f"v{h['version']}")

    cfg = get("/config")
    assert cfg["casdoor"]["pkce"] == "S256"
    assert cfg["casdoor"]["token_endpoint_auth_method"] == "none"
    assert cfg["provider"]["locked"] is True
    assert len(cfg["platforms"]) == 8
    ok("公开配置 / PKCE 公开客户端 / 8 平台", f"client_id={cfg['casdoor']['client_id']}")

    me = get("/me")
    assert me["sub"] and me["dev"] is True
    ok("身份上下文", me["sub"])

    w = get("/wallet")
    assert "balance_credits" in w and "stats" in w
    ok("钱包镜像 / 用量统计")

    presets = get("/platform-presets")
    assert presets["total"] == 17
    ok("电商 8 平台规格预设", f"{presets['total']} 条")

    tpls = get("/templates")
    assert len(tpls["templates"]) == 5
    ok("提示词模板", f"{len(tpls['templates'])} 套")

    # 真实拉取中转站模型目录（验证 json.dumps 修复 + 能力归并）
    models = get("/models?refresh=true")
    assert models["total"] > 100, models
    ok("真实拉取中转站模型目录", f"{models['total']} 个模型")
    print("       capabilities:", models["capabilities"])

    cached = get("/models?refresh=false")
    assert cached["total"] == models["total"], (cached["total"], models["total"])
    assert isinstance(cached["models"][0]["endpoints"], list)
    ok("模型目录 SQLite 缓存回读", f"{cached['total']} 条，endpoints 为数组")

    # 真实调用（VIP 代付链路，使用运行时注入的主令牌）
    code, res = post("/invoke", {
        "model": "qwen-flash", "capability": "chat",
        "prompt": "Reply with exactly: CANVASX_E2E_OK",
        "params": {"max_tokens": 16, "temperature": 0},
    })
    assert code == 200 and res["ok"] is True, (code, res)
    assert "CANVASX" in str(res["data"]), res["data"]
    ok("真实模型调用 + 用量记账", f"usage={res['usage']}")

    w2 = get("/wallet")
    assert w2["stats"]["calls"] >= 1
    ok("钱包统计联动", f"calls={w2['stats']['calls']}")

    u = get("/usage")
    assert len(u["usage"]) >= 1
    ok("用量明细 / 积分账本 / outbox", f"{len(u['usage'])} 条用量")

    # 锁定策略：未解锁时禁止改中转站；解锁码未配置时明确报 503
    code, _ = post("/settings/provider", {"base_url": "https://example.com/v1"})
    assert code == 403, code
    code, _ = post("/settings/unlock", {"code": "any"})
    assert code == 503, code
    hashed = get("/settings/unlock-hash?code=probe-only")
    assert hashed["hash"].startswith("pbkdf2_sha256$"), hashed
    ok("中转站锁定 / 解锁码哈希", "403 拒绝改址 · 503 未配置 · 哈希生成")

    # 批量任务闭环：2 个 SKU → worker 真实调用 → reviewing
    body = {
        "name": "E2E 批量验证", "platform": "亚马逊", "model": "qwen-flash",
        "capability": "chat",
        "items": [
            {"sku": "SKU-001", "prompt": "Reply with exactly: OK1", "params": {"max_tokens": 8, "temperature": 0}},
            {"sku": "SKU-002", "prompt": "Reply with exactly: OK2", "params": {"max_tokens": 8, "temperature": 0}},
        ],
    }
    code, created = post("/batches", body)
    assert code == 200 and created["total"] == 2, (code, created)
    bid = created["batch_id"]
    ok("批量任务提交", f"batch={bid[:16]}… total=2")

    deadline = time.time() + 90
    detail = {}
    while time.time() < deadline:
        detail = get(f"/batches/{bid}")
        if detail["batch"]["status"] in ("reviewing", "completed", "exported"):
            break
        time.sleep(0.5)
    b = detail["batch"]
    assert b["status"] == "reviewing", b
    assert b["succeeded"] == 2 and b["failed"] == 0, b
    assert all(i["status"] == "succeeded" for i in detail["items"]), detail["items"]
    ok("任务状态机完整流转", f"queued→running→succeeded→reviewing · {b['succeeded']}/2 成功")

    bl = get("/batches")
    assert any(x["id"] == bid for x in bl["batches"])
    ok("批量任务列表持久化回读")

    print(f"\nALL PASS ({len(PASS)} checks)")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"\nE2E FAILED: {type(exc).__name__}: {exc}")
        sys.exit(1)
