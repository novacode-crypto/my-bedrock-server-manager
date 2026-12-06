@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. & exit /b 1 )
REM Uso: backup.bat [nombreMundo]  - sin argumentos abre el selector
node backend\src\cli.js backup %*
if errorlevel 1 (
  echo Backup fallido. Revisa espacio en disco y permisos de backups\.
  pause
  exit /b 1
)
pause
exit /b 0
