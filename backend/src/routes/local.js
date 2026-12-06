/**
 * routes/local.js — Canal de control local entre los .bat del proyecto (CLI) y el panel.
 * Seguridad: solo se llega aquí desde 127.0.0.1 con el token de data/local-api.token
 * (verificado en http/server.js). Las acciones son exactamente las mismas que ofrece
 * el panel a un SuperAdmin autenticado: no se ejecuta nada del sistema operativo.
 * El navegador jamás usa este canal: exige el token local que solo existe en este PC.
 */
'use strict';

const { Router } = require('../http/router');
const { PANEL_VERSION, loadPanelConfig } = require('../config');
const bds = require('../services/bds');
const system = require('../services/system');
const health = require('../services/health');
const state = require('../core/state');
const audit = require('../audit/audit');

const localRouter = new Router();

localRouter.get('/api/local/ping', () => {
  const cfg = loadPanelConfig();
  return { ok: true, version: PANEL_VERSION, port: cfg.panel.port, bds: bds.status() };
});

localRouter.get('/api/local/status', () => {
  const st = bds.status();
  return {
    ...st,
    activeWorld: state.get().activeWorld,
    metrics: system.getDashboardMetrics(),
  };
});

localRouter.post('/api/local/server/start', (req) => {
  const res = bds.start({ requestedBy: 'cli' });
  audit.append({ user: 'cli', action: 'server.start', ip: '127.0.0.1' });
  return res;
});

localRouter.post('/api/local/server/stop', async (req) => {
  const res = await bds.stop({ requestedBy: 'cli' });
  audit.append({ user: 'cli', action: 'server.stop', ip: '127.0.0.1' });
  return res;
});

localRouter.post('/api/local/server/restart', async (req) => {
  const res = await bds.restart({ requestedBy: 'cli' });
  audit.append({ user: 'cli', action: 'server.restart', ip: '127.0.0.1' });
  return { ok: true, status: res.status || 'starting' };
});

localRouter.get('/api/local/health', async () => health.runHealthChecks());

localRouter.get('/api/local/lan', () => system.lanInfo());

module.exports = { localRouter };
