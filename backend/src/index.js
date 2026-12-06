/**
 * index.js — Punto de entrada del backend del panel.
 * Inicializa rutas, servidor HTTP, métricas y (opcional) arranque automático del servidor.
 * Uso: node backend/src/index.js  (o start-panel.bat)
 */
'use strict';

const { ensureRuntimeDirs, DIRS, loadPanelConfig } = require('./config');
const log = require('./util/log');
const { createHttpServer } = require('./http/server');
const { router } = require('./http/server');
const sse = require('./http/sse');
const bds = require('./services/bds');
const state = require('./core/state');

// Rutas (importarlas registra los endpoints)
require('./routes/auth');
require('./routes/server');
require('./routes/worlds');
require('./routes/backups');
require('./routes/content');
require('./routes/players');
require('./routes/admin');
require('./routes/instances');
require('./routes/events');

function main() {
  ensureRuntimeDirs();
  log.init(DIRS.logsPanel);
  const cfg = loadPanelConfig();
  state.get();
  log.info(`Panel Minecraft Bedrock Server Manager V2 iniciando (puerto ${cfg.panel.port})...`);

  // Endpoint SSE
  router.get('/api/events/stream', (req, res) => {
    if (!req.session) throw require('./core/errors').unauthorized();
    sse.subscribe(req, res);
  });

  const server = createHttpServer();
  server.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') {
      log.error(`El puerto ${cfg.panel.port} ya está en uso. Cierra la otra instancia del panel o cambia el puerto en config/panel.json (clave panel.port).`);
      process.exit(1);
    }
    log.error('Error del servidor HTTP del panel:', e && e.message ? e.message : e);
    process.exit(1);
  });
  server.listen(cfg.panel.port, cfg.panel.host || '0.0.0.0', () => {
    const fs = require('fs');
    try { fs.writeFileSync(DIRS.panelPidFile, String(process.pid)); } catch { /* no crítico */ }
    log.info(`Panel disponible en http://localhost:${cfg.panel.port} (red LAN incluida) · pid ${process.pid}`);
  });

  bds.startMetricsLoop();

  // Arranque automático del servidor junto al panel (configurable)
  if (cfg.autostart && cfg.autostart.server && bds.isInstalled()) {
    setTimeout(() => {
      try {
        const st = bds.status();
        if (st.status === 'stopped') {
          log.info('autostart.server=true: iniciando Bedrock automáticamente...');
          bds.start({ requestedBy: 'autostart' });
        }
      } catch (e) {
        log.warn('No se pudo auto-iniciar Bedrock:', e.message);
      }
    }, 2500);
  }

  const shutdown = async () => {
    log.info('Cerrando panel...');
    try { require('fs').unlinkSync(DIRS.panelPidFile); } catch { /* nada */ }
    server.close();
    try { await bds.stop({ requestedBy: 'system' }); } catch { /* nada en marcha */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => { try { require('fs').unlinkSync(DIRS.panelPidFile); } catch { /* nada */ } });
}

main();
