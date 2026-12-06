/**
 * routes/worlds.js — API del World Manager: inventario, creación, activación,
 * clonado, borrado, edición, thumbnails y packs por mundo.
 */
'use strict';

const path = require('path');
const { router } = require('../http/server');
const worlds = require('../services/worlds');
const bds = require('../services/bds');
const rbac = require('../auth/rbac');
const audit = require('../audit/audit');
const errors = require('../core/errors');
const validators = require('../util/validators');
const { DIRS } = require('../config');
const { MIME_BY_EXT } = require('../util/validators');
const fsx = require('../util/fsx');
const state = require('../core/state');

router.get('/api/worlds', (req) => {
  rbac.assertCan(req.user, 'worlds.view');
  let activeWorld = null;
  try { activeWorld = worlds.getActiveWorldSlug(); } catch { activeWorld = state.get().activeWorld; }
  return { worlds: worlds.inventory(), activeWorld, serverStatus: bds.status().status };
});

// IMPORTANTE: registrar rutas fijas ANTES que las rutas con :id para que el
// router las resuelva correctamente.
router.get('/api/worlds/capture-capability', (req) => {
  rbac.assertCan(req.user, 'worlds.view');
  return worlds.captureCapability();
});

router.get('/api/worlds/:id', (req) => {
  rbac.assertCan(req.user, 'worlds.view');
  const w = worlds.getWorld(req.params.id);
  if (!w) throw errors.notFound('Mundo no encontrado.');
  const meta = worlds.loadMeta(w.id) || {};
  return { world: w, creationRules: meta.creationRules || null, packs: worlds.getWorldPacks(w.id) };
});

router.post('/api/worlds', async (req) => {
  rbac.assertCan(req.user, 'worlds.create');
  const input = req.body || {};

  // Destino opcional: ¿en QUÉ servidor (instancia) se crea el mundo? Si eligen
  // otra instancia distinta a la activa, el panel cambia a ella primero (exige
  // el servidor detenido: activate() lanza un error claro si está en marcha).
  if (input.instanceId) {
    const instances = require('../services/instances');
    const { DIRS } = require('../config');
    const fsx = require('../util/fsx');
    const inst = instances.find(String(input.instanceId));
    const exe = path.join(inst.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server');
    if (!fsx.fileExists(exe) && !process.env.MBS_BDS_EXECUTABLE) {
      throw errors.badRequest(`La instancia "${inst.name}" no tiene servidor instalado.`,
        { fix: 'Instala una versión en ella desde Descargar servidor, o elige otra instancia.' });
    }
    if (!inst.active) {
      instances.activate(inst.id, { requestedBy: req.user });
    }
  }

  const { meta, activateNow } = worlds.createWorld(input, req.user);
  if (activateNow) {
    const res = await worlds.activateWorld(meta.id, { requestedBy: req.user, skipBackup: true });
    worlds.applyCreationRules(meta.id, req.user);
    return { world: worlds.getWorld(meta.id), activation: res };
  }
  return { world: worlds.getWorld(meta.id), activation: null };
});

router.post('/api/worlds/:id/activate', async (req) => {
  rbac.assertCan(req.user, 'worlds.activate');
  const res = await worlds.activateWorld(req.params.id, { requestedBy: req.user });
  worlds.applyCreationRules(req.params.id, req.user);
  return res;
});

router.post('/api/worlds/:id/clone', async (req) => {
  rbac.assertCan(req.user, 'worlds.clone');
  const { newName, copyThumbnail, keepSeed } = req.body || {};
  return worlds.cloneWorld(req.params.id, { newName, copyThumbnail, keepSeed }, req.user);
});

router.delete('/api/worlds/:id', async (req) => {
  rbac.assertCan(req.user, 'worlds.delete');
  const { confirmText } = req.body || {};
  return worlds.deleteWorld(req.params.id, { confirmText }, req.user);
});

router.patch('/api/worlds/:id', (req) => {
  rbac.assertCan(req.user, 'worlds.edit');
  return { meta: worlds.editMeta(req.params.id, req.body || {}, req.user) };
});

router.get('/api/worlds/:id/packs', (req) => {
  rbac.assertCan(req.user, 'worlds.view');
  return worlds.getWorldPacks(req.params.id);
});

/* ------------------------------ Thumbnails ------------------------------ */

router.get('/api/worlds/:id/thumbnail', (req, res) => {
  rbac.assertCan(req.user, 'worlds.view');
  const slug = validators.isSafeRelativePath(req.params.id) ? req.params.id : '';
  const file = slug ? worlds.findThumbnailFile(slug) : null;
  if (file) {
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
    const data = fsx.readFile(file);
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
    res.end(data);
    return;
  }
  // Imagen predeterminada generada (determinista, sin servicios externos)
  const meta = worlds.loadMeta(slug) || {};
  const svg = worlds.generateThumbSvg(slug, meta.displayName || slug);
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
  res.end(svg);
});

router.put('/api/worlds/:id/thumbnail', async (req) => {
  rbac.assertCan(req.user, 'worlds.edit');
  // Cuerpo binario (el frontend redimensiona con canvas antes de subir)
  const chunks = [];
  let size = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (c) => {
      size += c.length;
      if (size > 12 * 1024 * 1024) { reject(errors.badRequest('Imagen demasiado grande (máx 12 MB).')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', resolve);
    req.on('error', reject);
  });
  const buf = Buffer.concat(chunks);
  const result = worlds.setThumbnail(req.params.id, buf);
  audit.append({ user: req.user, action: 'world.thumbnail.set', target: req.params.id, ip: req.ip });
  return { ok: true, ...result };
});

router.delete('/api/worlds/:id/thumbnail', (req) => {
  rbac.assertCan(req.user, 'worlds.edit');
  worlds.removeThumbnail(req.params.id);
  audit.append({ user: req.user, action: 'world.thumbnail.remove', target: req.params.id, ip: req.ip });
  return { ok: true, note: 'Se restauró la imagen predeterminada generada.' };
});

module.exports = {};
