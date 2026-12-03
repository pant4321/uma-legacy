@echo off
setlocal
cd /d "%~dp0"
node scripts\sync.mjs %*
if errorlevel 1 (
  echo.
  echo Sync failed. Press any key to close...
  pause >nul
  exit /b 1
)
timeout /t 2 /nobreak >nul
