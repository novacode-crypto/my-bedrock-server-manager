@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Actualizador de Bedrock (oficial)
cd /d "%~dp0"
where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )
echo.
echo  Actualizador oficial de Bedrock Dedicated Server
echo  - Consulta la version estable en minecraft.net
echo  - Muestra Actual - Nueva y pide confirmacion
echo  - Crea backup "Before Update" automatico
echo  - Conserva mundos, server.properties y permissions.json
echo.
REM Uso avanzado: update-server.bat --zip C:\ruta\bedrock-server-X.Y.Z.W.zip
node backend\src\cli.js update %*
if errorlevel 1 pause
exit /b 0
