# 라이브러리 API 서버 기동 스크립트 (설치형 / 개발·스토리지 서버 공용)
# - 프로젝트 루트 기준 상대 경로로 동작하며, 환경변수는 이 프로세스(자식 node)에만 적용된다.
# - 설정: <데이터 상위 폴더>\config.json (없으면 기본값 host 0.0.0.0, port 8787). 자세한 것은 scripts\common.ps1 참고.
#   DLIB_CONFIG 로 설정 경로를 넘겨 서버(관리 화면 포트 변경)가 같은 config.json 을 갱신하게 한다.
# - 로그: <데이터 폴더>\server.out.log, server.err.log (append)
# - 수동 실행기(scripts\launcher.ps1 start → Start-DLsiteLibrary.cmd)가 숨김 PowerShell 로 이 스크립트를 실행한다.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-DlibPaths
$cfg = Get-DlibConfig $paths
$projectRoot = $paths.Root
$dataRoot = $paths.DataRoot
Set-Location -LiteralPath $projectRoot
New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null

$env:DLIB_HOST = "$($cfg['host'])"
$env:DLIB_PORT = "$($cfg['port'])"
$env:DLIB_CONFIG = "$($paths.ConfigPath)"
$env:DLIB_DB = Join-Path $dataRoot 'library.db'
$env:DLIB_ASSETS_DIR = Join-Path $dataRoot 'assets'
if ("$($cfg['translations_dir'])" -ne '') { $env:DLIB_TRANSLATIONS_DIR = "$($cfg['translations_dir'])" } else { $env:DLIB_TRANSLATIONS_DIR = Join-Path $dataRoot 'translations' }
if ("$($cfg['backup_dir'])" -ne '') { $env:DLIB_BACKUP_DIR = "$($cfg['backup_dir'])" } else { $env:DLIB_BACKUP_DIR = Join-Path $paths.BaseDir 'backup' }
if ("$($cfg['admin_token'])" -ne '') { $env:DLIB_ADMIN_TOKEN = "$($cfg['admin_token'])" }
if (-not $env:DLIB_DLSITE_INTERVAL_MS) { $env:DLIB_DLSITE_INTERVAL_MS = '1200' }
if (-not $env:DLIB_ASSET_INTERVAL_MS) { $env:DLIB_ASSET_INTERVAL_MS = '300' }
if (-not $env:DLIB_ASSET_MAX_SAMPLES) { $env:DLIB_ASSET_MAX_SAMPLES = '5' }

$out = Join-Path $dataRoot 'server.out.log'
$err = Join-Path $dataRoot 'server.err.log'

$node = Join-Path $projectRoot 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $node)) {
  $node = 'C:\Program Files\nodejs\node.exe'
  if (-not (Test-Path -LiteralPath $node)) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source } else { throw 'node.exe 를 찾을 수 없습니다. (설치형은 runtime\node.exe, 개발 환경은 Node.js 설치 필요)' }
  }
}
& $node 'src\server.js' 1>> $out 2>> $err
exit $LASTEXITCODE
