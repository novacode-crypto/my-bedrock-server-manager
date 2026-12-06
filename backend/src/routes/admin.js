/**
 * routes/admin.js — Salud, actualizaciones, Safe Mode, usuarios, auditoría,
 * notificaciones y tutorial (todo lo administrativo del panel).
 */
'use strict';

const path = require('path');
const { router } = require('../http/server');
const health = require('../services/health');
const updates = require('../services/updates');
const versions = require('../services/versions');
const safemode = require('../services/safemode');
const rbac = require('../auth/rbac');
const users = require('../auth/users');
const sessions = require('../auth/sessions');
const audit = require('../audit/audit');
const notifications = require('../services/notifications');
const errors = require('../core/errors');
const validators = require('../util/validators');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const state = require('../core/state');

/* ------------------------------ Salud / diagnóstico ------------------------------ */

router.get('/api/health', async (req) => {
  rbac.assertCan(req.user, 'server.view');
  const force = req.query.run === '1';
  if (force) return health.runHealthChecks();
  const last = state.get().lastHealth;
  if (!last || Date.now() - new Date(last.at).getTime() > 120000) {
    return health.runHealthChecks();
  }
  return health.runHealthChecks();
});

/* ------------------------------ Actualizaciones ------------------------------ */

router.get('/api/updates/check', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return updates.checkUpdate();
});

/* ---------------- Catálogo de versiones (Descargar servidor) ---------------- */

router.get('/api/updates/job-status', (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return { busy: updates.isBusy(), kind: updates.busyKind() };
});

router.get('/api/updates/versions', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return versions.listVersions({ refresh: req.query.refresh === '1' });
});

router.get('/api/updates/versions/:version', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return versions.getVersionDetail({
    version: req.params.version,
    channel: req.query.channel === 'preview' ? 'preview' : 'release',
  });
});

router.post('/api/updates/install-version', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  const { version, channel, confirm } = req.body || {};
  if (confirm !== 'INSTALAR') {
    throw errors.badRequest('Confirmación requerida: envía confirm="INSTALAR".',
      { why: 'Instalar/actualizar Bedrock sustituye los binarios del servidor (los mundos y la configuración se conservan y se protege un backup antes).' });
  }
  audit.append({ user: req.user, action: 'update.install-start', target: String(version || '?'), ip: req.ip });
  return updates.installVersion({ version, channel: channel === 'preview' ? 'preview' : 'release', requestedBy: req.user });
});

router.post('/api/updates/apply', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  const { version, confirm } = req.body || {};
  if (confirm !== 'ACTUALIZAR') {
    throw errors.badRequest('Confirmación requerida: envía confirm="ACTUALIZAR".',
      { why: 'La actualización detiene el servidor y sustituye los binarios de BDS (los mundos y la configuración se conservan).' });
  }
  return updates.applyUpdate({ version: version || null, requestedBy: req.user });
});

