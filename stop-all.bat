@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Detener todo - Minecraft Bedrock Server Manager V2
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )

echo Deteniendo el servidor Bedrock (cierre limpio, guarda el mundo)...
node backend\src\cli.js server stop

echo Deteniendo el panel...
node backend\src\cli.js panel stop

REM Red de seguridad: si algo quedo colgado de una sesion anterior, se cierra por nombre de ventana
taskkill /FI "WINDOWTITLE eq Panel Bedrock Server Manager*" /T /F >nul 2>&1

echo Todo detenido.
timeout /t 2 >nul
exit /b 0
