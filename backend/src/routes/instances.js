/**
 * routes/instances.js — Servidores múltiples (nivel mínimo):
 * listar / crear instancia con versión del catálogo / activar / renombrar / eliminar.
 * Ver y listar: server.view · crear-activar-renombrar-eliminar: updates.apply
 * (mismo nivel que instalar/actualizar versiones, porque tocan binarios).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { router } = require('../http/server');
const instances = require('../services/instances');
const rbac = require('../auth/rbac');
const audit = require('../audit/audit');
const errors = require('../core/errors');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');

router.get('/api/instances', (req) => {
  rbac.assertCan(req.user, 'server.view');
  return instances.list();
});

router.post('/api/instances', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  const { name, version, channel } = req.body || {};
  audit.append({ user: req.user, action: 'instances.create-start', target: String(version || '?'), ip: req.ip });
  return instances.create({
    name,
    version,
    channel: channel === 'preview' ? 'preview' : 'release',
    requestedBy: req.user,
  });
});

/**
 * Crea una instancia desde un ZIP OFICIAL subido por el administrador
 * (servidor descargado a mano, sin Internet). El zip viaja como cuerpo crudo;
 * nombre de la instancia en X-Instance-Name y confirmación en X-Confirm.
 */
router.post('/api/instances/from-zip', async (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  const name = String(req.headers['x-instance-name'] || '').trim();
  if (String(req.headers['x-confirm'] || '') !== 'INSTALAR') {
    throw errors.badRequest('Confirmación requerida: envía la cabecera x-confirm: INSTALAR.');
  }
  audit.append({ user: req.user, action: 'instances.from-zip-start', target: name || '?', ip: req.ip });
  const chunks = [];
  let size = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (c) => {
      size += c.length;
      if (size > 450 * 1024 * 1024) {
        reject(errors.badRequest('El zip supera 450 MB.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', resolve);
    req.on('error', reject);
  });
  fsx.ensureDir(DIRS.downloads);
  const tmp = path.join(DIRS.downloads, `subida-${Date.now()}.zip`);
  fsx.writeFile(tmp, Buffer.concat(chunks));
  try {
    return await instances.createFromZip({
      name, zipPath: tmp,
      originalName: String(req.headers['x-filename'] || ''),
      requestedBy: req.user,
    });
  } finally {
    // Conserva el zip bajo su nombre oficial (bedrock-server-X.Y.Z.W.zip) para
    // reutilizarlo en futuras creaciones sin re-subir ni re-descargar; si el
    // nombre no es reconocible, solo se limpia el temporal.
    try {
      const origName = String(req.headers['x-filename'] || '');
      if (/^bedrock-server-[\d.]+\.zip$/i.test(origName) && fs.existsSync(tmp)) {
        const dest = path.join(DIRS.downloads, origName);
        if (!fs.existsSync(dest)) fs.renameSync(tmp, dest);
        else fs.unlinkSync(tmp);
      } else if (fs.existsSync(tmp)) {
        fs.unlinkSync(tmp);
      }
    } catch { /* limpieza */ }
  }
});

router.post('/api/instances/:id/activate', (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return instances.activate(req.params.id, { requestedBy: req.user });
});

router.post('/api/instances/:id/rename', (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  const { name } = req.body || {};
  if (!name || !String(name).trim()) throw errors.badRequest('Nombre vacío.');
  return instances.rename(req.params.id, name, { requestedBy: req.user });
});

router.delete('/api/instances/:id', (req) => {
  rbac.assertCan(req.user, 'updates.apply');
  return instances.remove(req.params.id, { requestedBy: req.user });
});

module.exports = {};