router.post('/api/updates/apply-manual', async (req, res) => {
  rbac.assertCan(req.user, 'updates.apply');
  const chunks = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    req.on('data', (c) => {
      size += c.length;
      if (size > 450 * 1024 * 1024) {
        reject(errors.badRequest('El zip supera 450 MB.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', async () => {
      try {
        const { confirm } = req.headers['x-confirm'] ? { confirm: req.headers['x-confirm'] } : req.body || {};
        if (confirm !== 'ACTUALIZAR') {
          reject(errors.badRequest('Confirmación requerida (x-confirm: ACTUALIZAR).'));
          return;
        }
        const buf = Buffer.concat(chunks);
        updates.validateOfficialZip(buf); // valida antes de tocar nada
        const tmpZip = path.join(DIRS.downloads, `manual-${Date.now()}.zip`);
        fsx.writeFile(tmpZip, buf);
        try {
          resolve(await updates.applyUpdate({ zipPath: tmpZip, requestedBy: req.user }));
        } finally {
          try { fs.unlinkSync(tmpZip); } catch { /* limpieza */ }
        }
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
});

/* ------------------------------ Safe Mode ------------------------------ */

router.get('/api/safemode/status', (req) => {
  rbac.assertCan(req.user, 'safemode.enter');
  return safemode.status();
});

router.post('/api/safemode/enter', async (req) => {
  rbac.assertCan(req.user, 'safemode.enter');
  return safemode.enter({ requestedBy: req.user });
});

router.post('/api/safemode/disable-content', (req) => {
  rbac.assertCan(req.user, 'safemode.enter');
  return safemode.disableSuspectContent({ requestedBy: req.user });
});

router.post('/api/safemode/restore-last-good', async (req) => {
  rbac.assertCan(req.user, 'safemode.restore');
  const { confirmText } = req.body || {};
  return safemode.restoreLastGood({ confirmText, requestedBy: req.user });
});

router.post('/api/safemode/finish', async (req) => {
  rbac.assertCan(req.user, 'safemode.enter');
  return safemode.finish({ requestedBy: req.user });
});

/* ------------------------------ Usuarios ------------------------------ */

router.get('/api/users', (req) => {
  rbac.assertCan(req.user, 'users.manage');
  return { users: users.getUsers(), permCatalog: rbac.PERM_CATALOG };
});

router.post('/api/users', (req) => {
  rbac.assertCan(req.user, 'users.manage');
  const { username, password, role, displayName, perms } = req.body || {};
  const created = users.createUser({
    username: String(username || ''), password: String(password || ''),
    role: role === 'superadmin' ? 'superadmin' : 'miniadmin',
    displayName: String(displayName || ''), perms,
  });
  audit.append({ user: req.user, action: 'users.create', target: created.username, ip: req.ip });
  return { user: created };
});

router.patch('/api/users/:username', (req) => {
  rbac.assertCan(req.user, 'users.manage');
  const u = String(req.params.username).toLowerCase();
  const body = req.body || {};
  let updated = null;
  if (body.perms !== undefined) updated = users.updatePerms(u, body.perms);
  if (body.disabled !== undefined) updated = users.setDisabled(u, !!body.disabled);
  if (body.password) {
    users.setPassword(u, String(body.password));
    sessions.destroyAllFor(u);
    updated = users.getUser(u);
  }
  if (!updated) throw errors.badRequest('Nada que actualizar (usa perms, disabled o password).');
  audit.append({ user: req.user, action: 'users.update', target: u, details: Object.keys(body).join(','), ip: req.ip });
  return { user: updated };
});

router.delete('/api/users/:username', (req) => {
  rbac.assertCan(req.user, 'users.manage');
  users.deleteUser(req.params.username, req.user);
  sessions.destroyAllFor(req.params.username);
  audit.append({ user: req.user, action: 'users.delete', target: req.params.username, ip: req.ip });
  return { ok: true };
});

router.post('/api/users/me/password', (req) => {
  if (!req.user) throw errors.unauthorized();
  const { current, next } = req.body || {};
  const verified = users.verifyLogin(req.user.username, String(current || ''));
  if (!verified) throw errors.unauthorized('La contraseña actual no es correcta.');
  users.setPassword(req.user.username, String(next || ''));
  audit.append({ user: req.user, action: 'users.change-password', ip: req.ip });
  return { ok: true, note: 'Contraseña actualizada. Tus sesiones abiertas siguen válidas.' };
});

/* ------------------------------ Auditoría ------------------------------ */

router.get('/api/audit', (req) => {
  rbac.assertCan(req.user, 'audit.view');
  const q = req.query;
  return audit.query({
    from: q.from || undefined,
    to: q.to || undefined,
    user: q.user || undefined,
    action: q.action || undefined,
    result: q.result || undefined,
    text: undefined,
    limit: validators.clampInt(q.limit, 1, 500, 200),
    offset: validators.clampInt(q.offset, 0, 10000, 0),
  });
});

/* ------------------------------ Notificaciones ------------------------------ */

router.get('/api/notifications', (req) => {
  if (!req.user) throw errors.unauthorized();
  return notifications.list({ unreadOnly: req.query.unread === '1', limit: 60 });
});

router.post('/api/notifications/read-all', (req) => {
  if (!req.user) throw errors.unauthorized();
  notifications.markAllRead();
  return { ok: true };
});

router.delete('/api/notifications', (req) => {
  if (!req.user) throw errors.unauthorized();
  notifications.clear();
  return { ok: true };
});

/* ------------------------------ Tutorial (offline) ------------------------------ */

router.get('/api/tutorial/index', (req) => {
  if (!req.user) throw errors.unauthorized();
  const idx = fsx.readJson(path.join(DIRS.tutorial, 'index.json'), null);
  if (!idx) throw errors.notFound('El tutorial no está instalado.', { fix: 'Verifica que exista tutorial/index.json.' });
  return idx;
});

router.get('/api/tutorial/chapters/:id', (req) => {
  if (!req.user) throw errors.unauthorized();
  const id = req.params.id;
  if (!validators.isSafeRelativePath(id + '.json')) throw errors.badRequest('Id inválido.');
  const file = path.join(DIRS.tutorial, 'chapters', id + '.json');
  const chapter = fsx.readJson(file, null);
  if (!chapter) throw errors.notFound('Capítulo no encontrado.');
  return chapter;
});

module.exports = {};
