#!/usr/bin/env bash
# CanvasX macOS 发布打包 → .app / .dmg
# 用法：bash scripts/build-macos.sh
# 前置：Xcode CLT、Rust stable、Node 20+、Apple Developer ID（签名公证见 scripts/sign-notarize.md）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP="$ROOT/apps/desktop"
RUNTIME="$DESKTOP/src-tauri/runtime"

echo '[1/5] 构建前端'
npm --prefix "$ROOT/apps/web" ci
npm --prefix "$ROOT/apps/web" run build

echo '[2/5] 准备 sidecar 运行时（完整 Python 安装，venv stub 脱离基环境无法运行）'
mkdir -p "$RUNTIME/python" "$RUNTIME/sidecar"
PYROOT="${CANVASX_PORTABLE_PYTHON:-}"
if [ -z "$PYROOT" ]; then
  PYROOT="$(python3 -c 'import sys; print(sys.prefix)')"
fi
cp -R "$PYROOT"/. "$RUNTIME/python/"
if [ ! -x "$RUNTIME/python/bin/python3" ]; then
  echo "错误：复制后的 Python 缺少 bin/python3（来源 $PYROOT）" >&2
  echo "请设置 CANVASX_PORTABLE_PYTHON 指向含 bin/python3 的完整 Python 安装" >&2
  exit 1
fi
"$RUNTIME/python/bin/python3" -m pip install --no-cache-dir -r "$ROOT/apps/sidecar/requirements.txt"
cp -R "$ROOT/apps/sidecar/canvasx" "$RUNTIME/sidecar/"
cp "$ROOT/apps/sidecar/run.py" "$RUNTIME/sidecar/"
cp "$ROOT/apps/sidecar/requirements.txt" "$RUNTIME/sidecar/"
chmod +x "$RUNTIME/python/bin/python3"

echo '[3/5] 校验图标'
for f in icon.png icon.icns icon.ico; do
  [ -f "$DESKTOP/src-tauri/icons/$f" ] || { echo "缺少图标 $f"; exit 1; }
done

echo '[4/5] 安装桌面依赖'
npm --prefix "$DESKTOP" ci

echo '[5/5] Tauri 打包（.app / .dmg）'
npm --prefix "$DESKTOP" run build

echo ''
echo '完成。产物位于：'
find "$DESKTOP/src-tauri/target/release/bundle" -name '*.dmg' -o -name '*.app' 2>/dev/null | head -20
echo ''
echo '⚠️ 未签名 / 未公证的 macOS 应用会被 Gatekeeper 拦截，必须执行 scripts/sign-notarize.md'
