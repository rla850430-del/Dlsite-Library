# 공용 경로·설정 해석 (launcher.ps1 · start-server.ps1 공용)
# - 설치형: 앱 폴더에 runtime\node.exe 가 있음 → 데이터 %ProgramData%\DLsiteLibrary\data, 설정 %ProgramData%\DLsiteLibrary\config.json
# - 개발/스토리지 서버: 저장소 루트에서 직접 실행 → 데이터 <루트>\data, 설정 <루트>\config.json (없으면 기본값)
# 환경변수 DLIB_DATA_DIR / DLIB_CONFIG 로 데이터·설정 위치를 바꿀 수 있고, DLIB_HOST / DLIB_PORT 는 설정 파일보다 우선한다.
function Get-DlibPaths {
  $root = Split-Path -Parent $PSScriptRoot
  $installed = Test-Path -LiteralPath (Join-Path $root 'runtime\node.exe')
  if ($env:DLIB_DATA_DIR) {
    $dataRoot = $env:DLIB_DATA_DIR
  } elseif ($installed) {
    $dataRoot = Join-Path $env:ProgramData 'DLsiteLibrary\data'
  } else {
    $dataRoot = Join-Path $root 'data'
  }
  $baseDir = Split-Path -Parent $dataRoot
  if ($env:DLIB_CONFIG) {
    $configPath = $env:DLIB_CONFIG
  } else {
    $configPath = Join-Path $baseDir 'config.json'
  }
  return [pscustomobject]@{
    Root       = $root
    Installed  = $installed
    DataRoot   = $dataRoot
    BaseDir    = $baseDir
    ConfigPath = $configPath
  }
}

function Get-DlibConfig {
  param($Paths)
  $cfg = @{
    host             = '0.0.0.0'
    port             = 8787
    admin_token      = ''
    translations_dir = ''
    backup_dir       = ''
    public_url       = ''
  }
  if (Test-Path -LiteralPath $Paths.ConfigPath) {
    try {
      $raw = Get-Content -LiteralPath $Paths.ConfigPath -Raw -Encoding UTF8
      $j = $raw | ConvertFrom-Json
      foreach ($k in @('host', 'port', 'admin_token', 'translations_dir', 'backup_dir', 'public_url')) {
        $v = $j.$k
        if ($null -ne $v -and "$v".Trim() -ne '') { $cfg[$k] = "$v".Trim() }
      }
    } catch {
      Write-Warning "설정 파일을 읽지 못했습니다: $($Paths.ConfigPath) ($($_.Exception.Message))"
    }
  }
  if ($env:DLIB_HOST) { $cfg['host'] = $env:DLIB_HOST }
  if ($env:DLIB_PORT) { $cfg['port'] = $env:DLIB_PORT }
  $portNum = 0
  if ([int]::TryParse("$($cfg['port'])", [ref]$portNum) -and $portNum -ge 1 -and $portNum -le 65535) {
    $cfg['port'] = $portNum
  } else {
    $cfg['port'] = 8787
  }
  return $cfg
}

# 서버가 실제로 수신 대기하는 주소(0.0.0.0 / :: 이면 상태 확인은 127.0.0.1 로)
function Get-DlibProbeHost {
  param($Config)
  $h = "$($Config['host'])"
  if ($h -eq '0.0.0.0' -or $h -eq '::' -or $h -eq '*') { return '127.0.0.1' }
  return $h
}
