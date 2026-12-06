/**
 * routes/content.js — API del Content Manager.
 * MiniAdmin solo puede activar contenido aprobado por el SuperAdmin.
 */
'use strict';

const { router } = require('../http/server');
const path = require('path');
const content = require('../services/content');
const rbac = require('../auth/rbac');
const errors = require('../core/errors');
const { DIRS } = require('../config');
const { loadPanelConfig, savePanelConfig } = require('../config');
const fsx = require('../util/fsx');

router.get('/api/content', (req) => {
  rbac.assertCan(req.user, 'content.view');
  return {
    items: content.listLibrary({ category: req.query.category || '', q: req.query.q || '' }),
    categories: content.CATEGORIES,
  };
});

router.get('/api/content/:uuid', (req) => {
  rbac.assertCan(req.user, 'content.view');
  const m = content.getMeta(req.params.uuid);
  return {
    ...m,
    installed: content.isInstalled(m.uuid),
    associations: content.findAssociations(m.uuid),
  };
});

/* ------------------------------ Icono del pack ------------------------------ */

const ICON_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

router.get('/api/content/:uuid/icon', (req, res) => {
  rbac.assertCan(req.user, 'content.view');
  const m = content.getMeta(req.params.uuid);
  const file = content.findIconFile(m.uuid, m.category, m.folder);
  if (file) {
    const ext = path.extname(file).slice(1).toLowerCase();
    const data = fsx.readFile(file);
    res.writeHead(200, { 'Content-Type': ICON_MIME[ext] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
    return;
  }
  // Sin icono dentro del pack: SVG determinista con la inicial del pack
  const initial = String(m.name || '?').trim().charAt(0).toUpperCase() || '?';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect x="2" y="2" width="60" height="60" rx="12" fill="#f6f4ec" stroke="#d9d4c6" stroke-width="3"/>` +
    `<text x="32" y="42" font-family="sans-serif" font-size="28" font-weight="700" text-anchor="middle" fill="#3c8527">${initial}</text></svg>`;
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(svg);
});

router.post('/api/content/import', (req, res) => {
  rbac.assertCan(req.user, 'content.import');
  const filename = String(req.headers['x-filename'] || 'pack.mcpack');
  const chunks = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    req.on('data', (c) => {
      size += c.length;
      if (size > 320 * 1024 * 1024) {
        reject(errors.badRequest('Archivo demasiado grande (máx 300 MB).'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const imported = content.importContent(Buffer.concat(chunks), filename, req.user);
        resolve({ imported });
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
});

router.post('/api/content/:uuid/install', (req) => {
  rbac.assertCan(req.user, 'content.install');
  return content.installToServer(req.params.uuid, req.user);
});

router.post('/api/content/:uuid/uninstall', (req) => {
  rbac.assertCan(req.user, 'content.install');
  return content.uninstallFromServer(req.params.uuid, req.user);
});

router.post('/api/content/:uuid/associate', (req) => {
  // SuperAdmin: siempre. MiniAdmin: solo contenido aprobado (content.enableApproved)
  const m = content.getMeta(req.params.uuid);
  if (req.user.role !== 'superadmin') {
    rbac.assertCan(req.user, 'content.enableApproved');
    if (!m.approved) {
      throw errors.forbidden(
        'Ese contenido no está aprobado para tu rol.',
        { why: 'Los MiniAdmin solo pueden activar contenido previamente aprobado por el SuperAdmin.', fix: 'Pide al SuperAdmin que lo apruebe en la ficha del contenido.' },
      );
    }
  }
  const { world } = req.body || {};
  return content.associateToWorld(req.params.uuid, String(world || ''), req.user);
});

router.post('/api/content/:uuid/dissociate', (req) => {
  const m = content.getMeta(req.params.uuid);
  if (req.user.role !== 'superadmin') {
    rbac.assertCan(req.user, 'content.enableApproved');
    if (!m.approved) throw errors.forbidden('Ese contenido no está aprobado para tu rol.');
  }
  const { world } = req.body || {};
  return content.dissociateFromWorld(req.params.uuid, String(world || ''), req.user);
});

router.post('/api/content/:uuid/approve', (req) => {
  if (req.user.role !== 'superadmin') throw errors.forbidden('Solo el SuperAdmin aprueba contenido.');
  const { approved } = req.body || {};
  return content.setApproved(req.params.uuid, !!approved, req.user);
});

router.delete('/api/content/:uuid', (req) => {
  rbac.assertCan(req.user, 'content.delete');
  return content.deleteFromLibrary(req.params.uuid, req.user);
});

router.post('/api/content/refresh-compatibility', (req) => {
  rbac.assertCan(req.user, 'content.view');
  const updated = content.refreshCompatibility();
  return { updated };
});

router.put('/api/settings/approved-content', (req) => {
  if (req.user.role !== 'superadmin') throw errors.forbidden('Solo el SuperAdmin gestiona el contenido aprobado.');
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.filter((x) => typeof x === 'string') : [];
  const cfg = savePanelConfig({ approvedContentIds: ids });
  return { approvedContentIds: cfg.approvedContentIds };
});

module.exports = {};
