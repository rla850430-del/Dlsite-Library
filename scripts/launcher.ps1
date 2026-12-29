# DLsite Library 수동 실행기 (시작 / 중지 / 상태)
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\launcher.ps1 start|stop|status [-NoBrowser]
#       또는 루트의 Start-DLsiteLibrary.cmd / Stop-DLsiteLibrary.cmd / Status-DLsiteLibrary.cmd
# - 설치형: 데이터 %ProgramData%\DLsiteLibrary\data, 설정 %ProgramData%\DLsiteLibrary\config.json (기본 포트 8787, 브라우저는 http://localhost:<port>)
# - 개발/스토리지 서버: 데이터 <루트>\data, 설정 <루트>\config.json (기본 브라우저 http://192.168.0.30:<port>)
# - config.json 의 public_url 을 지정하면 여는 주소를 바꿀 수 있다.
# - 포트는 관리 화면(관리 → 서버 설정) 또는 config.json 의 port 로 바꾼다. 실행 중인 서버는 server.state.json 으로도 찾는다.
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
$probeHost = Get-DlibProbeHost $cfg
$logOut = Join-Path $paths.DataRoot 'server.out.log'
$logErr = Join-Path $paths.DataRoot 'server.err.log'

function Get-BaseUrl {
  param([int]$TargetPort)
  return "http://${probeHost}:$TargetPort"
}

function Get-ViewerUrl {
  param([int]$TargetPort)
  if ("$($cfg['public_url'])" -ne '') { return "$($cfg['public_url'])" }
  if ($paths.Installed) { return "http://localhost:$TargetPort" }
  return "http://192.168.0.30:$TargetPort"
}

function Open-Viewer {
  param([int]$TargetPort)
  if ($NoBrowser) { return }
  $url = Get-ViewerUrl $TargetPort
  try {
    Start-Process $url | Out-Null
    Write-Host "  브라우저: $url 열기"
  } catch {
    Write-Host "  브라우저를 자동으로 열지 못했습니다. 직접 접속하세요: $url"
  }
}

function Get-Listeners {
  param([int]$TargetPort = $port)
  Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue
}

function Get-NodeListenerPid {
  param($listeners)
  foreach ($c in $listeners) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and $p.Name -eq 'node.exe' -and "$($p.CommandLine)" -match 'src[\\/]server\.js') {
      return [int]$c.OwningProcess
    }
  }
  return $null
}

function Get-ServerStatus {
  param([int]$TargetPort = $port)
  $listeners = @(Get-Listeners -TargetPort $TargetPort)
  $stats = $null
  if ($listeners.Count -gt 0) {
    try {
      $resp = Invoke-WebRequest -Uri "$(Get-BaseUrl $TargetPort)/api/v1/stats" -UseBasicParsing -TimeoutSec 5
      if ($resp.StatusCode -eq 200) { $stats = $resp.Content }
    } catch { }
  }
  return [pscustomobject]@{ Listeners = $listeners; Stats = $stats }
}

