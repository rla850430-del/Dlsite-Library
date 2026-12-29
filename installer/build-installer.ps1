# DLsite Library Windows 설치 프로그램(EXE) 빌드 스크립트 (Inno Setup 6)
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1 [-KeepStage]
# - 스테이징: dist\setup-stage\app (앱 파일 + runtime\node.exe + node_modules)
# - 결과물: dist\DLsiteLibrary-Setup-<version>.exe
# - 필요: Inno Setup 6(ISCC.exe, 기본 설치 경로 자동 탐색 또는 ISCC_PATH), node.exe(NODE_EXE 로 지정 가능), node_modules\@img\sharp-win32-x64
param(
  [switch]$KeepStage
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'setup-stage'
$appDir = Join-Path $stage 'app'
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = "$($pkg.version)"

$iscc = $env:ISCC_PATH
if (-not $iscc) {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe'),
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe',
    'C:\Program Files (x86)\Inno Setup 7\ISCC.exe',
    'C:\Program Files\Inno Setup 7\ISCC.exe'
  )
  $iscc = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (-not $iscc) {
  throw 'ISCC.exe(Inno Setup) 를 찾을 수 없습니다. Inno Setup 6 을 설치하거나 ISCC_PATH 환경변수를 지정하세요.'
}

$nodeExe = $env:NODE_EXE
if (-not $nodeExe) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  $candidates = @('C:\Program Files\nodejs\node.exe')
  if ($cmd) { $candidates += $cmd.Source }
  $nodeExe = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (-not $nodeExe) { throw 'node.exe 를 찾을 수 없습니다. (NODE_EXE 환경변수로 지정 가능)' }

$sharpImg = Join-Path $root 'node_modules\@img\sharp-win32-x64'
if (-not (Test-Path -LiteralPath $sharpImg)) {
  throw 'node_modules 의 sharp(win32-x64) 가 없습니다. 먼저 프로젝트 루트에서 npm install 을 실행하세요.'
}

if (-not (Test-Path -LiteralPath $dist)) { New-Item -ItemType Directory -Force -Path $dist | Out-Null }
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'runtime') | Out-Null

Write-Host "[1/3] 스테이징: $appDir"
Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $appDir 'runtime\node.exe') -Force
Copy-Item -LiteralPath (Join-Path $root 'node_modules') -Destination (Join-Path $appDir 'node_modules') -Recurse -Force
foreach ($f in @('src', 'web\dist', 'scripts', 'db', 'licenses')) {
  Copy-Item -LiteralPath (Join-Path $root $f) -Destination (Join-Path $appDir $f) -Recurse -Force
}
foreach ($f in @('package.json', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'Start-DLsiteLibrary.cmd', 'Stop-DLsiteLibrary.cmd', 'Status-DLsiteLibrary.cmd', 'Open-DLsiteLibrary.cmd', 'Tray-DLsiteLibrary.cmd')) {
  Copy-Item -LiteralPath (Join-Path $root $f) -Destination (Join-Path $appDir $f) -Force
}
# 시스템/사용자 데이터가 섞여 들어가지 않도록 확인 (스테이징에는 앱 코드·런타임만 포함)
$forbidden = @('data', 'backup', 'test', 'dist', 'docs')
foreach ($d in $forbidden) {
  if (Test-Path -LiteralPath (Join-Path $appDir $d)) { throw "스테이징에 포함되면 안 되는 폴더가 있습니다: $d" }
}

Write-Host "[2/3] Inno Setup 컴파일 ($iscc)"
& $iscc "/DMyAppVersion=$version" "/DStageDir=$appDir" "/DOutputDir=$dist" "/DSourceConfig=$(Join-Path $here 'config.default.json')" (Join-Path $here 'DLsiteLibrary.iss')
if ($LASTEXITCODE -ne 0) { throw "ISCC 컴파일 실패 (exit $LASTEXITCODE)" }

$exe = Join-Path $dist "DLsiteLibrary-Setup-$version.exe"
if (-not (Test-Path -LiteralPath $exe)) { throw "설치 파일이 생성되지 않았습니다: $exe" }

if (-not $KeepStage) {
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "[3/3] 스테이징 정리 완료"
} else {
  Write-Host "[3/3] 스테이징 유지: $stage"
}

$item = Get-Item -LiteralPath $exe
$sha = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
Write-Host "[완료] $($item.FullName)"
Write-Host "  버전: $version"
Write-Host "  크기: $([math]::Round($item.Length / 1MB, 1)) MB"
Write-Host "  SHA256: $sha"
