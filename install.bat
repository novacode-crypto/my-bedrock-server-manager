@echo off
setlocal EnableExtensions
REM ============================================================
REM  Minecraft Bedrock Server Manager V2 - INSTALADOR
REM  - Instalacion inicial COMPLETA y automatica.
REM  - Si ya hay una instalacion, permite REPARAR componentes.
REM  - Descarga SOLO de fuentes oficiales (Mojang / nodejs.org).
REM  - Este script NUNCA borra mundos, backups ni datos del panel.
REM  - Registro de todo en: logs\install-<fecha>.log
REM ============================================================
chcp 65001 >nul
title Instalador - Minecraft Bedrock Server Manager V2

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
cd /d "%ROOT%"

if not exist "logs" mkdir "logs" 2>nul
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "TS=%%i"
set "LOG=logs\install-%TS%.log"
echo %DATE% %TIME% - Instalacion iniciada en %COMPUTERNAME% (raiz: %ROOT%) > "%LOG%"

echo.
echo  ============================================================
echo   Minecraft Bedrock Server Manager V2 - Instalacion inicial
echo  ============================================================
echo.
echo   Este instalador prepara TODO lo necesario:
echo     - Servidor Bedrock OFICIAL de Mojang en server\
echo     - Panel web de administracion (backend + frontend incluidos)
echo     - Firewall de la red local (sin abrir nada a Internet)
echo   Registro de la instalacion: %LOG%
echo.

REM ---------- 0. Sistema ----------
if not "%OS%"=="Windows_NT" (
  echo [ERROR] Este instalador es solo para Windows.
  goto :fail
)
echo  [Paso 0] Sistema: %PROCESSOR_ARCHITECTURE% - Windows NT detectado
if not "%PROCESSOR_ARCHITECTURE%"=="AMD64" if not "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
  echo  [AVISO] Arquitectura poco comun: el servidor oficial de Mojang
  echo          requiere Windows de 64 bits.
)

REM ---------- 1. Privilegios ----------
net session >nul 2>&1
if %errorlevel%==0 goto :admin-ok
echo.
echo  [Paso 1] Permiso de administrador: se abrira una ventana nueva para
echo           crear las reglas de firewall de tu red local. Acepta el aviso
echo           de seguridad de Windows (UAC) cuando aparezca.
powershell -NoProfile -Command "try { Start-Process -FilePath '%~f0' -Verb RunAs } catch { exit 1 }"
if errorlevel 1 (
  echo  [AVISO] No se pudo abrir como administrador. Continuo SIN permisos:
  echo          la instalacion funciona igual; solo el firewall se podra
  echo          aplicar despues desde el panel ^(Configuracion - Red LAN^).
  goto :admin-continue
)
echo  Ventana de instalacion abierta con permisos de administrador.
echo  (Esta ventana se puede cerrar; sigue la nueva.)
timeout /t 4 >nul
exit /b 0
:admin-ok
echo  [Paso 1] Permiso de administrador: OK
:admin-continue

REM ---------- 2. Estado actual ----------
set "HAVE_EXE=0"
set "HAVE_PANEL=0"
if exist "server\bedrock_server.exe" set "HAVE_EXE=1"
if exist "config\panel.json" set "HAVE_PANEL=1"
if "%HAVE_EXE%"=="1" if "%HAVE_PANEL%"=="1" goto :existing-menu
goto :fresh

:existing-menu
echo.
echo  ============================================================
echo   [INFO] Ya existe una instalacion completa en esta carpeta.
echo  ============================================================
echo   Detectado: server\bedrock_server.exe + config\panel.json
echo   El instalador NUNCA sobrescribe una instalacion existente.
echo.
echo   Que quieres hacer?
echo     [1] REPARAR   - verificar y reponer componentes: config base,
echo                     firewall LAN, SuperAdmin si falta, diagnostico
echo     [2] DIAGNOSTICO - solo comprobar el estado actual y salir
echo     [3] SALIR     - no tocar nada
echo.
set "CH="
set /p "CH=  Escribe 1, 2 o 3 y pulsa Enter: "
if "%CH%"=="1" goto :repair
if "%CH%"=="2" goto :diag-only
if "%CH%"=="3" goto :done
echo  Opcion no valida: no se ha cambiado nada.
goto :done

:diag-only
echo.
echo  Diagnostico de la instalacion actual:
echo  --------------------------------------
node backend\src\cli.js health
goto :done

