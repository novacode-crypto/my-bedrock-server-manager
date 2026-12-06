@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )
node backend\src\cli.js server restart
if errorlevel 1 (
  echo Fallo el reinicio. Mira docs\TROUBLESHOOTING.md
  pause
  exit /b 1
)
timeout /t 2 >nul
exit /b 0
