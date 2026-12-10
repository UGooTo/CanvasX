"""CanvasX 地基自测（零第三方依赖，直接 python tests/test_groundwork.py 可跑）。

覆盖：
  1. 纯标准库 RS256 验签：自签自验 + 篡改/过期/aud/alg 四类拒绝
  2. 任务状态机合法转移
  3. 解锁码 PBKDF2 生成与校验
  4. 能力路由归并
  5. SQLite 建表 + 种子数据
  6. FastAPI 应用工厂全模块导入（验证无缺失依赖）

运行前把 apps/sidecar 加入 PYTHONPATH（或由 dev 脚本设置）。
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

PASS: list[str] = []


def ok(name: str) -> None:
    PASS.append(name)
    print(f"  [OK] {name}")


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode("ascii").rstrip("=")


# ── 1. 纯标准库 RSA 密钥对（仅用于测试签名，生产密钥永在本地生成） ──
def _is_prime(n: int, rounds: int = 24) -> bool:
    for p in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47):
        if n % p == 0:
            return n == p
    d, r = n - 1, 0
    while d % 2 == 0:
        d //= 2
        r += 1
    for _ in range(rounds):
        a = 2 + secrets.randbelow(n - 3)
        x = pow(a, d, n)
        if x in (1, n - 1):
            continue
        for _ in range(r - 1):
            x = pow(x, 2, n)
            if x == n - 1:
                break
        else:
            return False
    return True


def _gen_prime(bits: int = 512) -> int:
    while True:
        n = secrets.randbits(bits) | (1 << (bits - 1)) | 1
        if _is_prime(n):
            return n


def make_rsa():
    while True:
        p, q = _gen_prime(), _gen_prime()
        if p == q:
            continue
        n, phi = p * q, (p - 1) * (q - 1)
        e = 65537
        try:
            d = pow(e, -1, phi)
        except ValueError:
            continue
        return n, e, d


def sign_rs256(n: int, d: int, signing_input: str) -> str:
    digest = hashlib.sha256(signing_input.encode("ascii")).digest()
    di = bytes.fromhex("3031300d060960864801650304020105000420") + digest
    k = (n.bit_length() + 7) // 8
    em = b"\x00\x01" + b"\xff" * (k - 3 - len(di)) + b"\x00" + di
    return b64u(pow(int.from_bytes(em, "big"), d, n).to_bytes(k, "big"))


def make_jwt(n: int, d: int, claims: dict, alg: str = "RS256") -> str:
    h = b64u(json.dumps({"alg": alg, "typ": "JWT", "kid": "cx-test"}, separators=(",", ":")).encode())
    p = b64u(json.dumps(claims, separators=(",", ":")).encode())
    return f"{h}.{p}.{sign_rs256(n, d, f'{h}.{p}')}"


def test_rs256() -> None:
    from canvasx.auth.rs256 import verify_rs256

    n, e, d = make_rsa()
    k = (n.bit_length() + 7) // 8
    jwks = {"keys": [{"kty": "RSA", "kid": "cx-test",
                      "n": b64u(n.to_bytes(k, "big")),
                      "e": b64u(e.to_bytes(3, "big"))}]}
    ISS, AUD = "https://auth.example.com", "canvasx-desktop"
    claims = {"sub": "user|42", "iss": ISS, "aud": AUD,
              "exp": int(time.time()) + 3600, "displayName": "自测用户"}
    token = make_jwt(n, d, claims)
    got = verify_rs256(token, jwks, issuer=ISS, audience=AUD)
    assert got["sub"] == "user|42", got
    ok("RS256 自签自验通过（纯标准库）")

    for label, mutate in (
        ("篡改签名", lambda t: t[:-3] + ("AAA" if not t.endswith("AAA") else "BBB")),
        ("过期令牌", lambda t: make_jwt(n, d, {**claims, "exp": int(time.time()) - 60})),
        ("aud 不符", lambda t: make_jwt(n, d, {**claims, "aud": "other-app"})),
        ("alg=none", lambda t: make_jwt(n, d, claims, alg="none")),
        ("缺少 sub", lambda t: make_jwt(n, d, {k2: v for k2, v in claims.items() if k2 != "sub"})),
    ):
        try:
            verify_rs256(mutate(token), jwks, issuer=ISS, audience=AUD)
        except (ValueError, json.JSONDecodeError):
            ok(f"拒绝：{label}")
        else:
            raise AssertionError(f"未拒绝：{label}")


def test_states() -> None:
    from canvasx.engine.states import BatchStatus, TaskStatus, can_transition

    assert can_transition(TaskStatus.CREATED.value, TaskStatus.QUEUED.value)
    assert can_transition("running", "succeeded")
    assert can_transition("failed", "queued")            # 重试
    assert not can_transition("succeeded", "running")
    assert not can_transition("cancelled", "queued")
    assert can_transition(BatchStatus.QUEUED.value, BatchStatus.RUNNING.value, batch=True)
    assert can_transition(BatchStatus.RUNNING.value, BatchStatus.REVIEWING.value, batch=True)
    assert not can_transition("exported", "running", batch=True)
    ok("任务 / 批量状态机合法转移")


def test_unlock() -> None:
    from canvasx.billing.unlock import gen_hash, verify

    h = gen_hash("unlock-code-示例")
    assert "$" in h and "pbkdf2_sha256" in h
    assert verify("unlock-code-示例", h)
    assert not verify("wrong", h)
    assert not verify("anything", "")
    ok("解锁码 PBKDF2 生成 / 校验 / 错误拒绝")


def test_capabilities() -> None:
    from canvasx.gateway.registry import capability_from_endpoints
    from canvasx.gateway.base import Capability

    assert capability_from_endpoints("对话", ["openai"]) == Capability.CHAT
    assert capability_from_endpoints("图像", ["image-generation"]) == Capability.IMAGE_SYNC
    assert capability_from_endpoints("图像", ["MJ imagine"]) == Capability.IMAGE_ASYNC
    assert capability_from_endpoints("音视频", ["Kling"]) == Capability.VIDEO_ASYNC
    assert capability_from_endpoints("检索", ["Embedding"]) == Capability.EMBEDDING
    ok("中转站 9 类端点 → 6 种能力归并")


def test_db() -> None:
    tmp = tempfile.mkdtemp(prefix="canvasx-test-")
    os.environ["CANVASX_DATA_DIR"] = tmp
    from canvasx.config import get_settings
    from canvasx.db import fetchone, init_db

    get_settings.cache_clear()
    init_db()
    tables = fetchone("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")["n"]
    presets = fetchone("SELECT COUNT(*) AS n FROM platform_presets")["n"]
    templates = fetchone("SELECT COUNT(*) AS n FROM prompt_templates")["n"]
    assert tables >= 16, tables
    assert presets == 17, presets
    assert templates == 5, templates
    ok(f"SQLite(WAL) 建表 {tables} 张 · 平台预设 {presets} 条 · 模板 {templates} 套")
    get_settings.cache_clear()
    os.environ.pop("CANVASX_DATA_DIR", None)


def test_app() -> None:
    """用 OpenAPI schema 校验路由。

    注意：FastAPI >= 0.14x 起 include_router 改为懒加载（app.routes 里只挂一个
    _IncludedRouter 包装），所以不能用 app.routes 枚举，必须以 openapi() 为准。
    """
    from canvasx.main import create_app

    app = create_app()
    spec = app.openapi()
    paths = set(spec.get("paths", {}))
    expected = {"/api/health", "/api/config", "/api/models", "/api/batches",
                "/api/invoke", "/api/wallet", "/api/platform-presets",
                "/api/auth/pkce", "/api/settings/unlock", "/api/templates"}
    missing = expected - paths
    assert not missing, f"缺少路由: {missing}"
    ok(f"FastAPI 应用工厂 + OpenAPI 契约 · {len(paths)} 条接口")


def test_pythonw_guard() -> None:
    """模拟桌面端 pythonw 无控制台：sys.stdout/stderr 为 None 时必须改道日志。

    直接在子进程里把 stdio 置空后加载 run.py（从 shell 启动的 pythonw 会
    继承句柄，不会触发该分支，所以必须显式模拟）。
    """
    import subprocess

    tmp = tempfile.mkdtemp(prefix="canvasx-guard-")
    run_py = ROOT / "apps" / "sidecar" / "run.py"
    code = (
        "import sys, os, importlib.util\n"
        f"os.environ['CANVASX_DATA_DIR'] = {tmp!r}\n"
        "sys.stdout = None; sys.stderr = None\n"
        f"spec = importlib.util.spec_from_file_location('cx_run', {str(run_py)!r})\n"
        "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n"
        "sys.stderr.write('GUARD_OK\\n'); sys.stderr.flush()\n"
    )
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    log = Path(tmp) / "sidecar.log"
    assert log.exists(), "未生成 sidecar.log"
    assert "GUARD_OK" in log.read_text(encoding="utf-8", errors="replace")
    ok("pythonw 无控制台 stdio 兜底")


if __name__ == "__main__":
    print("CanvasX groundwork self-test")
    for fn in (test_rs256, test_states, test_unlock, test_capabilities,
               test_db, test_app, test_pythonw_guard):
        fn()
    print(f"\nALL PASS ({len(PASS)} checks)")
