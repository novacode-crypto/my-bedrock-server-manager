@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Setup / Reparacion - Minecraft Bedrock Server Manager V2
cd /d "%~dp0"

echo.
echo  Setup y reparacion (NO borra datos, NO sobrescribe el servidor):
echo   - Recrea carpetas y configuracion que falten
echo   - Comprueba Node.js y el backend
echo   - Ejecuta el diagnostico de salud
echo.
set /p "CONF=Continuar? (S/N): "
if /i not "%CONF%"=="S" exit /b 0

where node >nul 2>&1 || (
  echo [ERROR] Node.js no esta instalado. Ejecuta install.bat.
  exit /b 1
)
if exist "backend\src\cli.js" node backend\src\cli.js setup-init
if not exist "config\panel.json" (
  if exist "config\panel.example.json" copy /y "config\panel.example.json" "config\panel.json" >nul
)
echo.
node backend\src\cli.js health
echo.
echo Listo. Si hay avisos, revisa docs\TROUBLESHOOTING.md o el tutorial del panel.
pause
exit /b 0
