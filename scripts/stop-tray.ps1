# 실행 중인 DLsite Library 트레이 아이콘(scripts\tray.ps1) 프로세스를 종료한다. (제거 시·정리용)
# -File 로 실행된 tray.ps1 프로세스만 대상으로 하고, 이 스크립트를 호출한 프로세스(-Command 등)는 건드리지 않는다.
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object {
    $_.ProcessId -ne $PID -and
    $_.CommandLine -and
    $_.CommandLine -notmatch 'stop-tray' -and
    $_.CommandLine -match '-File\s+"?[^"]*scripts[\\/]tray\.ps1"'
  } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
