# DLsite Library Windows 방화벽 규칙(사설 네트워크 전용) 관리
# 사용(관리자): powershell -NoProfile -ExecutionPolicy Bypass -File scripts\firewall.ps1 [-Port <포트>] [-Remove] [-Elevate]
# - 규칙 이름: "DLsite Library (Private)" — 포트가 바뀌어도 이름은 그대로 두고 localport 만 갱신한다.
# - -Port 생략 시 config.json 의 port 를 사용한다.
# - -Elevate: 관리자 권한이 없으면 서버 PC 화면에 UAC 확인 창을 띄워 관리자 권한으로 다시 실행한다.
# - -Remove: 규칙 삭제(제거 프로그램에서 사용).
param(
  [int]$Port = 0,
  [switch]$Remove,
  [switch]$Elevate
)
$ErrorActionPreference = 'Stop'
$ruleName = 'DLsite Library (Private)'
$legacyNames = @('DLsite Library (TCP 8787, Private)', 'DLsite Library API (TCP 8787, Private)')

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
  if ($Elevate) {
    $argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '"'
    if ($Remove) { $argLine += ' -Remove' }
    if ($Port -gt 0) { $argLine += " -Port $Port" }
    try {
      $child = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -WindowStyle Hidden -PassThru -Wait
      exit $child.ExitCode
    } catch {
      [Console]::Error.WriteLine("관리자 권한을 얻지 못했습니다(UAC 취소 또는 실패): $($_.Exception.Message)")
      exit 3
    }
  }
  [Console]::Error.WriteLine('방화벽 규칙을 변경하려면 관리자 권한이 필요합니다. (-Elevate 로 UAC 요청)')
  exit 2
}

if (-not $Remove -and $Port -le 0) {
  . (Join-Path $PSScriptRoot 'common.ps1')
  $paths = Get-DlibPaths
  $cfg = Get-DlibConfig $paths
  $Port = [int]$cfg['port']
}
if (-not $Remove -and ($Port -lt 1 -or $Port -gt 65535)) {
  [Console]::Error.WriteLine("포트 값이 올바르지 않습니다: $Port")
  exit 2
}

# 기존 규칙(새 이름 + 예전 이름들)을 지우고 새 포트로 다시 추가한다. 없는 규칙 삭제 실패는 무시한다.
$prev = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
foreach ($name in (@($ruleName) + $legacyNames)) {
  & netsh.exe advfirewall firewall delete rule name="$name" 2>$null | Out-Null
}
$ErrorActionPreference = $prev

if ($Remove) {
  Write-Output '방화벽 규칙을 삭제했습니다.'
  exit 0
}
& netsh.exe advfirewall firewall add rule name="$ruleName" dir=in action=allow protocol=TCP localport=$Port profile=private | Out-Null
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("방화벽 규칙을 추가하지 못했습니다. (netsh exit $LASTEXITCODE)")
  exit 1
}
Write-Output "방화벽 규칙 갱신: $ruleName — TCP $Port, 사설(Private) 네트워크만"
exit 0
