"""CanvasX sidecar 启动入口（开发态）。

生产由 Tauri 以 pythonw / 无窗口方式拉起，仅监听 127.0.0.1。
"""
from __future__ import annotations

import sys
from pathlib import Path

# 兼容嵌入式 / 便携 Python：._pth 会限制 sys.path，脚本目录不会自动加入。
# 显式插入，保证 `python run.py` 与 Tauri sidecar 两种方式都能导入 canvasx。
sys.path.insert(0, str(Path(__file__).resolve().parent))


def _ensure_stdio() -> None:
    """pythonw / 无控制台启动时 sys.stdout、sys.stderr 为 None。

    uvicorn 与任何 print() 都会因此崩溃，导致桌面端双击后服务静默起不来。
    这里把输出改道到数据目录下的 sidecar.log；目录不可写时退到空设备。
    必须在 import uvicorn 之前执行。
    """
    import os

    if sys.stdout is not None and sys.stderr is not None:
        return
    from canvasx.config import get_settings

    try:
        log = get_settings().data_dir / "sidecar.log"
        f = open(log, "a", encoding="utf-8", buffering=1)  # noqa: SIM115 - 进程级常驻
    except OSError:
        f = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115
    if sys.stdout is None:
        sys.stdout = f
    if sys.stderr is None:
        sys.stderr = f


_ensure_stdio()

import uvicorn

from canvasx.config import get_settings
from canvasx.main import create_app

if __name__ == "__main__":
    s = get_settings()
    app = create_app()
    uvicorn.run(app, host=s.host, port=s.port, log_level="info", access_log=False)
