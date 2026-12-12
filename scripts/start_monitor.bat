@echo off
setlocal
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONUTF8=1"
set "SCRIPT_DIR=%~dp0"
set "MONITOR_SCRIPT=%SCRIPT_DIR%..\monitor\start_monitor.ps1"

if not exist "%MONITOR_SCRIPT%" (
  echo [ERROR] start_monitor.ps1 not found at "%MONITOR_SCRIPT%"
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%MONITOR_SCRIPT%" %*
endlocal
