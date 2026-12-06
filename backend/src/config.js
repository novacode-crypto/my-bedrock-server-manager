/**
 * config.js — Rutas y configuración del panel (config/panel.json).
 * Crea la estructura en el primer arranque y genera la clave de sesiones local.
 */
'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const fsx = require('./util/fsx');

// Raíz del proyecto: normalmente la carpeta del proyecto; MBS_ROOT permite
// aislar pruebas y entornos de desarrollo (usado por backend/test).
const ROOT = process.env.MBS_ROOT
  ? require('path').resolve(process.env.MBS_ROOT)
  : path.resolve(__dirname, '..', '..');

// En instancias de prueba (MBS_ROOT aislado), frontend y tutorial viven en el
// proyecto de origen; en producción ROOT ya los contiene.
const SOURCE_PROJECT = path.resolve(__dirname, '..', '..');

const DIRS = {
  root: ROOT,
  backend: path.join(ROOT, 'backend'),
  frontend: fsx.dirExists(path.join(ROOT, 'frontend')) ? path.join(ROOT, 'frontend') : path.join(SOURCE_PROJECT, 'frontend'),
  server: path.join(ROOT, 'server'),
  data: path.join(ROOT, 'data'),
  configDir: path.join(ROOT, 'config'),
  content: path.join(ROOT, 'content'),
  contentIcons: path.join(ROOT, 'content', 'icons'),   // iconos pack_icon extraídos de .mcaddon/.mcpack
  worlds: path.join(ROOT, 'worlds'),
  backups: path.join(ROOT, 'backups'),
  logs: path.join(ROOT, 'logs'),
  logsPanel: path.join(ROOT, 'logs', 'panel'),
  logsBds: path.join(ROOT, 'logs', 'bds'),
  logsCrashes: path.join(ROOT, 'logs', 'crashes'),
  tutorial: fsx.dirExists(path.join(ROOT, 'tutorial')) ? path.join(ROOT, 'tutorial') : path.join(SOURCE_PROJECT, 'tutorial'),
  downloads: path.join(ROOT, 'downloads'),
  serversRoot: path.join(ROOT, 'servers'),   // carpeta de instancias adicionales
  instancesFile: path.join(ROOT, 'data', 'instances.json'),
  worldThumbnails: path.join(ROOT, 'data', 'world-thumbnails'),
  worldRegistry: path.join(ROOT, 'data', 'world-registry'),
  audit: path.join(ROOT, 'data', 'audit'),
  notifications: path.join(ROOT, 'data', 'notifications.json'),
  playersData: path.join(ROOT, 'data', 'players'),
  usersFile: path.join(ROOT, 'data', 'users.json'),
  sessionsFile: path.join(ROOT, 'data', 'sessions.json'),
  secretFile: path.join(ROOT, 'data', 'secret.key'),
  stateFile: path.join(ROOT, 'data', 'state.json'),
  panelPidFile: path.join(ROOT, 'data', 'panel.pid'),
  bdsPidFile: path.join(ROOT, 'data', 'bds.pid'),
  localTokenFile: path.join(ROOT, 'data', 'local-api.token'),
  panelRunLog: path.join(ROOT, 'logs', 'panel', 'panel-run.log'),
  panelRunErrLog: path.join(ROOT, 'logs', 'panel', 'panel-run.err.log'),
  panelConfigFile: path.join(ROOT, 'config', 'panel.json'),
  bdsExe: path.join(ROOT, 'server', process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server'),
  serverProperties: path.join(ROOT, 'server', 'server.properties'),
};

// Carpeta de servidor ORIGINAL (instancia "principal"). Las entradas
// DIRS.server / DIRS.bdsExe / DIRS.serverProperties son DINÁMICAS: apuntan
// siempre a la carpeta de la instancia activa y cambian al activar otra.
// Este snapshot no se muta nunca.
DIRS.defaultServer = DIRS.server;
DIRS.defaultBdsExe = DIRS.bdsExe;
DIRS.defaultServerProperties = DIRS.serverProperties;

let activeInstanceId = 'principal';

/**
 * Reapunta las rutas de servidor (DIRS.server, DIRS.bdsExe, DIRS.serverProperties)
 * a la carpeta de una instancia. Todos los servicios del panel leen estas rutas
 * en tiempo de llamada, así que el panel completo pasa a gestionar esa instancia.
 */
function setActiveServerDir(dir, instanceId) {
  DIRS.server = dir;
  DIRS.bdsExe = path.join(dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server');
  DIRS.serverProperties = path.join(dir, 'server.properties');
  if (instanceId) activeInstanceId = instanceId;
}

function getActiveInstanceId() {
  return activeInstanceId;
}

function restoreDefaultServerDir() {
  setActiveServerDir(DIRS.defaultServer, 'principal');
}

const DEFAULT_CONFIG = {
  panel: { host: '0.0.0.0', port: 8788 },
  backup: { keepPerWorld: 10, protectLabels: ['Before Update', 'Recovery'] },
  autoRecovery: { enabled: true, maxAttempts: 3, backoffSeconds: 30 },
  autostart: { server: false, panel: false },
  security: { sessionTtlMinutes: 240, loginLimiterMax: 8, apiLimiterMax: 240, commandLimiterMax: 20 },
  approvedCommands: [
    { pattern: '^list$', description: 'Listar jugadores conectados' },
    { pattern: '^say .+$', description: 'Enviar mensaje a todos los jugadores' },
    { pattern: '^time set (day|night|noon|midnight)$', description: 'Cambiar la hora del mundo' },
    { pattern: '^weather (clear|rain|thunder)$', description: 'Cambiar el clima' },
    { pattern: '^difficulty (peaceful|easy|normal|hard)$', description: 'Cambiar dificultad' },
    { pattern: '^kick [A-Za-z0-9_ ]+.*$', description: 'Expulsar jugador' },
    { pattern: '^gamerule (keepinventory|dodaylightcycle|domobspawning|pvp) (true|false)$', description: 'Cambiar reglas del mundo' },
  ],
  approvedContentIds: [],
  lowDiskWarnGB: 2,
};

function ensureRuntimeDirs() {
  for (const d of [DIRS.data, DIRS.configDir, DIRS.worlds, DIRS.backups, DIRS.logs, DIRS.logsPanel,
    DIRS.logsBds, DIRS.logsCrashes, DIRS.downloads, DIRS.worldThumbnails, DIRS.worldRegistry,
    DIRS.audit, DIRS.playersData, DIRS.server, DIRS.content, DIRS.contentIcons, DIRS.serversRoot]) {
    fsx.ensureDir(d);
  }
}

function loadPanelConfig() {
  let cfg = fsx.readJson(DIRS.panelConfigFile, null);
  if (!cfg) {
    cfg = DEFAULT_CONFIG;
    fsx.writeJsonAtomic(DIRS.panelConfigFile, cfg);
    return cfg;
  }
  // Fusiona con valores por defecto para futuras claves
  const merged = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v === 'object' && v !== null && !Array.isArray(v) && typeof merged[k] === 'object' && merged[k] !== null && !Array.isArray(merged[k])) {
      merged[k] = { ...merged[k], ...v };
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

function savePanelConfig(patch) {
  const cfg = loadPanelConfig();
  for (const [k, v] of Object.entries(patch)) {
    if (typeof v === 'object' && v !== null && !Array.isArray(v) && typeof cfg[k] === 'object' && cfg[k] !== null && !Array.isArray(cfg[k])) {
      cfg[k] = { ...cfg[k], ...v };
    } else {
      cfg[k] = v;
    }
  }
  fsx.writeJsonAtomic(DIRS.panelConfigFile, cfg);
  return cfg;
}

/** Clave secreta local para firmar cookies/sesiones; se genera una vez. */
function getSecret() {
  if (!fsx.fileExists(DIRS.secretFile)) {
    fsx.writeFileAtomic(DIRS.secretFile, crypto.randomBytes(32).toString('hex'));
  }
  return fs.readFileSync(DIRS.secretFile, 'utf8').trim();
}

/**
 * Token del canal de control local (CLI .bat → panel por loopback).
 * Se genera una vez y solo es legible desde este PC: nunca sale de data/.
 */
function getLocalToken() {
  if (!fsx.fileExists(DIRS.localTokenFile)) {
    fsx.writeFileAtomic(DIRS.localTokenFile, crypto.randomBytes(24).toString('hex'));
  }
  return fs.readFileSync(DIRS.localTokenFile, 'utf8').trim();
}

const PANEL_VERSION = '2.0.0';

module.exports = { ROOT, DIRS, DEFAULT_CONFIG, ensureRuntimeDirs, loadPanelConfig, savePanelConfig, getSecret, getLocalToken, PANEL_VERSION, setActiveServerDir, getActiveInstanceId, restoreDefaultServerDir };
