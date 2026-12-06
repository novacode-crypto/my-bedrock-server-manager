@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Minecraft Bedrock Server Manager V2 - todo en marcha
cd /d "%~dp0"

echo ==================================================
echo   Minecraft Bedrock Server Manager V2 - Arranque completo
echo ==================================================
echo.

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. Ejecuta install.bat. & pause & exit /b 1 )

echo [1/2] Panel de administracion...
node backend\src\cli.js panel start --bg
if errorlevel 1 (
  echo.
  echo [ERROR] El panel no arranco. Lee el mensaje de arriba.
  echo         Registro tecnico: logs\panel\panel-run.log
  pause
  exit /b 1
)
echo.

echo [2/2] Servidor Bedrock...
node backend\src\cli.js server start --wait
if errorlevel 1 (
  echo.
  echo [AVISO] El panel esta en marcha, pero el servidor no llego a "Server started".
  echo         Puedes reintentarlo con start-server.bat o desde el panel.
  echo         Diagnostico: status.bat
  pause
  exit /b 1
)
echo.

echo ==================================================
echo   Todo en marcha
echo ==================================================
node backend\src\cli.js panel url
echo   - Panel: abre esa direccion en el navegador (tambien open-panel.bat)
echo   - Minecraft: Jugar - Servidores - Anadir servidor (IP y puerto arriba)
echo   - Para detenerlo todo: stop-all.bat
echo.
echo Puedes cerrar esta ventana; el panel y el servidor siguen en marcha.
timeout /t 5 >nul
exit /b 0
