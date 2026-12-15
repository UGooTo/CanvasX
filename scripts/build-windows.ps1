# CanvasX Windows 发布打包 → .exe / NSIS 安装包
# 用法：powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
# 前置：Node 20+、Rust stable、VS Build Tools (MSVC)、WebView2 Runtime、Web 前端可构建
#        sidecar 的 venv 已装依赖 + PyInstaller（apps/sidecar/.venv）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $root 'apps\desktop'
$sidecar = Join-Path $root 'apps\sidecar'
$runtime = Join-Path $desktop 'src-tauri\runtime'

Write-Host '[1/5] 构建前端'
npm --prefix (Join-Path $root 'apps\web') ci
npm --prefix (Join-Path $root 'apps\web') run build

Write-Host '[2/5] PyInstaller 打包 sidecar（自包含 exe，修复 10061 后端未就绪）'
# 用 sidecar 的 venv 跑 PyInstaller（依赖已在 venv 装好，含 pyinstaller）
$pyinstaller = Join-Path $sidecar '.venv\Scripts\pyinstaller.exe'
if (-not (Test-Path $pyinstaller)) {
  throw '缺少 PyInstaller：请先 apps\sidecar\.venv\Scripts\python.exe -m pip install pyinstaller'
}
Push-Location $sidecar
& $pyinstaller canvasx-sidecar.spec --noconfirm
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'PyInstaller 打包失败' }
Pop-Location

# 复制自包含 exe 进 runtime（替代旧的 python/ + sidecar/ 复制解释器方案）
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
# 清理旧方案残留（python 目录 / sidecar 源码目录），避免与 exe 并存干扰定位
Remove-Item -Recurse -Force (Join-Path $runtime 'python') -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force (Join-Path $runtime 'sidecar') -ErrorAction SilentlyContinue
Copy-Item -Force (Join-Path $sidecar 'dist\canvasx-sidecar.exe') (Join-Path $runtime 'canvasx-sidecar.exe')

Write-Host '[3/5] 校验图标与配置'
$icons = Join-Path $desktop 'src-tauri\icons'
foreach ($f in 'icon.ico','icon.png','icon.icns') {
  if (-not (Test-Path (Join-Path $icons $f))) { throw "缺少图标 $f" }
}

Write-Host '[4/5] 安装桌面依赖'
npm --prefix $desktop ci

Write-Host '[5/5] Tauri 打包（NSIS / MSI）'
npm --prefix $desktop run build

Write-Host ''
Write-Host '完成。安装包位于：'
Get-ChildItem -Recurse -Path (Join-Path $desktop 'src-tauri\target\release\bundle') `
  -Include *.exe,*.msi -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
Write-Host ''
Write-Host '提示：正式分发前请用 EV/OV 代码签名证书签名（signtool sign /fd SHA256 ...）。'
