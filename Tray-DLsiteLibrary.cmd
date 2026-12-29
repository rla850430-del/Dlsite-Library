@echo off
setlocal
rem DLsite Library 트레이 아이콘 실행 (서버 가동 여부 표시·시작/중지/종료 메뉴)
start "" powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\tray.ps1"
