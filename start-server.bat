@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Servidor Bedrock - iniciando
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. Ejecuta install.bat. & pause & exit /b 1 )

echo Iniciando Bedrock Dedicated Server (lo gestiona el panel)...
node backend\src\cli.js server start --wait
if errorlevel 1 (
  echo.
  echo No se pudo iniciar. Consulta docs\TROUBLESHOOTING.md o ejecuta status.bat
  pause
  exit /b 1
)
echo.
echo Servidor en linea. Los jugadores conectan desde Minecraft: Jugar - Servidores.
echo (Puedes cerrar esta ventana; el servidor sigue en marcha gestionado por el panel.)
timeout /t 3 >nul
exit /b 0
