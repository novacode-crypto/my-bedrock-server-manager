@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )
node backend\src\cli.js restore
if errorlevel 1 pause
exit /b 0
