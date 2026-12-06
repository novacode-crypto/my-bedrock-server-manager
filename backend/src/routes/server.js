/**
 * routes/server.js — Ciclo de vida del servidor, consola (comandos Bedrock con
 * allowlist), métricas, red LAN, firewall, auto-start y configuración del panel.
 */
'use strict';

const { router } = require('../http/server');
const bds = require('../services/bds');
const system = require('../services/system');
const rbac = require('../auth/rbac');
const audit = require('../audit/audit');
const errors = require('../core/errors');
const validators = require('../util/validators');
const { loadPanelConfig, savePanelConfig } = require('../config');
const { createLimiter } = require('../auth/ratelimit');
const { isLoopback } = require('./auth');
const { bus, EVENTS } = require('../core/events');
const fsx = require('../util/fsx');

const commandLimiter = createLimiter({ windowMs: 60000, max: 20, message: 'Demasiados comandos por minuto. Espera un momento.' });

/* ------------------------------ Estado y ciclo ------------------------------ */

router.get('/api/server/status', (req) => {
  rbac.assertCan(req.user, 'server.view');
  const st = bds.status();
  const state = require('../core/state');
  let activeWorld = null;
  try {
    const wsvc = require('../services/worlds');
    const prop = wsvc.getActiveWorldSlug();
    // Solo se anuncia como mundo activo algo que EXISTE (registro o carpeta).
    // Así, tras borrar un mundo o con el level-name por defecto del zip
    // oficial, el panel muestra "ninguno definido" y no un mundo fantasma.
    if (prop && (wsvc.loadMeta(prop) || fsx.dirExists(wsvc.worldDir(prop)))) {
      activeWorld = prop;
    }
  } catch { activeWorld = state.get().activeWorld; }
  let instancesInfo = null;
  try { instancesInfo = require('../services/instances').list(); } catch { /* registro no disponible */ }
  const act = instancesInfo ? instancesInfo.instances.find((i) => i.id === instancesInfo.activeId) : null;
  return {
    ...st,
    activeWorld,
    worldGenerating: st.status === 'starting',
    metrics: system.getDashboardMetrics(),
    instance: act ? {
      id: act.id,
      name: act.name,
      version: act.version || null,
      clientVersion: act.clientVersion || null,
      port: act.port || null,
      portv6: act.portv6 || null,
      installed: !!act.installed,
      dir: act.dir || null,
    } : null,
    instances: instancesInfo ? instancesInfo.instances : [],
    canSwitchInstance: instancesInfo ? instancesInfo.canSwitch : false,
  };
});

router.post('/api/server/start', (req) => {
  rbac.assertCan(req.user, 'server.start');
  return bds.start({ requestedBy: req.user });
});

router.post('/api/server/stop', async (req) => {
  rbac.assertCan(req.user, 'server.stop');
  const res = await bds.stop({ requestedBy: req.user });
  audit.append({ user: req.user, action: 'server.stop', ip: req.ip });
  return res;
});

router.post('/api/server/restart', async (req) => {
  rbac.assertCan(req.user, 'server.restart');
  const res = await bds.restart({ requestedBy: req.user });
  audit.append({ user: req.user, action: 'server.restart', ip: req.ip });
  return { ok: true, status: res.status || 'starting' };
});

/* ------------------------------ Consola ------------------------------ */

router.get('/api/console/history', (req) => {
  rbac.assertCan(req.user, 'console.view');
  const lines = bds.getRing(500);
  const { level = '', q = '' } = req.query;
  return {
    lines: lines.filter((l) => {
      if (level && l.level !== level) return false;
      if (q && !l.text.toLowerCase().includes(String(q).toLowerCase())) return false;
      return true;
    }),
    status: bds.status().status,
  };
});

router.post('/api/console/command', (req) => {
  rbac.assertCan(req.user, 'console.runApproved');
  commandLimiter(req.ip);
  const cmd = validators.sanitizeCommand(req.body && req.body.command);
  if (!cmd) throw errors.badRequest('Comando vacío.');
  if (!validators.isBedrockCommandShape(cmd)) {
    throw errors.badRequest(
      'El texto no tiene forma de comando Bedrock.',
      { why: 'La consola del panel envía comandos SOLO al stdin del proceso de Minecraft. Los comandos del sistema operativo no existen aquí por diseño.', fix: 'Escribe comandos como "list" o "say hola".' },
    );
  }
  const normalized = cmd.startsWith('/') ? cmd.slice(1) : cmd;
  if (req.user.role !== 'superadmin') {
    // MiniAdmin: solo comandos aprobados explícitamente por el SuperAdmin
    const approved = loadPanelConfig().approvedCommands || [];
    const name = normalized.split(' ')[0];
    if (!validators.isBedrockCommandShape(normalized)) throw errors.badRequest('Comando inválido.');
    const match = approved.some((a) => {
      try { return new RegExp(a.pattern).test(normalized); } catch { return false; }
    });
    if (!match) {
      throw errors.forbidden(
        `El comando "${name}" no está en la lista de comandos aprobados para MiniAdmin.`,
        { why: 'Los MiniAdmin solo pueden ejecutar comandos Bedrock previamente aprobados por el SuperAdmin.', fix: 'Pide al SuperAdmin que lo apruebe en Configuración → Comandos aprobados.' },
      );
    }
  } else {
    // SuperAdmin: protecciones mínimas (nunca OS; stop se permite para apagar BDS)
    if (/^stop$/i.test(normalized)) {
      audit.append({ user: req.user, action: 'console.command', target: 'stop', ip: req.ip });
    }
  }
  const res = bds.sendCommand(normalized);
  audit.append({ user: req.user, action: 'console.command', target: normalized.slice(0, 120), ip: req.ip });
  return res;
});

