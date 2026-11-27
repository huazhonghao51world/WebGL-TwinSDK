@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 面板已在运行则直接打开浏览器，否则后台启动面板（最小化窗口）后打开
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:5099/api/status | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  start "service-panel" /min node "%~dp0server.js"
  timeout /t 2 /nobreak >nul
)
start "" http://127.0.0.1:5099