if ($Action -eq 'start') {
  # 1) 실행 중인 서버가 남긴 상태 파일(server.state.json)로 확인 — config.json 포트를 바꾼 뒤에도 이중 기동 방지
  $inst = Get-DlibInstanceState $paths
  if ($inst) {
    $stInst = Get-ServerStatus -TargetPort $inst.Port
    $nodePid = Get-NodeListenerPid @($stInst.Listeners)
    if ($nodePid) {
      Write-Host "[시작] 이미 실행 중입니다. (PID $nodePid, 포트 $($inst.Port))"
      if ($stInst.Stats) { Write-Host "  $($stInst.Stats)" }
      if ($inst.Port -ne $port) {
        Write-Host "  [참고] 설정(config.json)의 포트는 $port 입니다. 새 포트로 옮기려면 Stop-DLsiteLibrary.cmd 후 다시 시작하세요."
      }
      Open-Viewer $inst.Port
      exit 0
    }
  }

  $st = Get-ServerStatus
  $currentListeners = @($st.Listeners)
  if ($currentListeners.Count -gt 0) {
    $nodePid = Get-NodeListenerPid $currentListeners
    if ($nodePid) {
      Write-Host "[시작] 이미 실행 중입니다. (PID $nodePid, 포트 $port)"
      if ($st.Stats) { Write-Host "  $($st.Stats)" }
      Open-Viewer $port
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
    $viewerUrl = Get-ViewerUrl $port
    Write-Host "[시작] DLsite Library API 서버가 실행 중입니다."
    Write-Host "  주소: $viewerUrl   (로컬: $(Get-BaseUrl $port))"
    Write-Host "  PID: $nodePid"
    Write-Host "  데이터: $($paths.DataRoot)"
    Write-Host "  로그: $logOut / $logErr"
    Write-Host "  중지: Stop-DLsiteLibrary.cmd"
    Open-Viewer $port
    exit 0
  }

  Write-Host "[실패] 서버가 시작되지 않았습니다. 로그를 확인하세요: $logOut / $logErr"
  Get-Content -LiteralPath $logErr -Tail 10 -ErrorAction SilentlyContinue
  exit 1
}

if ($Action -eq 'stop') {
  $targets = New-Object System.Collections.Generic.List[int]
  $listeners = @(Get-Listeners)
  foreach ($c in $listeners) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
    if ($p -and $p.Name -eq 'node.exe' -and "$($p.CommandLine)" -match 'src[\\/]server\.js') {
      if (-not $targets.Contains([int]$c.OwningProcess)) { $targets.Add([int]$c.OwningProcess) }
    } else {
      Write-Host "[경고] 포트 $port 점유 프로세스가 라이브러리 서버가 아닙니다: PID $($c.OwningProcess) $($p.Name)"
    }
  }
  # 설정 포트가 바뀐 뒤에도 실제 실행 중인 서버(상태 파일)는 함께 중지한다.
  $inst = Get-DlibInstanceState $paths
  if ($inst -and -not $targets.Contains([int]$inst.Pid)) { $targets.Add([int]$inst.Pid) }

  if ($targets.Count -eq 0) {
    if ($listeners.Count -eq 0) {
      Write-Host "[중지] 실행 중인 서버가 없습니다."
      exit 0
    }
    Write-Host "[실패] 포트 $port 을(를) 중지하지 못했습니다."
    exit 1
  }

  foreach ($targetPid in $targets) {
    Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 1
  $stillAlive = @($targets | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  $remainingListeners = @(Get-Listeners)
  $instAfter = Get-DlibInstanceState $paths
  if ($remainingListeners.Count -eq 0 -and $stillAlive.Count -eq 0 -and -not $instAfter) {
    Write-Host "[중지] 서버를 중지했습니다."
    exit 0
  }
  Write-Host "[실패] 서버가 아직 실행 중입니다. (포트 $port, 남은 PID: $($stillAlive -join ', '))"
  exit 1
}

$inst = Get-DlibInstanceState $paths
$probePort = $port
if ($inst) { $probePort = [int]$inst.Port }
$st = Get-ServerStatus -TargetPort $probePort
if (@($st.Listeners).Count -gt 0) {
  $nodePid = Get-NodeListenerPid @($st.Listeners)
  $apiState = if ($st.Stats) { 'API 정상' } else { 'API 응답 없음' }
  Write-Host "[상태] 실행 중 — PID $nodePid, 포트 $probePort, $apiState"
  if ($probePort -ne $port) { Write-Host "  [참고] 설정(config.json)의 포트는 $port 입니다. 적용하려면 Stop 후 Start 하세요." }
  Write-Host "  데이터: $($paths.DataRoot)"
  if ($st.Stats) { Write-Host "  $($st.Stats)" }
} else {
  Write-Host "[상태] 중지됨 (포트 $probePort 리스너 없음)"
}