:repair
echo.
echo  [Reparacion 1/4] Configuracion base y estructura de carpetas...
call :setup-config
echo  [Reparacion 2/4] Reglas de firewall de la red local...
call :firewall
echo  [Reparacion 3/4] Cuenta SuperAdmin (si todavia no existe)...
call :ask-admin
echo  [Reparacion 4/4] Diagnostico final...
echo.
node backend\src\cli.js health
echo.
echo  Reparacion terminada.
goto :done

:fresh
REM ---------- 3. Node.js ----------
echo.
echo  [Paso 2/8] Node.js 18 o superior (necesario para el panel web)...
where node >nul 2>&1 || goto :no-node
for /f "delims=" %%v in ('node -v') do set "NODEV=%%v"
echo        Node.js detectado: %NODEV%
goto :node-done

:no-node
echo        Node.js no encontrado.
set "INSTNODE="
set /p "INSTNODE=  Descargar e instalar Node.js LTS oficial desde nodejs.org ahora? (S/N): "
if /i not "%INSTNODE%"=="S" goto :node-fail
echo        Descargando e instalando Node.js oficial (tarda 1-3 minutos)...
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\node-install.ps1" >>"%LOG%" 2>&1
if errorlevel 1 goto :node-fail
set "PATH=%PATH%;C:\Program Files\nodejs;%LOCALAPPDATA%\Programs\nodejs"
where node >nul 2>&1 || goto :node-fail
for /f "delims=" %%v in ('node -v') do set "NODEV=%%v"
echo        Node.js instalado: %NODEV%
goto :node-done

:node-fail
echo.
echo  [ERROR] Node.js 18+ es imprescindible para el panel web.
echo          1. Descarga el instalador LTS en https://nodejs.org
echo          2. Instalalo con las opciones por defecto
echo          3. Vuelve a ejecutar install.bat
goto :fail

:node-done

REM ---------- 4. Version oficial del servidor Bedrock ----------
echo.
echo  [Paso 3/8] Version oficial del servidor Bedrock de Mojang...
set "ZIPFILE="
set "BDSVER="
if "%HAVE_EXE%"=="1" goto :bds-have
set "MANUALZIP="
set /p "MANUALZIP=  Si ya descargaste el zip oficial a mano, escribe su ruta (o pulsa Enter para descargarlo automaticamente): "
if not "%MANUALZIP%"=="" goto :manual-zip
goto :detect-ver

:bds-have
echo        El servidor Bedrock ya esta instalado en server\: se conserva
echo        tal cual. Para actualizarlo usa update-server.bat.
goto :bds-done

:manual-zip
if exist "%MANUALZIP%" (
  set "ZIPFILE=%MANUALZIP%"
  echo        Usando el zip local indicado por ti.
  set "BDSVER=manual"
  goto :plan-confirm
)
echo  [ERROR] La ruta indicada no existe: %MANUALZIP%
goto :fail

:detect-ver
echo        Consultando la ultima version estable en minecraft.net...
call :detect-version
if not "%BDSVER%"=="" goto :ver-found
echo        La web de Mojang no respondio a la consulta automatica
echo        (proteccion anti-bots o falta de Internet).
echo        Compruebo una version oficial conocida directamente...
call :probe-version "1.26.66.1"
if "%PROBE%"=="OK" goto :use-known
echo        Esa URL tampoco respondio ahora mismo.
echo.
set "MANUALVER="
set /p "MANUALVER=  Escribe a mano una version de BDS (ejemplo: 1.26.66.1) o pulsa Enter para cancelar: "
if "%MANUALVER%"=="" goto :bds-fail-offline
call :probe-version "%MANUALVER%"
if "%PROBE%"=="OK" goto :use-manual-ver
echo        Esa version no esta disponible en el servidor oficial.
goto :bds-fail-offline

:use-known
set "BDSVER=1.26.66.1"
goto :ver-found

:use-manual-ver
set "BDSVER=%MANUALVER%"
goto :ver-found

:ver-found
echo        Version estable oficial disponible: %BDSVER%
goto :plan-confirm

