# CanvasX 开发态一键启动（Windows）
# 用法：powershell -ExecutionPolicy Bypass -File scripts/dev.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$sidecar = Join-Path $root 'apps\sidecar'
$venvPy = Join-Path $sidecar '.venv\Scripts\python.exe'

if (-not (Test-Path $venvPy)) {
  python -m venv (Join-Path $sidecar '.venv')
  & $venvPy -m pip install -r (Join-Path $sidecar 'requirements.txt')
}
if (-not (Test-Path (Join-Path $sidecar 'canvasx\db\schema.sql'))) { throw 'schema.sql 缺失' }

$env:CANVASX_DEV_MODE = '1'
# 无窗口启动 sidecar（pythonw 优先，回退 python + Hidden）
$pyw = Join-Path $sidecar '.venv\Scripts\pythonw.exe'
$py = if (Test-Path $pyw) { $pyw } else { $venvPy }
Start-Process -FilePath $py -ArgumentList 'run.py' -WorkingDirectory $sidecar `
  -WindowStyle Hidden -PassThru | Out-Null
Write-Host '[CanvasX] sidecar 已后台启动 (127.0.0.1:8787)'

Start-Sleep -Seconds 2
npm --prefix (Join-Path $root 'apps\web') run dev
