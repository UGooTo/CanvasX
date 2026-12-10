#!/usr/bin/env bash
# CanvasX 开发态一键启动（macOS / Linux）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIDECAR="$ROOT/apps/sidecar"
VENV="$SIDECAR/.venv"

if [ ! -x "$VENV/bin/python" ]; then
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install -r "$SIDECAR/requirements.txt"
fi

export CANVASX_DEV_MODE=1
nohup "$VENV/bin/python" "$SIDECAR/run.py" >"$SIDECAR/logs/dev.log" 2>&1 &
echo "[CanvasX] sidecar 已后台启动 (127.0.0.1:8787)，日志 $SIDECAR/logs/dev.log"

sleep 2
npm --prefix "$ROOT/apps/web" run dev
