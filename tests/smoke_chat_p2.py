"""P2 流式链路真实冒烟：sidecar 起服务 → 真实 key → SSE 逐块 → 落库校验。

用法：
  apps/sidecar/.venv/Scripts/python.exe tests/smoke_chat_p2.py [--model gpt-4o-mini]

要求环境变量 CANVASX_DEV_MASTER_KEY 指向真实中转站 key（不落盘，仅内存）。
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "sidecar"))

MODEL = "gpt-4o-mini"
args = sys.argv[1:]
if "--model" in args:
    MODEL = args[args.index("--model") + 1]

KEY = os.getenv("CANVASX_DEV_MASTER_KEY", "")
if not KEY:
    print("SKIP: 未设置 CANVASX_DEV_MASTER_KEY")
    raise SystemExit(0)

TMP = tempfile.mkdtemp(prefix="canvasx-smoke-p2-")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_health(port: int, timeout: float = 20) -> bool:
    import httpx
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=2)
            if r.status_code == 200:
                return True
        except Exception:
            pass
        time.sleep(0.3)
    return False


def main() -> None:
    port = free_port()
    env = {
        **os.environ,
        "CANVASX_DATA_DIR": TMP,
        "CANVASX_DEV_MODE": "1",
        "CANVASX_DEV_MASTER_KEY": KEY,
        "CANVASX_SIDECAR_HOST": "127.0.0.1",
        "CANVASX_SIDECAR_PORT": str(port),
    }
    proc = subprocess.Popen(
        [str(ROOT / "apps" / "sidecar" / ".venv" / "Scripts" / "python.exe"), "run.py"],
        cwd=str(ROOT / "apps" / "sidecar"), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    ok = False
    try:
        if not wait_health(port):
            print("FAIL: sidecar 未就绪")
            return
        import httpx
        base = f"http://127.0.0.1:{port}"

        cid = httpx.post(f"{base}/api/chat/conversations", json={"title": "新对话", "mode": "text"}).json()["id"]
        print(f"[1] 会话创建 {cid}")

        events: list[dict] = []
        with httpx.stream("POST", f"{base}/api/chat/stream", json={"cid": cid, "content": "用一句话介绍你自己", "model": MODEL}, timeout=120) as r:
            print(f"[2] SSE 状态 {r.status_code} content-type={r.headers.get('content-type')}")
            if r.status_code != 200:
                print("FAIL: 非 200:", r.read().decode(errors="replace")[:300])
                return
            for line in r.iter_lines():
                if not line.startswith("data: "):
                    continue
                ev = json.loads(line[6:])
                events.append(ev)
                if ev.get("delta"):
                    print("    δ", repr(ev["delta"][:40]))
                elif ev.get("done"):
                    print("    done usage=", ev.get("usage"))
                elif ev.get("error"):
                    print("    error", ev["error"])

        text = "".join(e.get("delta", "") for e in events)
        done = any(e.get("done") for e in events)
        usage = next((e.get("usage") or {} for e in events if e.get("done")), {})
        print(f"[3] 合计 {len(events)} 事件，正文 {len(text)} 字")
        print("    正文预览:", text[:80].replace("\n", " "))

        msgs = httpx.get(f"{base}/api/chat/conversations/{cid}/messages").json()["messages"]
        roles = [m["role"] for m in msgs]
        am = next((m for m in msgs if m["role"] == "assistant"), None)
        print(f"[4] 落库 roles={roles}")
        ok = (
            done and bool(text)
            and roles == ["user", "assistant"]
            and am is not None and am["kind"] == "text" and am["content"] == text
            and bool(usage)
        )
        print(f"[5] 校验 usage 记录 prompt_tokens={usage.get('prompt_tokens')} completion_tokens={usage.get('completion_tokens')}")
        print("SMOKE", "PASS" if ok else "FAIL")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
