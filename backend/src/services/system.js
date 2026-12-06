/**
 * system.js — Información de red LAN, firewall (Windows), auto-start (Windows),
 * espacio en disco y métricas del sistema. Todas las operaciones delicadas
 * están protegidas y devuelven instrucciones honestas cuando el SO no las permite.
 */
'use strict';

const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { DIRS, PANEL_VERSION, loadPanelConfig } = require('../config');
const fsx = require('../util/fsx');
const errors = require('../core/errors');
const bds = require('./bds');
const state = require('../core/state');

const FIREWALL_RULE_BDS = 'Minecraft Bedrock BDS (UDP-In)';
const FIREWALL_RULE_PANEL = 'Panel Bedrock Server Manager (TCP-In)';

function lanInfo() {
  const cfg = loadPanelConfig();
  // Puerto BDS real desde server.properties (por si el usuario lo cambió)
  const properties = require('../util/properties');
  const tokens = properties.load(DIRS.serverProperties);
  const bdsPort = parseInt(properties.get(tokens, 'server-port', '19132'), 10) || 19132;
  const ips = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) ips.push({ address: a.address, iface: name });
    }
  }
  const primary = ips[0] ? ips[0].address : null;
  return {
    ips,
    primary,
    bdsPort,
    bdsPortV6: parseInt(properties.get(tokens, 'server-portv6', '19133'), 10) || 19133,
    panelPort: cfg.panel.port,
    panelUrlLocal: `http://localhost:${cfg.panel.port}`,
    panelUrlLan: primary ? `http://${primary}:${cfg.panel.port}` : null,
    serverAddress: primary ? `${primary}` : null,
    clientAdd: primary ? { name: 'Servidor de casa', address: primary, port: bdsPort } : null,
    // Enlace para clientes Bedrock que soportan URI (comunitario; el método manual siempre funciona)
    qrPayload: primary ? `minecraft://?addExternalServer=Servidor%20de%20casa|${primary}:${bdsPort}` : null,
  };
}

/* ------------------------------ Firewall ------------------------------ */

const FIREWALL_RULE_RANGE = 'Minecraft Bedrock BDS Rango UDP (In)';
const FIREWALL_CHECK_TTL = 15000; // evita martillar netsh/PowerShell en cada refresco
let fwCache = { at: 0, data: null };
let fwBusy = null;

function exec(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      resolve({ err, out: String(stdout || '') });
    });
  });
}

/**
 * Perfil del Firewall de Windows: 'all-off' | 'some-on' | 'unknown'.
 * La salida de netsh está localizada, por eso se cuentan marcas ON/OFF en
 * español e inglés.
 */
async function firewallProfilesState() {
  const { err, out } = await exec('netsh', ['advfirewall', 'show', 'allprofiles', 'state']);
  if (err || !out) return 'unknown';
  const s = out.toLowerCase();
  const onHits = (s.match(/\bon\b|\benabled\b|habilitado|activado/g) || []).length;
  const offHits = (s.match(/\boff\b|\bdisabled\b|deshabilitado|desactivado/g) || []).length;
  if (onHits === 0 && offHits > 0) return 'all-off';
  if (onHits > 0) return 'some-on';
  return 'unknown';
}

/** ¿simplewall.exe en marcha? Sus filtros WFP van APARTE de Windows Firewall:
 * aunque las reglas de Windows existan, simplewall bloquea lo que no esté en
 * su lista de aplicaciones permitidas. */
async function detectSimplewall() {
  const { out } = await exec('tasklist', ['/FI', 'IMAGENAME eq simplewall.exe', '/NH'], 6000);
  return /simplewall\.exe/i.test(out);
}

/** Comprueba la regla POR NOMBRE (los nombres son datos, no salida localizada:
 * funciona igual en Windows en español, inglés o el que sea). */
