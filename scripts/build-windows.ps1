# CanvasX Windows 发布打包 → .exe / NSIS 安装包
# 用法：powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
# 前置：Node 20+、Rust stable、VS Build Tools (MSVC)、WebView2 Runtime、Web 前端可构建
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $root 'apps\desktop'
$runtime = Join-Path $desktop 'src-tauri\runtime'

Write-Host '[1/5] 构建前端'
npm --prefix (Join-Path $root 'apps\web') ci
npm --prefix (Join-Path $root 'apps\web') run build

Write-Host '[2/5] 准备 sidecar 运行时（必须是完整 Python 安装，venv 的 stub 脱离基环境无法运行）'
New-Item -ItemType Directory -Force -Path "$runtime\python", "$runtime\sidecar" | Out-Null

# 来源优先级：CANVASX_PORTABLE_PYTHON 环境变量 → 项目同级 python/ → 当前系统 Python
$pyRoot = $env:CANVASX_PORTABLE_PYTHON
if (-not $pyRoot -or -not (Test-Path (Join-Path $pyRoot 'pythonw.exe'))) {
  $sibling = Join-Path $root 'python'
  if (Test-Path (Join-Path $sibling 'pythonw.exe')) { $pyRoot = $sibling }
}
if (-not $pyRoot -or -not (Test-Path (Join-Path $pyRoot 'pythonw.exe'))) {
  $pyRoot = (& python -c "import sys; print(sys.prefix)").Trim()
}
if (-not (Test-Path (Join-Path $pyRoot 'pythonw.exe'))) {
  throw '未找到完整 Python 安装（需含 pythonw.exe）。请设置 CANVASX_PORTABLE_PYTHON 指向便携 Python 目录。'
}
Copy-Item -Recurse -Force "$pyRoot\*" "$runtime\python\"

# 依赖直接装进随包分发的解释器，避免运行时依赖宿主环境
$targetPy = Join-Path $runtime 'python\python.exe'
& $targetPy -m pip install --no-cache-dir -r (Join-Path $root 'apps\sidecar\requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'sidecar 依赖安装失败' }

Copy-Item -Recurse -Force (Join-Path $root 'apps\sidecar\canvasx') "$runtime\sidecar\"
Copy-Item -Force (Join-Path $root 'apps\sidecar\run.py') "$runtime\sidecar\"
Copy-Item -Force (Join-Path $root 'apps\sidecar\requirements.txt') "$runtime\sidecar\"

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
