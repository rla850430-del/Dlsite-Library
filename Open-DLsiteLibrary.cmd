@echo off
setlocal
rem 서버가 꺼져 있으면 시작하고, 기본 브라우저로 웹 뷰어를 엽니다. (콘솔 창 없이)
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\launcher.ps1" start >nul 2>&1
