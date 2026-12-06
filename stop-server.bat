@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Servidor Bedrock - deteniendo
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )
echo Deteniendo Bedrock de forma limpia (guarda el mundo automaticamente)...
node backend\src\cli.js server stop
if errorlevel 1 (
  echo No se pudo detener limpiamente. Revisa el panel o usa stop-all.bat
  pause
  exit /b 1
)
timeout /t 2 >nul
exit /b 0
