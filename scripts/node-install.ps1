# node-install.ps1 - Instala Node.js LTS oficial desde nodejs.org (solo si falta).
# Usado por install.bat. Descarga el MSI firmado por la OpenJS Foundation.
$ErrorActionPreference = 'Stop'
Write-Host "[node-install] Comprobando arquitectura..."
$arch = 'x64'
try {
    $arch = (Get-CimInstance Win32_Processor).Architecture -eq 12 ? 'arm64' : 'x64'
} catch { $arch = 'x64' }

Write-Host "[node-install] Consultando la ultima LTS en nodejs.org..."
$index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30
$lts = $index | Where-Object { $_.lts } | Select-Object -First 1
if (-not $lts) { throw 'No se pudo determinar la version LTS' }
$version = $lts.version
Write-Host "[node-install] LTS oficial elegida: $version"

$url = "https://nodejs.org/dist/$version/node-$version-$arch.msi"
$msi = Join-Path $env:TEMP "node-$version-$arch.msi"
Write-Host "[node-install] Descargando $url ..."
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -UseBasicParsing -TimeoutSec 600 -Uri $url -OutFile $msi

Write-Host "[node-install] Instalando silenciosamente (msiexec)..."
$proc = Start-Process msiexec.exe -ArgumentList "/i '"$msi'" /qn /norestart" -Wait -PassThru
if ($proc.ExitCode -ne 0) {
    Write-Host "[node-install] msiexec devolvio codigo $($proc.ExitCode); intentando instalacion por usuario..."
    Start-Process msiexec.exe -ArgumentList "/i '"$msi'" /qn INSTALLDIR='"$env:LOCALAPPDATA\Programs\nodejs'"" -Wait
}
Remove-Item $msi -Force -ErrorAction SilentlyContinue

# Refrescar PATH de la sesion
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
            [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
    Write-Host "[node-install] Node.js instalado: $(node -v)"
    exit 0
}
Write-Host "[node-install] Instalado. Abre una ventana nueva para que el PATH se actualice."
exit 0
