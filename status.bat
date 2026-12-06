@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Estado - Minecraft Bedrock Server Manager V2
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )

node backend\src\cli.js panel status
echo.
node backend\src\cli.js server status
echo.
node backend\src\cli.js health
echo.
pause
exit /b 0