async function ruleExistsByName(name) {
  const { err, out } = await exec('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`]);
  return !err && out.includes(name);
}

/**
 * Respaldo POR PUERTO: si el usuario creó sus propias reglas con otros nombres
 * (o el firewall las renombró), igualmente hay conectividad y NO hay que avisar.
 * PowerShell devuelve marcas ASCII, inmunes al idioma del sistema.
 */
async function portRulePresent(proto, port) {
  const ps = [
    '$ErrorActionPreference="SilentlyContinue"',
    `$f=Get-NetFirewallPortFilter -Protocol ${proto.toUpperCase()} | Where-Object { $_.LocalPort -contains '${port}' }`,
    '$r=$f | Get-NetFirewallRule | Where-Object { $_.Enabled -eq "True" -and $_.Action -eq "Allow" -and $_.Direction -eq "Inbound" }',
    'Write-Output ("HIT=" + @($r).Count)',
  ].join('; ');
  const { err, out } = await exec('powershell', ['-NoProfile', '-Command', ps], 20000);
  if (err) return null; // no se pudo comprobar: no afirmamos ni negamos
  const m = out.match(/HIT=(\d+)/);
  return m ? parseInt(m[1], 10) > 0 : null;
}

async function isAdminWindows() {
  const { err } = await exec('net', ['session'], 6000);
  return !err;
}

/**
 * Estado completo del firewall para el panel:
 * { supported, profiles, bds, panel, bdsBy, panelBy, simplewall, isAdmin, note }
 * - bds/panel: true si hay regla con nuestro nombre O cualquier regla entrante
 *   Permitir que cubra el puerto (19132/UDP · rango · TCP del panel).
 * - simplewall: guía adicional cuando ese firewall está en marcha.
 * Resultado en caché 15 s (force=true lo reevalúa todo, tras "Aplicar reglas").
 */
async function checkFirewallDetailed(force = false) {
  if (process.platform !== 'win32') {
    return { supported: false, profiles: null, bds: null, panel: null, bdsBy: null, panelBy: null, simplewall: null, isAdmin: null, note: 'Las reglas de Windows Firewall solo aplican en Windows.' };
  }
  if (!force && fwCache.data && Date.now() - fwCache.at < FIREWALL_CHECK_TTL) return fwCache.data;
  if (fwBusy) return fwBusy;
  fwBusy = (async () => {
    const cfg = loadPanelConfig();
    const panelPort = cfg.panel.port;
    const profiles = await firewallProfilesState();
    let bds = await ruleExistsByName(FIREWALL_RULE_BDS);
    let panel = await ruleExistsByName(FIREWALL_RULE_PANEL);
    let bdsBy = bds ? 'name' : null;
    let panelBy = panel ? 'name' : null;
    if (!bds) {
      const byPort = await portRulePresent('udp', '19132');
      const byRange = byPort ? null : await portRulePresent('udp', '19132-19160');
      if (byPort || byRange) { bds = true; bdsBy = 'port'; }
    }
    if (!panel) {
      const byPort = await portRulePresent('tcp', String(panelPort));
      if (byPort) { panel = true; panelBy = 'port'; }
    }
    const simplewall = await detectSimplewall();
    const isAdmin = await isAdminWindows();
    const data = { supported: true, profiles, bds, panel, bdsBy, panelBy, simplewall, isAdmin, note: 'Reglas creadas por el panel o install.bat limitadas a la red local (localsubnet).' };
    fwCache = { at: Date.now(), data };
    return data;
  })();
  try {
    return await fwBusy;
  } finally {
    fwBusy = null;
  }
}

/** Compatible con vistas antiguas: mismo objeto detallado. */
async function firewallStatus() {
  return checkFirewallDetailed();
}

/**
 * Aplica las reglas de firewall (scripts/firewall-admin.ps1).
 * - Si el panel ya corre como administrador (típico con UAC desactivado): se
 *   ejecuta DIRECTAMENTE, sin aviso UAC ni ventana nueva.
 * - Si no: se lanza elevado con Start-Process -Verb RunAs (aparece el aviso UAC).
 * Al terminar se reevalúa el estado real y se devuelve.
 */
function applyFirewallRules(actor = null) {
  if (process.platform !== 'win32') {
    throw errors.badRequest('El firewall de Windows no aplica fuera de Windows.');
  }
  const ps1 = path.join(DIRS.root, 'scripts', 'firewall-admin.ps1');
  if (!fsx.fileExists(ps1)) {
    throw errors.notFound('No se encontró scripts/firewall-admin.ps1.', { fix: 'Reinstala o repara el proyecto con setup.bat.' });
  }
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'system.firewall', target: 'apply-rules' });
  return new Promise((resolve) => {
    let settled = false;
    const finish = async (extra = {}) => {
      if (settled) return;
      settled = true;
      const status = await checkFirewallDetailed(true);
      resolve({ launched: true, ...extra, status });
    };
    try {
      isAdminWindows().then((elevated) => {
        if (elevated) {
          const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { windowsHide: true });
          let output = '';
          child.stdout.on('data', (d) => { output += String(d); });
          child.stderr.on('data', (d) => { output += String(d); });
          child.on('error', (e) => finish({ mode: 'direct', launched: false, error: e.message }));
          child.on('close', (code) => finish({ mode: 'direct', exitCode: code, output: output.slice(-2000) }));
        } else {
          const child = spawn('powershell', [
            '-NoProfile', '-Command',
            `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${ps1}"'`,
          ], { windowsHide: true });
          child.on('error', (e) => finish({ mode: 'uac', launched: false, error: e.message }));
          child.on('close', (code) => setTimeout(() => finish({ mode: 'uac', exitCode: code }), 4000));
        }
        setTimeout(() => finish({ note: 'Si no aceptaste el aviso de administrador, las reglas no se aplicaron.' }), 20000);
      });
    } catch (e) {
      finish({ launched: false, error: e.message });
    }
  });
}

