# DLsite Library 트레이 아이콘 — 서버 가동 여부를 아이콘·툴팁으로 표시하고 시작/중지/웹 열기/종료를 메뉴로 제공한다.
# 사용: powershell -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File scripts\tray.ps1
#       -StatusOnly 를 주면 트레이 아이콘 없이 현재 상태만 한 줄로 출력한다(진단·테스트용).
param([switch]$StatusOnly)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$paths = Get-DlibPaths
$cfg = Get-DlibConfig $paths
$port = [int]$cfg['port']
$launcher = Join-Path $PSScriptRoot 'launcher.ps1'
$stopTray = Join-Path $PSScriptRoot 'stop-tray.ps1'

function Get-ServerState {
  # 관리 화면에서 포트를 바꾸면 config.json 과 server.state.json 이 바뀌므로 매번 다시 읽는다.
  $cfgNow = Get-DlibConfig $paths
  $portNow = [int]$cfgNow['port']
  $inst = Get-DlibInstanceState $paths
  if ($inst) { $portNow = [int]$inst.Port }
  $probeHost = Get-DlibProbeHost $cfgNow
  $baseNow = "http://${probeHost}:$portNow"
  $apiOk = $false
  try {
    $resp = Invoke-WebRequest -Uri "$baseNow/api/v1/stats" -UseBasicParsing -TimeoutSec 2
    if ($resp.StatusCode -eq 200) { $apiOk = $true }
  } catch { }
  $portOpen = $false
  if (-not $apiOk) {
    $client = $null
    try {
      $client = New-Object System.Net.Sockets.TcpClient
      $iar = $client.BeginConnect($probeHost, $portNow, $null, $null)
      if ($iar.AsyncWaitHandle.WaitOne(300)) {
        $client.EndConnect($iar)
        $portOpen = $true
      }
    } catch {
      $portOpen = $false
    } finally {
      if ($client) { try { $client.Close() } catch { } }
    }
  }
  $state = if ($apiOk) { 'running' } elseif ($portOpen) { 'unresponsive' } else { 'stopped' }
  return [pscustomobject]@{ State = $state; Port = $portNow; BaseUrl = $baseNow }
}

$st0 = Get-ServerState
if ($StatusOnly) {
  Write-Output ("state={0} port={1} base={2}" -f $st0.State, $st0.Port, $st0.BaseUrl)
  exit 0
}

# 단일 인스턴스만 허용
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\DLsiteLibraryTray', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function New-DotIcon {
  param([System.Drawing.Color]$Color)
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush $Color
  $g.FillEllipse($brush, 1, 1, 14, 14)
  $g.Dispose()
  $brush.Dispose()
  $hicon = $bmp.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($hicon)
  $bmp.Dispose()
  return $icon
}

$script:iconRunning = New-DotIcon ([System.Drawing.Color]::FromArgb(48, 196, 120))
$script:iconUnresponsive = New-DotIcon ([System.Drawing.Color]::FromArgb(240, 180, 60))
$script:iconStopped = New-DotIcon ([System.Drawing.Color]::FromArgb(150, 160, 175))

$script:notify = New-Object System.Windows.Forms.NotifyIcon
$script:menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:miStatus = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miStatus.Enabled = $false
$script:miOpen = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miOpen.Text = '웹 뷰어 열기'
$script:miStart = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miStart.Text = '서버 시작'
$script:miStop = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miStop.Text = '서버 중지'
$script:miSep = New-Object System.Windows.Forms.ToolStripSeparator
$script:miQuit = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miQuit.Text = '트레이 아이콘 종료 (서버는 유지)'
$script:miStopQuit = New-Object System.Windows.Forms.ToolStripMenuItem
$script:miStopQuit.Text = '서버 중지 후 트레이 종료'
[void]$script:menu.Items.Add($script:miStatus)
[void]$script:menu.Items.Add($script:miOpen)
[void]$script:menu.Items.Add($script:miStart)
[void]$script:menu.Items.Add($script:miStop)
[void]$script:menu.Items.Add($script:miSep)
[void]$script:menu.Items.Add($script:miQuit)
[void]$script:menu.Items.Add($script:miStopQuit)
$script:notify.ContextMenuStrip = $script:menu
$script:notify.Visible = $true
$script:notify.Text = "DLsite Library (포트 $($st0.Port))"

function Update-Tray {
  $s = Get-ServerState
  $p = $s.Port
  switch ($s.State) {
    'running' {
      $script:notify.Icon = $script:iconRunning
      $script:notify.Text = "DLsite Library — 실행 중 (포트 $p)"
      $script:miStatus.Text = "● 실행 중 · 포트 $p"
    }
    'unresponsive' {
      $script:notify.Icon = $script:iconUnresponsive
      $script:notify.Text = "DLsite Library — 응답 없음 (포트 $p)"
      $script:miStatus.Text = "● 응답 없음 · 포트 $p (포트는 열려 있음)"
    }
    default {
      $script:notify.Icon = $script:iconStopped
      $script:notify.Text = "DLsite Library — 중지됨 (포트 $p)"
      $script:miStatus.Text = "○ 중지됨 · 포트 $p"
    }
  }
  $script:miOpen.Enabled = $true
  $script:miStart.Enabled = ($s.State -ne 'running')
  $script:miStart.Text = if ($s.State -eq 'running') { '서버 시작 (이미 실행 중)' } else { '서버 시작' }
  $script:miStop.Enabled = ($s.State -ne 'stopped')
  $script:miStopQuit.Enabled = ($s.State -ne 'stopped')
}

function Invoke-Launcher {
  param([string[]]$LauncherArgs)
  try {
    $argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $launcher + '" ' + ($LauncherArgs -join ' ')
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argLine -WindowStyle Hidden | Out-Null
  } catch { }
}

$script:miOpen.Add_Click({
  Invoke-Launcher @('start')
  Start-Sleep -Milliseconds 1200
  Update-Tray
})
$script:miStart.Add_Click({
  Invoke-Launcher @('start', '-NoBrowser')
  Start-Sleep -Milliseconds 1500
  Update-Tray
})
$script:miStop.Add_Click({
  Invoke-Launcher @('stop')
  Start-Sleep -Milliseconds 1200
  Update-Tray
})
$script:miQuit.Add_Click({
  $script:notify.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})
$script:miStopQuit.Add_Click({
  Invoke-Launcher @('stop')
  Start-Sleep -Milliseconds 800
  $script:notify.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})
$script:notify.Add_DoubleClick({
  Invoke-Launcher @('start')
  Start-Sleep -Milliseconds 1200
  Update-Tray
})

$script:timer = New-Object System.Windows.Forms.Timer
$script:timer.Interval = 3000
$script:timer.Add_Tick({ Update-Tray })
Update-Tray
$script:timer.Start()
$ctx = New-Object System.Windows.Forms.ApplicationContext
try {
  [System.Windows.Forms.Application]::Run($ctx)
} finally {
  try { $script:timer.Stop(); $script:timer.Dispose() } catch { }
  try { $script:notify.Visible = $false; $script:notify.Dispose(); $script:menu.Dispose() } catch { }
  try { $mutex.ReleaseMutex() } catch { }
  try { $mutex.Dispose() } catch { }
}
