; DLsite Library Windows 설치 프로그램 (Inno Setup 6)
; - 앱: {autopf}\DLsiteLibrary (Program Files), 데이터: {commonappdata}\DLsiteLibrary (ProgramData)
; - Node 런타임(runtime\node.exe)과 node_modules(sharp 포함)를 함께 설치한다.
; - 자동 시작(서비스/시작프로그램) 없음 — 트레이 아이콘·시작메뉴/바탕화면 실행기로 수동 시작·중지.
; - 바탕화면에는 항상 실행기 바로가기(트레이 + 서버 시작)를 배치한다.
; 빌드: installer\build-installer.ps1 (ISCC /DMyAppVersion=... /DStageDir=... /DOutputDir=... /DSourceConfig=...)

#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#ifndef StageDir
  #define StageDir "..\dist\setup-stage\app"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif
#ifndef SourceConfig
  #define SourceConfig "config.default.json"
#endif

#define MyAppName "DLsite Library"

[Setup]
AppId={{6D6A5F4B-2E31-4A7D-9A0C-7F3C8E9D1B22}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher=DLsite Library
DefaultDirName={autopf}\DLsiteLibrary
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=DLsiteLibrary-Setup-{#MyAppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\runtime\node.exe
VersionInfoVersion={#MyAppVersion}
VersionInfoProductName={#MyAppName}
VersionInfoDescription={#MyAppName} Setup

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceConfig}"; DestDir: "{commonappdata}\DLsiteLibrary"; DestName: "config.json"; Flags: onlyifdoesntexist uninsneveruninstall

[Dirs]
Name: "{commonappdata}\DLsiteLibrary"; Permissions: users-modify
Name: "{commonappdata}\DLsiteLibrary\data"; Permissions: users-modify

[Icons]
Name: "{group}\DLsite Library 트레이"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\tray.ps1"""; WorkingDir: "{app}"; Comment: "트레이에서 서버 가동 여부 확인·시작·중지·종료"
Name: "{group}\DLsite Library 시작"; Filename: "{app}\Start-DLsiteLibrary.cmd"; WorkingDir: "{app}"; Comment: "서버를 시작하고 웹 뷰어를 엽니다"
Name: "{group}\DLsite Library 중지"; Filename: "{app}\Stop-DLsiteLibrary.cmd"; WorkingDir: "{app}"
Name: "{group}\DLsite Library 상태"; Filename: "{app}\Status-DLsiteLibrary.cmd"; WorkingDir: "{app}"
Name: "{group}\웹 뷰어 열기"; Filename: "{app}\Open-DLsiteLibrary.cmd"; WorkingDir: "{app}"; Comment: "서버가 꺼져 있으면 시작하고 웹 뷰어를 엽니다"
Name: "{group}\설정 파일 편집 (config.json)"; Filename: "{sys}\notepad.exe"; Parameters: """{commonappdata}\DLsiteLibrary\config.json"""
Name: "{group}\사용 안내 (README)"; Filename: "{app}\README.md"
Name: "{group}\오픈소스 라이선스"; Filename: "{app}\THIRD-PARTY-NOTICES.md"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
; 바탕화면 실행기(항상 배치): 트레이 아이콘 + 서버 시작 실행기
Name: "{autodesktop}\DLsite Library"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\tray.ps1"""; WorkingDir: "{app}"; Comment: "트레이에서 서버 가동 여부 확인·시작·중지·종료"
Name: "{autodesktop}\DLsite Library 시작"; Filename: "{app}\Start-DLsiteLibrary.cmd"; WorkingDir: "{app}"; Comment: "서버를 시작하고 웹 뷰어를 엽니다"

[Run]
; Windows 방화벽 규칙(사설 Private 전용)은 scripts\firewall.ps1 이 config.json 의 port 로 설정한다(규칙 이름 고정, 예전 8787 규칙 정리).
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\firewall.ps1"""; Flags: runhidden; RunOnceId: "AddFirewallRule"; StatusMsg: "Windows 방화벽 규칙(사설 네트워크) 설정 중..."
; 설치 완료 화면에서 바로 시작(선택) — 콘솔 창 없이 서버 시작 후 기본 브라우저로 웹 뷰어 열기, 원래 사용자 권한으로 실행
Filename: "{app}\Open-DLsiteLibrary.cmd"; Description: "DLsite Library 서버 시작 및 웹 뷰어 열기"; Flags: postinstall nowait skipifsilent runhidden runasoriginaluser

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\stop-tray.ps1"""; Flags: runhidden; RunOnceId: "StopTray"
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\launcher.ps1"" stop"; Flags: runhidden; RunOnceId: "StopServer"
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\scripts\firewall.ps1"" -Remove"; Flags: runhidden; RunOnceId: "DelFirewall"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"
