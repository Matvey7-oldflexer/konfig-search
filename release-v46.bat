@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\release-v46.ps1" %*
exit /b %ERRORLEVEL%