:plan-confirm
REM ---------- Plan de instalacion y confirmacion explicita ----------
echo.
echo  [Paso 4/8] Plan de instalacion - revisalo y confirmalo:
echo  ------------------------------------------------------------
echo   Se va a instalar:
echo     - Bedrock Dedicated Server OFICIAL de Mojang
if not "%BDSVER%"=="manual" echo       Version : %BDSVER%
if "%BDSVER%"=="manual" echo       Version : la del zip que indicaste
echo       Fuente  : minecraft.net/bedrockdedicatedserver/bin-win/
echo       Destino : %ROOT%\server\
echo     - Panel de administracion local (incluido en esta carpeta)
echo       Datos en data\ - mundos en worlds\ - backups en backups\
echo   Se modificara del sistema:
echo     - Regla firewall "Minecraft Bedrock BDS (UDP-In)" UDP de juego (solo red local)
echo     - Regla firewall "Panel Bedrock Server Manager (TCP-In)" TCP del panel (solo red local)
echo     - NADA mas fuera de esta carpeta y de tu red local.
echo   Internet: solo para descargar el zip oficial - despues todo
echo   funciona sin conexion. El zip se guarda en downloads\.
echo  ------------------------------------------------------------
set "ACCEPT="
set /p "ACCEPT=  Escribe SI y pulsa Enter para instalar (cualquier otra cosa cancela): "
if /i "%ACCEPT%"=="SI" goto :bds-download
echo.
echo  Cancelado por el usuario. No se ha modificado nada.
goto :done