router.get('/api/settings/approved-commands', (req) => {
  rbac.assertCan(req.user, 'console.view');
  return { commands: loadPanelConfig().approvedCommands };
});

router.put('/api/settings/approved-commands', (req) => {
  if (req.user.role !== 'superadmin') throw errors.forbidden('Solo el SuperAdmin gestiona los comandos aprobados.');
  const list = req.body && req.body.commands;
  if (!Array.isArray(list)) throw errors.badRequest('Formato inválido.');
  const clean = [];
  for (const item of list) {
    const pattern = String(item.pattern || '').trim();
    try {
      new RegExp(pattern);
    } catch {
      throw errors.badRequest(`Expresión regular inválida: "${pattern}"`);
    }
    clean.push({ pattern, description: String(item.description || '').slice(0, 120) });
  }
  const cfg = savePanelConfig({ approvedCommands: clean });
  audit.append({ user: req.user, action: 'settings.approved-commands', details: `${clean.length} comandos`, ip: req.ip });
  return { commands: cfg.approvedCommands };
});

/* ------------------------------ Métricas y sistema ------------------------------ */

router.get('/api/system/metrics', (req) => {
  rbac.assertCan(req.user, 'server.view');
  return system.getDashboardMetrics();
});

router.get('/api/system/info', (req) => {
  rbac.assertCan(req.user, 'server.view');
  return system.systemInfo();
});

router.get('/api/system/network', (req) => {
  rbac.assertCan(req.user, 'server.view');
  return system.lanInfo();
});

router.get('/api/system/firewall', async (req) => {
  rbac.assertCan(req.user, 'server.view');
  return system.firewallStatus();
});

router.post('/api/system/firewall/apply', async (req) => {
  rbac.assertCan(req.user, 'system.firewall');
  return system.applyFirewallRules(req.user);
});

router.get('/api/system/autostart', async (req) => {
  rbac.assertCan(req.user, 'server.view');
  return system.getAutostart();
});

router.post('/api/system/autostart', async (req) => {
  rbac.assertCan(req.user, 'system.autostart');
  const { panel, server } = req.body || {};
  return system.setAutostart({ panel, server }, req.user);
});

router.get('/api/system/config', (req) => {
  rbac.assertCan(req.user, 'server.view');
  const cfg = loadPanelConfig();
  return {
    panel: cfg.panel,
    backup: cfg.backup,
    autoRecovery: cfg.autoRecovery,
    autostart: cfg.autostart,
    security: { sessionTtlMinutes: cfg.security.sessionTtlMinutes, lowDiskWarnGB: cfg.lowDiskWarnGB },
    approvedContentIds: cfg.approvedContentIds,
  };
});

router.put('/api/system/config', (req) => {
  rbac.assertCan(req.user, 'system.config');
  const b = req.body || {};
  const patch = {};
  if (b.panel && Number.isInteger(b.panel.port) && b.panel.port > 0 && b.panel.port < 65536) {
    patch.panel = { port: b.panel.port, host: ['0.0.0.0', '127.0.0.1'].includes(b.panel.host) ? b.panel.host : '0.0.0.0' };
  }
  if (b.backup) {
    patch.backup = {
      keepPerWorld: validators.clampInt(b.backup.keepPerWorld, 1, 100, 10),
      protectLabels: ['Before Update', 'Recovery'],
    };
  }
  if (b.autoRecovery) {
    patch.autoRecovery = {
      enabled: !!b.autoRecovery.enabled,
      maxAttempts: validators.clampInt(b.autoRecovery.maxAttempts, 1, 10, 3),
      backoffSeconds: validators.clampInt(b.autoRecovery.backoffSeconds, 10, 600, 30),
    };
  }
  if (b.lowDiskWarnGB !== undefined) patch.lowDiskWarnGB = validators.clampInt(b.lowDiskWarnGB, 1, 500, 2);
  const cfg = savePanelConfig(patch);
  audit.append({ user: req.user, action: 'settings.config', details: JSON.stringify(patch).slice(0, 200), ip: req.ip });
  return { saved: true, config: cfg };
});

module.exports = {};
