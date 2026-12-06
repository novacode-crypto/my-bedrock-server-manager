@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Abrir panel - Minecraft Bedrock Server Manager V2
cd /d "%~dp0"

where node >nul 2>&1 || ( echo [ERROR] Node.js no encontrado. Ejecuta install.bat. & pause & exit /b 1 )

REM Si el panel no esta en marcha, lo inicia en segundo plano (sin mensajes)
node backend\src\cli.js panel start --bg >nul 2>&1

REM Abre la URL real configurada en config\panel.json
for /f "tokens=*" %%U in ('node backend\src\cli.js panel url') do start "" %%U
exit /b 0
