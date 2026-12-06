# autostart.ps1 - Registra o elimina las tareas de arranque con Windows.
# Uso: autostart.ps1 -Task Panel|Server -Action Register|Remove
param(
    [Parameter(Mandatory = $true)][ValidateSet('Panel', 'Server')][string]$Task,
    [Parameter(Mandatory = $true)][ValidateSet('Register', 'Remove')][string]$Action
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$taskName = if ($Task -eq 'Panel') { 'MinecraftBedrockPanel' } else { 'MinecraftBedrockServer' }
$bat = if ($Task -eq 'Panel') { Join-Path $root 'start-panel.bat' } else { Join-Path $root 'start-server.bat' }

if ($Action -eq 'Remove') {
    schtasks /Delete /F /TN $taskName 2>$null | Out-Null
    Write-Host "[autostart] Tarea eliminada: $taskName"
    exit 0
}

schtasks /Delete /F /TN $taskName 2>$null | Out-Null
schtasks /Create /F /SC ONLOGON /RL LIMITED /TN $taskName /TR "'"$bat'""
if ($LASTEXITCODE -ne 0) { throw "No se pudo registrar la tarea $taskName" }
Write-Host "[autostart] Tarea registrada: $taskName -> $bat (al iniciar sesion)"
exit 0
