# Windows 기본 폴더 선택 창(Shell.Application.BrowseForFolder)을 띄우고 결과를 JSON 한 줄로 출력한다.
# 사용: powershell -NoProfile -STA -ExecutionPolicy Bypass -File scripts\pick-folder.ps1 [-Title "..."]
param([string]$Title = '스캔할 폴더 선택')
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $shell = New-Object -ComObject Shell.Application
  # 0x0051 = BIF_RETURNONLYFSDIRS(0x1) | BIF_EDITBOX(0x10) | BIF_NEWDIALOGSTYLE(0x40)
  $folder = $shell.BrowseForFolder(0, $Title, 0x0051, 0)
  if ($null -eq $folder) {
    [Console]::Out.WriteLine('{"selected":false}')
  } else {
    $result = [ordered]@{ selected = $true; path = "$($folder.Self.Path)" }
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
