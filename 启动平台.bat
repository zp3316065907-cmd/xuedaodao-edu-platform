@echo off
chcp 65001 >nul
title XueDaoDao - Local MySQL Platform
cd /d "%~dp0"

echo ============================================
echo   XueDaoDao Smart Education Platform
echo   Backend: Python + Local MySQL
echo ============================================
echo.

REM Check Python
where python >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Python not found in PATH.
  pause
  exit /b 1
)

REM Start backend (this also serves the frontend at port 8000)
echo [INFO] Starting backend at http://127.0.0.1:8000 ...
start "XueDaoDao Backend" /D "%~dp0backend" cmd /k _start_backend.bat

REM Wait a moment for the server to boot
timeout /t 3 /nobreak >nul

REM Open browser
echo [INFO] Opening browser ...
start "" "http://127.0.0.1:8000"

echo.
echo [OK] Platform started.
echo [TIP] Demo accounts: demo / student / admin   password: demo123
echo [TIP] Close the "XueDaoDao Backend" window to stop the server.
echo.
pause