/* ------------------------------ Auto-start ------------------------------ */

const TASK_PANEL = 'MinecraftBedrockPanel';
const TASK_SERVER = 'MinecraftBedrockServer';

function schtasks(args) {
  return new Promise((resolve) => {
    execFile('schtasks', args, { windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), err: err ? err.message : null });
    });
  });
}

async function getAutostart() {
  if (process.platform !== 'win32') {
    return { supported: false, server: false, panel: false, note: 'El auto-arranque con tareas programadas solo aplica en Windows.' };
  }
  const [p, s] = await Promise.all([
    schtasks(['/Query', '/TN', TASK_PANEL]),
    schtasks(['/Query', '/TN', TASK_SERVER]),
  ]);
  return { supported: true, panel: p.ok, server: s.ok };
}

async function setAutostart({ panel, server }, actor = null) {
  if (process.platform !== 'win32') {
    throw errors.badRequest('El auto-arranque con tareas programadas solo aplica en Windows.');
  }
  const batPanel = path.join(DIRS.root, 'start-panel.bat');
  const batServer = path.join(DIRS.root, 'start-server.bat');
  const results = {};
  if (panel !== undefined) {
    results.panel = panel
      ? await schtasks(['/Create', '/F', '/TN', TASK_PANEL, '/SC', 'ONLOGON', '/TR', `"${batPanel}"`])
      : await schtasks(['/Delete', '/F', '/TN', TASK_PANEL]);
  }
  if (server !== undefined) {
    results.server = server
      ? await schtasks(['/Create', '/F', '/TN', TASK_SERVER, '/SC', 'ONLOGON', '/TR', `"${batServer}"`])
      : await schtasks(['/Delete', '/F', '/TN', TASK_SERVER]);
  }
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'system.autostart', target: JSON.stringify({ panel, server }) });
  const failed = Object.values(results).some((r) => !r || !r.ok);
  return {
    ok: !failed,
    ...(await getAutostart()),
    details: results,
    note: failed ? 'No se pudo registrar la tarea (¿requiere permisos?). Consulta docs/CONFIGURATION.md para hacerlo a mano.' : null,
  };
}

/* ------------------------------ Sistema ------------------------------ */

function systemInfo() {
  const cfg = loadPanelConfig();
  return {
    panelVersion: PANEL_VERSION,
    nodeVersion: process.version,
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    hostname: os.hostname(),
    totalMem: os.totalmem(),
    freeMem: os.freemem(),
    panelUptimeSec: Math.floor(process.uptime()),
    port: cfg.panel.port,
    host: cfg.panel.host,
    cwd: DIRS.root,
  };
}

/** Métricas combinadas del proceso BDS y del equipo. */
function getDashboardMetrics() {
  const m = bds.getMetrics();
  return {
    ...m,
    systemFreeMem: os.freemem(),
    systemTotalMem: os.totalmem(),
    cpuCount: os.cpus().length,
  };
}

module.exports = {
  lanInfo, firewallStatus, applyFirewallRules, getAutostart, setAutostart,
  systemInfo, getDashboardMetrics, checkFirewallDetailed,
  FIREWALL_RULE_BDS, FIREWALL_RULE_PANEL, FIREWALL_RULE_RANGE,
};
