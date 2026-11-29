# 真机测试：把 winmm 探测 DLL 放进 QQ 安装根目录，启动 QQ 看日志
# 用法：
#   .\scripts\test-inject.ps1            部署并启动
#   .\scripts\test-inject.ps1 -Restore   移除 DLL 并重启 QQ
param(
  [string]$QQRoot = "$env:ProgramFiles\Tencent\QQNT",
  [switch]$Restore,
  [int]$WaitSeconds = 20
)
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $QQRoot 'winmm.dll'
$source = Join-Path $root 'dist\winmm.dll'
$backup = Join-Path $QQRoot 'winmm.dll.qqbridge.bak'
$log = Join-Path $env:TEMP 'qqbridge-v8.log'

function Stop-QQ {
  Get-Process QQ -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

if ($Restore) {
  Stop-QQ
  if (Test-Path $backup) {
    Move-Item $backup $target -Force
    Write-Host '[+] 已还原原 winmm.dll'
  } elseif (Test-Path $target) {
    Remove-Item $target -Force
    Write-Host '[+] 已移除 winmm.dll'
  }
  Start-Process -FilePath (Join-Path $QQRoot 'QQ.exe') -WorkingDirectory $QQRoot
  Write-Host '[+] 已重新启动 QQ'
  return
}

if (-not (Test-Path $source)) { throw "先构建：scripts\build-winmm.ps1（缺少 $source）" }

Stop-QQ
if (Test-Path $target -and -not (Test-Path $backup)) { Copy-Item $target $backup -Force }
Copy-Item $source $target -Force
Remove-Item $log -ErrorAction SilentlyContinue
Write-Host "[*] 已部署 $target"

Start-Process -FilePath (Join-Path $QQRoot 'QQ.exe') -WorkingDirectory $QQRoot
Write-Host "[*] 等待 $WaitSeconds 秒 ..."
Start-Sleep -Seconds $WaitSeconds

Write-Host '--- QQ 进程 ---'
Get-Process QQ -ErrorAction SilentlyContinue | Select-Object Id, MainWindowTitle | Format-Table -AutoSize

Write-Host '--- 日志 ---'
if (Test-Path $log) { Get-Content $log | Select-Object -First 60 } else { Write-Host '（没有日志：DLL 没被加载，或被拦了）' }

Write-Host '--- 抓到的脚本 ---'
Get-ChildItem $env:TEMP -Filter 'qqbridge-script-*.js' -ErrorAction SilentlyContinue |
  Select-Object Name, Length | Select-Object -First 10 | Format-Table -AutoSize
