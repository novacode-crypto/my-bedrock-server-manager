/**
 * routes/backups.js — API del Backup Manager.
 */
'use strict';

const { router } = require('../http/server');
const backups = require('../services/backups');
const rbac = require('../auth/rbac');
const errors = require('../core/errors');
const validators = require('../util/validators');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const { loadPanelConfig, savePanelConfig } = require('../config');
const path = require('path');

router.get('/api/backups', (req) => {
  rbac.assertCan(req.user, 'backups.view');
  return backups.listBackups({
    world: req.query.world || '',
    label: req.query.label || '',
    q: req.query.q || '',
    limit: validators.clampInt(req.query.limit, 1, 500, 200),
  });
});

router.post('/api/backups', async (req) => {
  rbac.assertCan(req.user, 'backups.create');
  const b = req.body || {};
  const entry = await backups.createBackup({
    scope: ['world', 'config', 'full'].includes(b.scope) ? b.scope : 'world',
    worldSlug: b.worldSlug || null,
    label: validators.isBackupLabel(b.label) ? b.label : 'Manual',
    consistent: !!b.consistent,
    requestedBy: req.user,
  });
  return { backup: entry };
});

router.post('/api/backups/:id/verify', (req) => {
  rbac.assertCan(req.user, 'backups.view');
  return backups.verifyBackup(req.params.id);
});

router.post('/api/backups/:id/restore', async (req) => {
  rbac.assertCan(req.user, 'backups.restore');
  const { confirmText } = req.body || {};
  return backups.restoreBackup(req.params.id, { confirmText, requestedBy: req.user });
});

router.get('/api/backups/:id/export', (req, res) => {
  rbac.assertCan(req.user, 'backups.export');
  const p = backups.backupPath(req.params.id);
  const safe = fsx.pathInBase(DIRS.backups, path.relative(DIRS.backups, p));
  const data = fsx.readFile(safe);
  const name = path.basename(p);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${name}"`,
    'Content-Length': data.length,
  });
  res.end(data);
});

router.delete('/api/backups/:id', (req) => {
  rbac.assertCan(req.user, 'backups.delete');
  return backups.deleteBackup(req.params.id, req.user);
});

router.get('/api/backups/retention', (req) => {
  rbac.assertCan(req.user, 'backups.view');
  return loadPanelConfig().backup;
});

router.put('/api/backups/retention', (req) => {
  rbac.assertCan(req.user, 'backups.retention');
  const keepPerWorld = validators.clampInt(req.body && req.body.keepPerWorld, 1, 100, 10);
  const cfg = savePanelConfig({ backup: { keepPerWorld } });
  const removed = backups.applyRetention();
  return { saved: true, keepPerWorld: cfg.backup.keepPerWorld, pruned: removed.deleted };
});

module.exports = {};
