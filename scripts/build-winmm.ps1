# 构建 winmm 侧加载代理（V8 探测版）
# 依赖：zig（单文件工具链）+ MinHook 源码，脚本会自动准备到 .tools/
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root '.tools'
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $tools, $dist | Out-Null

$zigDir = Get-ChildItem $tools -Directory -Filter 'zig-*' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $zigDir) {
  $zip = Join-Path $tools 'zig.zip'
  if (-not (Test-Path $zip)) {
    Write-Host '[*] 下载 zig ...'
    Invoke-WebRequest -Uri 'https://ziglang.org/download/0.17.1/zig-x86_64-windows-0.17.1.zip' -OutFile $zip -UseBasicParsing
  }
  Write-Host '[*] 解压 zig ...'
  Expand-Archive $zip -DestinationPath $tools -Force
  $zigDir = Get-ChildItem $tools -Directory -Filter 'zig-*' | Select-Object -First 1
}
$zig = Join-Path $zigDir.FullName 'zig.exe'
if (-not (Test-Path $zig)) { throw "zig 不存在：$zig" }

$minhook = Join-Path $tools 'minhook'
if (-not (Test-Path (Join-Path $minhook 'include\MinHook.h'))) {
  $zip = Join-Path $tools 'minhook.zip'
  if (-not (Test-Path $zip)) {
    Write-Host '[*] 下载 MinHook ...'
    Invoke-WebRequest -Uri 'https://codeload.github.com/TsudaKageyu/minhook/zip/refs/heads/master' -OutFile $zip -UseBasicParsing
  }
  Expand-Archive $zip -DestinationPath $tools -Force
  $src = Get-ChildItem $tools -Directory -Filter 'minhook-*' | Select-Object -First 1
  Move-Item $src.FullName $minhook
}

$out = Join-Path $dist 'winmm.dll'
$sources = @(
  (Join-Path $root 'src\inject\winmm_probe.c'),
  (Join-Path $minhook 'src\buffer.c'),
  (Join-Path $minhook 'src\hook.c'),
  (Join-Path $minhook 'src\trampoline.c'),
  (Join-Path $minhook 'src\hde\hde64.c')
)
Write-Host "[*] 编译 → $out"
& $zig cc -shared -O2 -DMH_STATIC -o $out @sources -I (Join-Path $minhook 'include') -I (Join-Path $minhook 'src') -luser32
if ($LASTEXITCODE -ne 0) { throw "编译失败（exit $LASTEXITCODE）" }
Get-Item $out | Select-Object FullName, Length
