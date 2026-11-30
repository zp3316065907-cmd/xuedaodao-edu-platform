@echo off
chcp 65001 >nul
cd /d "%~dp0"

REM Locate a real local Python (avoid the Microsoft Store alias)
set "PY=C:\Users\25776\.workbuddy\binaries\python\versions\3.13.12\python.exe"
if not exist "%PY%" set "PY=python"

"%PY%" app.py
pause
