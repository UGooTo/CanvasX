# -*- mode: python ; coding: utf-8 -*-
"""CanvasX sidecar 的 PyInstaller 打包配置（--onefile --windowed）。

把 FastAPI + 全部依赖打成单个自包含 `canvasx-sidecar.exe`，
Tauri 直接拉起这个 exe，彻底甩掉「复制系统 Python」——
修复干净目标机上 10061「后端未就绪」的根因。

用法（在 apps/sidecar 目录）：
  .venv/Scripts/pyinstaller.exe canvasx-sidecar.spec
产物：
  dist/canvasx-sidecar.exe
"""
import sys
from pathlib import Path

# 仓库根（本 spec 位于 apps/sidecar/，往上两级是仓库根）
ROOT = Path(SPECPATH).resolve().parents[1]  # type: ignore[name-defined]  # noqa: F821
RESOURCES = ROOT / "resources"

# Windows 用 ';' 分隔 add-data，其他平台用 ':'
SEP = ";" if sys.platform == "win32" else ":"

a = Analysis(
    ["run.py"],
    pathex=[str(ROOT / "apps" / "sidecar")],
    binaries=[],
    datas=[
        (str(RESOURCES), "resources"),
        # 包内数据文件（PyInstaller 默认不收 .sql）
        (str(ROOT / "apps" / "sidecar" / "canvasx" / "db" / "schema.sql"), "canvasx/db"),
    ],
    hiddenimports=[
        "uvicorn.logging", "uvicorn.loops", "uvicorn.loops.auto",
        "uvicorn.protocols", "uvicorn.protocols.http", "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets", "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan", "uvicorn.lifespan.on",
        "multipart", "anyio._backends._asyncio",
        "edge_tts",
        "canvasx.api.chat_batch", "canvasx.chatbatch", "canvasx.chatbatch.modules.label",
    ],
    hookspath=[],
    runtime_hooks=[],
    excludes=["tkinter", "unittest", "test", "pydoc"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="canvasx-sidecar",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,          # --windowed：不弹黑窗
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
