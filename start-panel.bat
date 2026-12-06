@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Panel - Minecraft Bedrock Server Manager V2
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. Ejecuta install.bat. & pause & exit /b 1 )
if not exist "backend\src\cli.js" (
  echo [ERROR] No se encuentra backend\src\cli.js
  echo         Extrae el proyecto completo desde el ZIP antes de ejecutarlo.
  pause
  exit /b 1
)

node backend\src\cli.js panel start --bg
if errorlevel 1 (
  echo.
  echo [ERROR] El panel no arranco. Lee el mensaje de arriba:
  echo         - Si el puerto esta ocupado, cambia panel.port en config\panel.json
  echo         - El registro completo esta en logs\panel\panel-run.log
  pause
  exit /b 1
)

echo.
echo Puedes cerrar esta ventana; el panel sigue en segundo plano.
timeout /t 3 >nul
exit /b 0
