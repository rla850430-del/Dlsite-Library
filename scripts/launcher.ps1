# DLsite Library 수동 실행기 (시작 / 중지 / 상태)
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\launcher.ps1 start|stop|status [-NoBrowser]
#       또는 루트의 Start-DLsiteLibrary.cmd / Stop-DLsiteLibrary.cmd / Status-DLsiteLibrary.cmd
# - 설치형: 데이터 %ProgramData%\DLsiteLibrary\data, 설정 %ProgramData%\DLsiteLibrary\config.json (기본 포트 8787, 브라우저는 http://localhost:<port>)
# - 개발/스토리지 서버: 데이터 <루트>\data, 설정 <루트>\config.json (기본 브라우저 http://192.168.0.30:<port>)
# - config.json 의 public_url 을 지정하면 여는 주소를 바꿀 수 있다.
param(
  [Parameter(Position = 0)][ValidateSet('start', 'stop', 'status')][string]$Action = 'status',
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-DlibPaths
$cfg = Get-DlibConfig $paths
$projectRoot = $paths.Root
$port = [int]$cfg['port']
$baseUrl = "http://$(Get-DlibProbeHost $cfg):$port"
if ("$($cfg['public_url'])" -ne '') {
  $viewerUrl = "$($cfg['public_url'])"
} elseif ($paths.Installed) {
  $viewerUrl = "http://localhost:$port"
} else {
  $viewerUrl = "http://192.168.0.30:$port"
}
$logOut = Join-Path $paths.DataRoot 'server.out.log'
$logErr = Join-Path $paths.DataRoot 'server.err.log'

function Open-Viewer {
  if ($NoBrowser) { return }
  try {
    Start-Process $viewerUrl | Out-Null
    Write-Host "  브라우저: $viewerUrl 열기"
  } catch {
    Write-Host "  브라우저를 자동으로 열지 못했습니다. 직접 접속하세요: $viewerUrl"
  }
}

function Get-Listeners {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
}

function Get-NodeListenerPid {
  param($listeners)
  foreach ($c in $listeners) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'src[\\/]server\.js') {
      return [int]$c.OwningProcess
    }
  }
  return $null
}

function Get-ServerStatus {
  $listeners = @(Get-Listeners)
  $stats = $null
  if ($listeners.Count -gt 0) {
    try {
      $resp = Invoke-WebRequest -Uri "$baseUrl/api/v1/stats" -UseBasicParsing -TimeoutSec 5
      if ($resp.StatusCode -eq 200) { $stats = $resp.Content }
    } catch { }
  }
  return [pscustomobject]@{ Listeners = $listeners; Stats = $stats }
}

if ($Action -eq 'start') {
  $st = Get-ServerStatus
  $currentListeners = @($st.Listeners)
  if ($currentListeners.Count -gt 0) {
    $nodePid = Get-NodeListenerPid $currentListeners
    if ($nodePid) {
      Write-Host "[시작] 이미 실행 중입니다. (PID $nodePid, 포트 $port)"
      if ($st.Stats) { Write-Host "  $($st.Stats)" }
      Open-Viewer
      exit 0
    }
    Write-Host "[실패] 포트 $port 을(를) 다른 프로세스가 사용 중입니다: PID $($currentListeners[0].OwningProcess)"
    exit 1
  }

  $startScript = Join-Path $PSScriptRoot 'start-server.ps1'
  Start-Process -FilePath 'powershell.exe' `
    -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ('"' + $startScript + '"')) `
    -WorkingDirectory $projectRoot -WindowStyle Hidden | Out-Null

  $ok = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 700
    $st = Get-ServerStatus
    if (@($st.Listeners).Count -gt 0 -and $st.Stats) { $ok = $true; break }
  }

  if ($ok) {
    $nodePid = Get-NodeListenerPid @($st.Listeners)
    Write-Host "[시작] DLsite Library API 서버가 실행 중입니다."
    Write-Host "  주소: $viewerUrl   (로컬: $baseUrl)"
    Write-Host "  PID: $nodePid"
    Write-Host "  데이터: $($paths.DataRoot)"
    Write-Host "  로그: $logOut / $logErr"
    Write-Host "  중지: Stop-DLsiteLibrary.cmd"
    Open-Viewer
    exit 0
  }

  Write-Host "[실패] 서버가 시작되지 않았습니다. 로그를 확인하세요: $logOut / $logErr"
  Get-Content -LiteralPath $logErr -Tail 10 -ErrorAction SilentlyContinue
  exit 1
}

if ($Action -eq 'stop') {
  $listeners = @(Get-Listeners)
  if ($listeners.Count -eq 0) {
    Write-Host "[중지] 실행 중인 서버가 없습니다."
    exit 0
  }
  foreach ($c in $listeners) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'src[\\/]server\.js') {
      Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
    } else {
      Write-Host "[경고] 포트 $port 점유 프로세스가 라이브러리 서버가 아닙니다: PID $($c.OwningProcess) $($p.Name)"
    }
  }
  Start-Sleep -Seconds 1
  if (@(Get-Listeners).Count -eq 0) {
    Write-Host "[중지] 서버를 중지했습니다."
    exit 0
  }
  Write-Host "[실패] 포트 $port 이(가) 아직 사용 중입니다."
  exit 1
}

$st = Get-ServerStatus
if (@($st.Listeners).Count -gt 0) {
  $nodePid = Get-NodeListenerPid @($st.Listeners)
  $apiState = if ($st.Stats) { 'API 정상' } else { 'API 응답 없음' }
  Write-Host "[상태] 실행 중 — PID $nodePid, 포트 $port, $apiState"
  Write-Host "  데이터: $($paths.DataRoot)"
  if ($st.Stats) { Write-Host "  $($st.Stats)" }
} else {
  Write-Host "[상태] 중지됨 (포트 $port 리스너 없음)"
}
