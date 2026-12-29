# 관리 화면에서 포트를 바꾼 뒤 서버를 재기동하는 도우미 (server.js 가 숨김 프로세스로 실행)
# 사용: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restart-server.ps1 -OldPid <PID> -NewPort <포트> [-OldPort <포트>] [-ConfigPath <config.json>] [-Detached]
# - -Detached 없이 실행되면 Start-Process 로 분리된 같은 스크립트(-Detached)를 띄우고 바로 끝난다.
#   (node 가 직접 띄운 자식 프로세스는 node 가 종료될 때 함께 정리되므로, 실제 재기동은 분리된 프로세스가 맡는다.)
# - 응답이 브라우저에 도착할 시간을 잠시 기다린 뒤 이전 node 프로세스를 종료한다.
# - launcher.ps1 start -NoBrowser 로 새 포트(config.json) 서버를 다시 띄우고, 방화벽 규칙도 새 포트로 갱신(-Elevate, 필요 시 UAC).
# - 결과는 <데이터 폴더>\port-change.log 에 남긴다.
param(
  [Parameter(Mandatory = $true)][int]$OldPid,
  [int]$OldPort = 0,
  [int]$NewPort = 0,
  [string]$ConfigPath = '',
  [switch]$Detached
)
$ErrorActionPreference = 'Continue'
if (-not $Detached) {
  $argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '"' +
    ' -OldPid ' + $OldPid + ' -OldPort ' + $OldPort + ' -NewPort ' + $NewPort +
    ' -ConfigPath "' + $ConfigPath + '" -Detached'
  try {
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argLine -WindowStyle Hidden | Out-Null
  } catch { }
  exit 0
}
if ($ConfigPath -ne '') { $env:DLIB_CONFIG = $ConfigPath }
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-DlibPaths
$dataRoot = $paths.DataRoot
$log = Join-Path $dataRoot 'port-change.log'
function Write-PortLog {
  param([string]$Message)
  try {
    if (-not (Test-Path -LiteralPath $dataRoot)) { New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null }
    Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
  } catch { }
}

try {
  Write-PortLog "포트 변경 재시작 시작: oldPort=$OldPort newPort=$NewPort oldPid=$OldPid config=$ConfigPath"
  # 응답이 브라우저에 전달되고 페이지가 안내를 표시할 때까지 잠시 여유를 둔다.
  Start-Sleep -Milliseconds 1500

  # 1) 이전 서버 프로세스 종료(정상 종료 잠깐 대기 후 강제 종료)
  $old = Get-Process -Id $OldPid -ErrorAction SilentlyContinue
  if ($old) {
    for ($i = 0; $i -lt 30; $i++) {
      if ($old.HasExited) { break }
      Start-Sleep -Milliseconds 100
      $old.Refresh()
    }
    if (-not $old.HasExited) {
      try {
        Stop-Process -Id $OldPid -Force -ErrorAction Stop
        Write-PortLog "이전 서버 프로세스를 종료했습니다: PID $OldPid"
      } catch {
        Write-PortLog "이전 서버 프로세스 종료 실패(PID $OldPid): $($_.Exception.Message)"
      }
    }
  } else {
    Write-PortLog "이전 서버 프로세스가 이미 없습니다: PID $OldPid"
  }
  Start-Sleep -Milliseconds 300

  # 2) 새 포트로 서버 시작 (launcher 가 config.json 을 읽는다)
  $launcher = Join-Path $PSScriptRoot 'launcher.ps1'
  Write-PortLog "launcher start -NoBrowser 실행 (newPort=$NewPort)"
  $startOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $launcher start -NoBrowser 2>&1 | Out-String
  Write-PortLog ("launcher 결과: " + (($startOut -replace '\s+', ' ').Trim()))

  # 3) 방화벽 규칙을 새 포트로 갱신(관리자 권한이 없으면 UAC 확인 창을 띄운다)
  #    host 가 로컬 전용(127.0.0.1/localhost/::1)이면 외부 접속이 없으므로 방화벽 규칙은 건드리지 않는다.
  $cfgNow = Get-DlibConfig $paths
  $hostNow = "$($cfgNow['host'])"
  $fw = Join-Path $PSScriptRoot 'firewall.ps1'
  if ((Test-Path -LiteralPath $fw) -and $NewPort -gt 0 -and @('127.0.0.1', 'localhost', '::1') -notcontains $hostNow) {
    $fwOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $fw -Port $NewPort -Elevate 2>&1 | Out-String
    $fwCode = $LASTEXITCODE
    Write-PortLog ("방화벽 규칙 갱신(포트 $NewPort): exit=$fwCode " + (($fwOut -replace '\s+', ' ').Trim()))
  } else {
    Write-PortLog "방화벽 규칙 갱신 생략(host=$hostNow)"
  }
  Write-PortLog '포트 변경 재시작 완료'
} catch {
  Write-PortLog "포트 변경 재시작 오류: $($_.Exception.Message)"
}
exit 0
