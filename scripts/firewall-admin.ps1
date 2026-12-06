# firewall-admin.ps1 - Crea/actualiza las reglas de firewall de la red local.
# Ejecutado por install.bat y por el panel (Configuracion - Firewall) con elevacion.
# Cubre TODAS las instancias: server/ y servers/<id>/ (multi-servidor).
# Nada se abre a Internet: todas las reglas limitan el origen a localsubnet.
#
# IMPORTANTE: cada comando netsh va en UNA sola linea (sin continuaciones).
# Una version anterior usaba apostrofes (') al final de linea creyendo que eran
# continuacion; en PowerShell la continuacion es el ACENTO INVERTIDO (`), y el
# apostrofe abre una cadena de texto: los "netsh add rule" recibian argumentos
# rotos, fallaban en silencio y las reglas NUNCA se creaban (por eso el panel
# seguria diciendo "Faltan reglas: BDS UDP, Panel TCP" tras ejecutar install.bat).
$ErrorActionPreference = 'Continue'

function Test-FwRule($name) {
    $out = netsh advfirewall firewall show rule name="$name" 2>$null
    if ($LASTEXITCODE -eq 0 -and ("$out" -match [regex]::Escape($name))) { return $true }
    return $false
}

function Add-FwRule($name, $proto, $port, $desc) {
    # Idempotente: borra la version anterior y crea la nueva (una sola linea por comando).
    netsh advfirewall firewall delete rule name="$name" | Out-Null
    netsh advfirewall firewall add rule name="$name" dir=in action=allow protocol=$proto localport="$port" profile=any remoteip=localsubnet description="$desc" | Out-Null
    if (Test-FwRule $name) {
        Write-Host "[firewall] OK: $name ($proto $port)"
        return $true
    }
    Write-Host "[firewall] FALLO: $name ($proto $port) - revisa logs\install-*.log o aplica desde el panel"
    return $false
}

# 0) Permisos de administrador: sin ellos netsh add falla y no tiene sentido seguir.
$isAdmin = $false
net session >$null 2>&1
if ($LASTEXITCODE -eq 0) { $isAdmin = $true }
if (-not $isAdmin) {
    Write-Host "[firewall] Este script necesita permisos de ADMINISTRADOR y se esta ejecutando sin ellos."
    Write-Host "[firewall] Ejecuta install.bat como administrador o usa el boton 'Aplicar reglas' del panel."
    exit 2
}

# Raiz del proyecto = carpeta padre de scripts\
$root = Split-Path -Parent $PSScriptRoot

# 1) Puerto UDP real del servidor principal, leido de server\server.properties
#    (por si el usuario cambio server-port; por defecto 19132).
$bdsPort = 19132
$sp = Join-Path $root 'server\server.properties'
if (Test-Path $sp) {
    $line = Get-Content $sp | Where-Object { $_ -match '^server-port\s*=' } | Select-Object -First 1
    if ($line) {
        $p = (($line -split '=', 2)[1]).Trim()
        if ($p -match '^\d+$') { $bdsPort = [int]$p }
    }
}

# 2) Puerto TCP del panel, leido de config\panel.json (por defecto 8788).
$panelPort = 8788
$pcfg = Join-Path $root 'config\panel.json'
if (Test-Path $pcfg) {
    try {
        $j = Get-Content $pcfg -Raw | ConvertFrom-Json
        if ($j.panel.port) { $panelPort = [int]$j.panel.port }
    } catch { Write-Host "[firewall] No se pudo leer config\panel.json; se usa 8788" }
}

$failures = 0

# 3) Regla del puerto de juego de la instancia principal (valor real de server.properties).
if (-not (Add-FwRule "Minecraft Bedrock BDS (UDP-In)" "udp" "$bdsPort" "Permite a los jugadores de la LAN conectar al servidor Bedrock (solo red local)")) { $failures++ }

# 4) Red de seguridad multi-instancia: rango completo de puertos de juego de
#    TODAS las instancias presentes o futuras (19132-19160).
if (-not (Add-FwRule "Minecraft Bedrock BDS Rango UDP (In)" "udp" "19132-19160" "Rango de puertos UDP de juego de todas las instancias de Bedrock (solo red local)")) { $failures++ }

# 5) Regla del panel web (TCP). Sin programa fijado: funciona con cualquier
#    instalacion de Node.js (rutas con nvm, varias versiones, etc.).
if (-not (Add-FwRule "Panel Bedrock Server Manager (TCP-In)" "tcp" "$panelPort" "Panel de administracion Bedrock Server Manager (solo red local)")) { $failures++ }

Write-Host ""
if ($failures -eq 0) {
    Write-Host "[firewall] Reglas aplicadas: UDP $bdsPort (+ rango 19132-19160) y TCP $panelPort."
    Write-Host "[firewall] Validas para TODOS los perfiles de red, pero el origen queda limitado a la red local (localsubnet): nada se abre a Internet."
    Write-Host "[firewall] Si usas un firewall externo (simplewall, Portmaster...), permite tambien ahi bedrock_server.exe y node.exe: sus reglas son independientes de Windows Firewall."
    exit 0
}
Write-Host "[firewall] $failures regla(s) no se pudieron crear. Ejecuta install.bat como administrador o usa 'Aplicar reglas' en el panel."
exit 1