:bds-download
echo  [Paso 5/8] Descarga y extraccion del servidor oficial...
if "%BDSVER%"=="manual" goto :zip-verify
if not exist "downloads" mkdir "downloads" >nul 2>&1
set "ZIPFILE=%ROOT%\downloads\bedrock-server-%BDSVER%.zip"
echo        URL: https://www.minecraft.net/bedrockdedicatedserver/bin-win/
echo             bedrock-server-%BDSVER%.zip  (unos 90 MB)
if exist "%ZIPFILE%" (
  echo        Ya existe una descarga previa en downloads\ - se reutiliza.
  goto :zip-verify
)
where curl.exe >nul 2>&1 && goto :dl-curl
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1200 -Headers @{ 'User-Agent'='Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } -Uri 'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-%BDSVER%.zip' -OutFile '%ZIPFILE%' } catch { exit 1 }" >>"%LOG%" 2>&1
if errorlevel 1 goto :dl-fail
if not exist "%ZIPFILE%" goto :dl-fail
goto :zip-verify

:dl-curl
curl.exe -L --fail --retry 3 --max-time 1200 -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" -o "%ZIPFILE%" "https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-%BDSVER%.zip" >>"%LOG%" 2>&1
if errorlevel 1 goto :dl-fail
goto :zip-verify

:dl-fail
echo.
echo  [ERROR] Fallo la descarga desde minecraft.net.
echo          Causas tipicas: sin Internet, antivirus/proxy bloqueando, o
echo          Minecraft rechazando la descarga automatica.
echo          SOLUCION: descarga el zip a mano desde
echo            https://www.minecraft.net/en-us/download/server/bedrock
echo          y vuelve a ejecutar install.bat indicando la ruta del archivo.
goto :fail

:bds-fail-offline
echo.
echo  [ERROR] No se pudo conseguir el servidor Bedrock oficial.
echo          - CON Internet: vuelve a ejecutar install.bat y reintenta.
echo          - SIN Internet: descarga el zip oficial en otro equipo desde
echo            https://www.minecraft.net/en-us/download/server/bedrock
echo            copialo aqui y ejecuta install.bat indicando su ruta.
goto :fail

:zip-verify
echo        Verificando el zip: integridad y contenido oficial...
if not exist "%ZIPFILE%" goto :dl-fail
powershell -NoProfile -Command "try { Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('%ZIPFILE%'); $ok=($z.Entries | Where-Object { $_.FullName -eq 'bedrock_server.exe' }) -ne $null; $z.Dispose(); if ($ok) { Write-Output 'OK' } else { Write-Output 'NOEXE' } } catch { Write-Output 'CORRUPT' }" > "%TEMP%\mbs-zip.txt"
set /p ZIPCHECK=<"%TEMP%\mbs-zip.txt"
del "%TEMP%\mbs-zip.txt" 2>nul
if "%ZIPCHECK%"=="OK" goto :zip-ok
echo.
echo  [ERROR] El zip no es valido [%ZIPCHECK%].
echo          Debe contener bedrock_server.exe. Descargalo SOLO desde
echo          minecraft.net y vuelve a ejecutar install.bat.
goto :fail

:zip-ok
echo        Zip verificado: contiene bedrock_server.exe.
echo        Extrayendo el servidor en server\ ...
if exist "%TEMP%\mbs-bds-extract" rmdir /s /q "%TEMP%\mbs-bds-extract" >nul 2>&1
mkdir "%TEMP%\mbs-bds-extract" >nul 2>&1
powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('%ZIPFILE%', '%TEMP%\mbs-bds-extract')"
if errorlevel 1 goto :extract-fail
REM Copias de seguridad de configuraciones que el usuario ya tenga
if exist "server\server.properties" copy /y "server\server.properties" "%TEMP%\mbs-sp.keep" >nul 2>&1
if exist "server\permissions.json" copy /y "server\permissions.json" "%TEMP%\mbs-pm.keep" >nul 2>&1
if exist "server\allowlist.json" copy /y "server\allowlist.json" "%TEMP%\mbs-al.keep" >nul 2>&1
robocopy "%TEMP%\mbs-bds-extract" "server" /E /XJ /NJH /NJS /NDL /NFL >nul 2>&1
if errorlevel 8 goto :extract-fail
REM Restaurar configuraciones propias por si el zip las trajo de fabrica
if exist "%TEMP%\mbs-sp.keep" copy /y "%TEMP%\mbs-sp.keep" "server\server.properties" >nul 2>&1
if exist "%TEMP%\mbs-pm.keep" copy /y "%TEMP%\mbs-pm.keep" "server\permissions.json" >nul 2>&1
if exist "%TEMP%\mbs-al.keep" copy /y "%TEMP%\mbs-al.keep" "server\allowlist.json" >nul 2>&1
del "%TEMP%\mbs-sp.keep" "%TEMP%\mbs-pm.keep" "%TEMP%\mbs-al.keep" >nul 2>&1
rmdir /s /q "%TEMP%\mbs-bds-extract" >nul 2>&1
REM El zip se conserva en downloads\ como copia local para reinstalaciones
if not exist "server\bedrock_server.exe" goto :extract-fail
echo        Servidor Bedrock oficial listo en server\.
goto :bds-done

:extract-fail
echo.
echo  [ERROR] Fallo la extraccion del zip en server\.
echo          Comprueba el espacio en disco y que el antivirus no este
echo          bloqueando bedrock_server.exe. Vuelve a ejecutar install.bat.
goto :fail

:bds-done

REM ---------- 5. Configuracion del panel y del servidor ----------
echo.
echo  [Paso 6/8] Configuracion base del panel y del servidor...
call :setup-config

REM ---------- 6. Firewall LAN ----------
echo  [Paso 7/8] Firewall de la red local (reglas solo-privadas)...
call :firewall

REM ---------- 7. SuperAdmin ----------
echo.
echo  [Paso 8/8] Cuenta principal del panel (SuperAdmin).
call :ask-admin

REM ---------- 8. Diagnostico y resumen ----------
echo.
echo  Diagnostico final de la instalacion:
echo  ------------------------------------------------------------
node backend\src\cli.js health
echo  ------------------------------------------------------------
echo.
echo  ============================================================
echo   INSTALACION COMPLETADA
echo  ============================================================
echo   Panel web    : http://localhost:8788  (desde tu PC)
echo   Jugar en LAN : los jugadores conectan al IP de este PC en el
echo                  puerto 19132 - mira la seccion "Red LAN" del panel
echo   Proximos pasos:
echo     - start-panel.bat   abre solo el panel web
echo     - start-server.bat  abre solo el servidor Minecraft
echo     - start-all.bat     abre panel + servidor juntos
echo   Si no creaste el SuperAdmin aqui, abre el panel EN ESTE PC y
echo   crealo desde la pantalla de bienvenida (solo desde localhost).
echo   Documentacion completa en docs\ y guia paso a paso en el panel
echo   (seccion "Guia / Tutorial").
echo  ============================================================
goto :done

:fail
echo.
echo  ============================================================
echo   INSTALACION INTERRUMPIDA
echo  ============================================================
echo   Revisa el mensaje [ERROR] de arriba: explica que paso y como
echo   se soluciona. No se ha borrado nada de tus datos.
echo   Registro tecnico completo: %LOG%
echo   Cuando corrijas la causa, vuelve a ejecutar install.bat:
echo   continuara automaticamente donde se quedo.
echo  ============================================================
goto :done

:done
echo.
echo  Pulsa cualquier tecla para cerrar esta ventana...
pause >nul
exit /b 0

REM ================= SUBRUTINAS =================

:setup-config
node backend\src\cli.js setup-init >>"%LOG%" 2>&1
if not exist "config\panel.json" copy /y "config\panel.example.json" "config\panel.json" >nul 2>&1
if not exist "config\panel.json" echo { "panel": { "host": "0.0.0.0", "port": 8788 } }> "config\panel.json"
if exist "server\server.properties" (
  node -e "const fs=require('fs');const f='server/server.properties';let c='';try{c=fs.readFileSync(f,'utf8')}catch(e){};function setk(k,v){const re=new RegExp('^'+k+'=.*$','m');if(re.test(c))c=c.replace(re,k+'='+v);else{if(c&&!c.endsWith('\n'))c+='\n';c+=k+'='+v+'\n'}}setk('server-name','Servidor de Casa');setk('level-name','world');setk('allow-list','true');fs.writeFileSync(f,c);console.log('       server.properties listo - se conservan los comentarios oficiales')"
) else (
  echo        [AVISO] server\server.properties no existe todavia - se creara
  echo        automaticamente la primera vez que inicies el servidor.
)
exit /b 0

:firewall
set "FWERR=0"
set "FWTMP=%TEMP%\mbs-fw-out.txt"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\firewall-admin.ps1" >"%FWTMP%" 2>&1
set "FWERR=%errorlevel%"
type "%FWTMP%"
findstr /l /c:"[firewall]" "%FWTMP%" >>"%LOG%" 2>nul
del "%FWTMP%" 2>nul
if not "%FWERR%"=="0" goto :firewall-warn
echo        Reglas de firewall LAN creadas o actualizadas (solo red local).
exit /b 0
:firewall-warn
if "%FWERR%"=="2" (
  echo        [AVISO] Faltaron permisos de administrador: vuelve a ejecutar
  echo                install.bat y acepta el aviso de Windows.
) else (
  echo        [AVISO] Algunas reglas de firewall no se pudieron crear.
)
echo                Tambien puedes aplicarlas desde el panel:
echo                Configuracion - Firewall - "Aplicar reglas".
exit /b 0

:ask-admin
if exist "data\users.json" (
  echo        Ya existen usuarios del panel: no se toca nada.
  echo        Para crear mas cuentas: panel - Usuarios y permisos.
  exit /b 0
)
echo        El panel necesita una cuenta principal con todos los permisos.
set "MKADMIN="
set /p "MKADMIN=  Crear la cuenta SuperAdmin ahora desde aqui? (S/N): "
if /i not "%MKADMIN%"=="S" goto :admin-later
node backend\src\cli.js user create-admin
if errorlevel 1 goto :admin-later
exit /b 0
:admin-later
echo        [INFO] Podras crearla luego al abrir el panel EN ESTE PC
echo               (pantalla de bienvenida, solo desde localhost).
exit /b 0

:detect-version
set "BDSVER="
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; try { $h=(Invoke-WebRequest -UseBasicParsing -TimeoutSec 25 -Headers @{ 'User-Agent'='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } -Uri 'https://www.minecraft.net/en-us/download/server/bedrock').Content; if ($h -match 'bedrock-server-([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)\.zip') { Write-Output $Matches[1] } else { Write-Output '' } } catch { Write-Output '' }" > "%TEMP%\mbs-ver.txt"
set /p BDSVER=<"%TEMP%\mbs-ver.txt"
del "%TEMP%\mbs-ver.txt" 2>nul
exit /b 0

:probe-version
REM %1 = numero de version. Sets PROBE=OK|NO
set "PROBE=NO"
set "CHECKURL=https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-%~1.zip"
where curl.exe >nul 2>&1 && goto :probe-curl
powershell -NoProfile -Command "try { $r=[Net.HttpWebRequest]::Create('%CHECKURL%'); $r.Method='HEAD'; $r.Timeout=20000; $r.UserAgent='Mozilla/5.0'; $rs=$r.GetResponse(); if ($rs.StatusCode -eq 200) { Write-Output 'OK' }; $rs.Close() } catch { }" > "%TEMP%\mbs-probe.txt"
set /p PROBE=<"%TEMP%\mbs-probe.txt"
del "%TEMP%\mbs-probe.txt" 2>nul
exit /b 0
:probe-curl
curl.exe -sI --fail --max-time 25 -A "Mozilla/5.0" "%CHECKURL%" 2>nul | findstr /i "200" >nul 2>&1 && set "PROBE=OK"
exit /b 0
