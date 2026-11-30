@echo off
chcp 65001 >nul
title Reset XueDaoDao Database
cd /d "%~dp0.."

set MYSQL="C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
set PASS=CHANGE_ME

echo ============================================
echo   Rebuild database xuedaodao_edu
echo ============================================
echo.

%MYSQL% -uroot -p%PASS% --default-character-set=utf8mb4 < "%~dp0schema.sql"
if errorlevel 1 (
  echo [ERROR] schema import failed. Check MySQL password in this script.
  pause
  exit /b 1
)

echo [INFO] Seeding demo data ...
cd /d "%~dp0..\backend"
python seed.py

echo.
echo [OK] Database rebuilt successfully.
pause
