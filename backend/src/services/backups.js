/**
 * backups.js — Backup Manager: creación (zip deflate), verificación CRC,
 * restauración segura, exportación, borrado y retención configurable.
 * Índice: backups/index.json. Etiquetas: Manual, Automatic, Before Update,
 * Before Content Change, Recovery.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DIRS, loadPanelConfig } = require('../config');
const fsx = require('../util/fsx');
const zip = require('../util/zip');
const errors = require('../core/errors');
const validators = require('../util/validators');
const bds = require('./bds');
const state = require('../core/state');
const { bus, EVENTS } = require('../core/events');

const INDEX_FILE = path.join(DIRS.backups, 'index.json');
const LABELS = ['Manual', 'Automatic', 'Before Update', 'Before Content Change', 'Recovery'];

function loadIndex() {
  return fsx.readJson(INDEX_FILE, []);
}

function saveIndex(idx) {
  fsx.writeJsonAtomic(INDEX_FILE, idx);
}

function backupFileName(label, scope, worldSlug, at = new Date()) {
  const stamp = at.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = validators.isWorldName(label) ? label.toLowerCase().replace(/\s+/g, '-') : 'backup';
  const world = worldSlug ? `-${worldSlug}` : '';
  return `${slug}-${scope}${world}-${stamp}.zip`;
}

function emitProgress(phase, pct, message, id) {
  bus.emit(EVENTS.BACKUP_PROGRESS, { id, phase, pct, message });
}

/**
 * Crea un backup.
 * scope: 'world' (un mundo) | 'config' (server.properties + permisos + allowlist + panel.json) | 'full' (todo).
 * opts.consistent: detiene el servidor brevemente para garantía total (recomendado para restore/update).
 */
async function createBackup({ scope = 'world', worldSlug = null, label = 'Manual', consistent = false, requestedBy = null } = {}) {
  if (!LABELS.includes(label)) throw errors.badRequest(`Etiqueta inválida. Usa: ${LABELS.join(', ')}.`);
  const id = crypto.randomUUID();
  const wasRunning = ['running', 'starting'].includes(bds.status().status);

  let sources = [];
  if (scope === 'world') {
    if (!worldSlug) throw errors.badRequest('Falta el mundo para el backup.');
    const dir = path.join(DIRS.worlds, worldSlug);
    if (!fsx.dirExists(dir)) throw errors.notFound(`El mundo "${worldSlug}" no tiene carpeta en worlds/.`);
    sources = [{ zipRoot: dir, prefix: `${worldSlug}/`, worldSlug }];
  } else if (scope === 'config') {
    sources = [{ files: configFiles(), prefix: 'server-config/', worldSlug: null }];
  } else if (scope === 'full') {
    const worlds = fsx.listSubdirs(DIRS.worlds).filter((s) => fsx.fileExists(path.join(DIRS.worlds, s, 'level.dat')));
    sources = worlds.map((s) => ({ zipRoot: path.join(DIRS.worlds, s), prefix: `${s}/`, worldSlug: s }));
    sources.push({ files: configFiles(), prefix: 'server-config/' });
  } else {
    throw errors.badRequest('Alcance de backup inválido.');
  }

  if (consistent && wasRunning) {
    emitProgress(id, 5, 'Deteniendo el servidor para backup consistente...', id);
    await bds.stop({ requestedBy });
  }

  try {
    emitProgress(id, 15, 'Comprimiendo archivos...', id);
    const parts = [];
    for (const src of sources) {
      if (src.files) {
        for (const [name, buf] of Object.entries(src.files)) {
          parts.push({ name: src.prefix + name, data: buf });
        }
      } else {
        // Recorre el mundo y añade cada archivo como entrada del zip final
        const files = fsx.walkFiles(src.zipRoot);
        for (const abs of files) {
          const rel = path.relative(src.zipRoot, abs).replace(/\\/g, '/');
          if (rel === 'session_lock' || rel.endsWith('.tmp')) continue;
          parts.push({ name: src.prefix + rel, data: fsx.readFile(abs) });
        }
        // Entradas de directorios para recrear la estructura vacía
        const stack = [src.zipRoot];
        while (stack.length) {
          const cur = stack.pop();
          for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
            if (e.isDirectory()) {
              const rel = path.relative(src.zipRoot, path.join(cur, e.name)).replace(/\\/g, '/');
              parts.push({ name: src.prefix + rel + '/', isDir: true });
              stack.push(path.join(cur, e.name));
            }
          }
        }
      }
    }
    const zipBuf = zip.createZipBuffer(parts);
    const file = backupFileName(label, scope, scope === 'world' ? worldSlug : null);
    const filePath = path.join(DIRS.backups, file);
    fsx.writeFile(filePath, zipBuf);
    emitProgress(id, 75, 'Verificando integridad (CRC)...', id);
    const ver = zip.verifyZip(zipBuf);
    const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
    const size = zipBuf.length;
    emitProgress(id, 95, 'Guardando registro...', id);

    const entry = {
      id, file, scope, world: scope === 'world' ? worldSlug : null,
      label, size, sha256: sha,
      createdAt: new Date().toISOString(),
      version: state.get().bdsVersion || null,
      integrity: 'ok',
      files: ver.files,
      bytes: ver.uncompressedBytes,
      live: scope !== 'config' && wasRunning && !consistent,
      by: requestedBy ? requestedBy.username || requestedBy : null,
      reason: null,
    };
    const idx = loadIndex();
    idx.unshift(entry);
    saveIndex(idx);
    await applyRetention();

    // Marca lastBackupAt en el registro del mundo
    if (scope === 'world' && worldSlug) {
      const worlds = require('./worlds');
      const meta = worlds.loadMeta(worldSlug);
      if (meta) { meta.lastBackupAt = entry.createdAt; worlds.saveMeta(meta); }
    }
    const { push } = require('./notifications');
    push({ type: 'backup', severity: 'ok', title: 'Backup creado', body: `${label} · ${entry.world || 'configuración'} · ${fsx.humanBytes(size)}` });
    emitProgress(id, 100, 'Completado', id);
    const { append: audit } = require('../audit/audit');
    audit({ user: requestedBy, action: 'backup.create', target: entry.world || scope, details: `${label} ${file}` });
    return entry;
  } finally {
    if (consistent && wasRunning) {
      try { bds.start({ requestedBy }); } catch (e) {
        const { push } = require('./notifications');
        push({ type: 'server', severity: 'error', title: 'El servidor no rearrancó tras el backup consistente', body: e.message });
      }
    }
  }
}

function configFiles() {
  const files = {};
  for (const abs of [DIRS.serverProperties, path.join(DIRS.server, 'permissions.json'),
    path.join(DIRS.server, 'allowlist.json'), path.join(DIRS.server, 'whitelist.json'), DIRS.panelConfigFile]) {
    if (fsx.fileExists(abs)) files[path.basename(abs)] = fsx.readFile(abs);
  }
  return files;
}

function listBackups({ world = '', label = '', q = '', limit = 200 } = {}) {
  let items = loadIndex();
  if (world) items = items.filter((b) => b.world === world);
  if (label) items = items.filter((b) => b.label === label);
  if (q) items = items.filter((b) => (b.file + ' ' + (b.reason || '')).toLowerCase().includes(q.toLowerCase()));
  items = items.slice(0, limit).map((b) => ({
    ...b,
    exists: fsx.fileExists(path.join(DIRS.backups, b.file)),
  }));
  const totalSize = loadIndex().reduce((a, b) => a + (b.size || 0), 0);
  return { items, totalSize, count: loadIndex().length };
}

function getBackup(id) {
  const b = loadIndex().find((x) => x.id === id);
  if (!b) throw errors.notFound('Backup no encontrado.');
  return b;
}

function backupPath(id) {
  const b = getBackup(id);
  const p = path.join(DIRS.backups, b.file);
  if (!fsx.fileExists(p)) throw errors.notFound('El archivo del backup ya no existe en backups/.');
  return p;
}

/** Verificación real: reabre el zip y comprueba CRC de cada entrada. */
function verifyBackup(id) {
  const b = getBackup(id);
  const p = backupPath(id);
  try {
    const buf = fsx.readFile(p);
    const ver = zip.verifyZip(buf);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const idx = loadIndex();
    const e = idx.find((x) => x.id === id);
    e.integrity = 'ok';
    e.sha256 = sha;
    e.files = ver.files;
    saveIndex(idx);
    return { id, integrity: 'ok', files: ver.files, bytes: ver.uncompressedBytes, sha256: sha };
  } catch (e) {
    const idx = loadIndex();
    const entry = idx.find((x) => x.id === id);
    if (entry) { entry.integrity = 'failed'; saveIndex(idx); }
    return { id, integrity: 'failed', error: e.message };
  }
}

/**
 * Restauración segura: stop → auto-backup "Recovery Pre-Restore" del estado actual →
 * extraer a temp → validar level.dat → reemplazar → re-crear junction → start.
 * Nunca destructiva sin confirmación (la ruta exige confirmText).
 */
async function restoreBackup(id, { confirmText, requestedBy = null } = {}) {
  if (confirmText !== 'RESTAURAR') {
    throw errors.badRequest('Confirmación requerida: escribe RESTAURAR para continuar.', { why: 'Restaurar reemplaza el mundo actual por el contenido del backup.' });
  }
  const b = getBackup(id);
  if (b.scope !== 'world' || !b.world) {
    throw errors.badRequest('Solo se restauran backups de mundos. Para configuración, consulta UPDATES.md.');
  }
  const worlds = require('./worlds');
  const p = backupPath(id);
  emitProgress(id, 5, 'Verificando integridad del backup...', id);
  const ver = verifyBackup(id);
  if (ver.integrity !== 'ok') throw errors.conflict('El backup falló la verificación de integridad.', { details: ver });

  const wasRunning = ['running', 'starting'].includes(bds.status().status);
  if (wasRunning) {
    emitProgress(id, 15, 'Deteniendo el servidor...', id);
    await bds.stop({ requestedBy });
  }

  // Proteger el estado actual con un backup Recovery
  if (worlds.hasLevelDat(b.world)) {
    emitProgress(id, 25, 'Protegiendo el estado actual (backup Recovery)...', id);
    await createBackup({ scope: 'world', worldSlug: b.world, label: 'Recovery', requestedBy });
  }

  // Extraer a carpeta temporal
  const tmp = path.join(DIRS.backups, `.restore-${Date.now()}`);
  fsx.ensureDir(tmp);
  try {
    emitProgress(id, 55, 'Extrayendo backup...', id);
    const buf = fsx.readFile(p);
    zip.extractZip(buf, tmp);
    // El zip puede traer el mundo dentro de una carpeta raíz (backups con prefijo)
    let source = tmp;
    if (!fsx.fileExists(path.join(tmp, 'level.dat'))) {
      const subdirs = fsx.listSubdirs(tmp);
      const nested = subdirs.find((d) => fsx.fileExists(path.join(tmp, d, 'level.dat')));
      if (nested) source = path.join(tmp, nested);
    }
    if (!fsx.fileExists(path.join(source, 'level.dat'))) {
      throw errors.conflict('El backup no contiene level.dat: no parece un backup de mundo válido.');
    }
    // Reemplazar el mundo
    emitProgress(id, 75, 'Reemplazando el mundo...', id);
    const target = worlds.worldDir(b.world);
    if (fsx.dirExists(target)) fsx.removeTree(target);
    fsx.copyTree(source, target);
    worlds.ensureJunction(b.world);
    const meta = worlds.loadMeta(b.world);
    if (meta) worlds.writeWorldPackFiles(b.world, meta);
  } finally {
    try { fsx.removeTree(tmp); } catch { /* limpieza */ }
  }

  emitProgress(id, 95, 'Iniciando el servidor...', id);
  let started = false;
  if (wasRunning) {
    try { bds.start({ requestedBy }); started = true; } catch (e) {
      const { push } = require('./notifications');
      push({ type: 'server', severity: 'error', title: 'El servidor no rearrancó tras restaurar', body: e.message });
    }
  }
  const { push } = require('./notifications');
  push({ type: 'backup', severity: 'ok', title: 'Backup restaurado', body: `${b.world} desde ${b.file}` });
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy, action: 'backup.restore', target: b.world, details: b.file });
  emitProgress(id, 100, 'Completado', id);
  return { restored: b.world, from: b.file, serverStarted: started };
}

function deleteBackup(id, actor = null) {
  const b = getBackup(id);
  const p = path.join(DIRS.backups, b.file);
  if (fsx.fileExists(p)) fs.unlinkSync(p);
  saveIndex(loadIndex().filter((x) => x.id !== id));
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'backup.delete', target: b.file });
  return { deleted: b.file };
}

/**
 * Retención: conserva los N backups más recientes por mundo (config.backup.keepPerWorld).
 * Las etiquetas protegidas (Before Update, Recovery) nunca se autodescartan.
 */
async function applyRetention() {
  const cfg = loadPanelConfig().backup;
  const keep = Math.max(1, cfg.keepPerWorld || 10);
  const protectedLabels = cfg.protectLabels || [];
  const idx = loadIndex();
  const byWorld = new Map();
  for (const b of idx) {
    const key = b.world || '__config__';
    if (!byWorld.has(key)) byWorld.set(key, []);
    byWorld.get(key).push(b);
  }
  const toDelete = [];
  for (const [, arr] of byWorld) {
    const sorted = arr.sort((a, b2) => (b2.createdAt || '').localeCompare(a.createdAt || ''));
    let kept = 0;
    for (const b of sorted) {
      const isProtected = protectedLabels.includes(b.label);
      if (isProtected || kept < keep) { kept++; continue; }
      toDelete.push(b);
    }
  }
  for (const b of toDelete) {
    try {
      const p = path.join(DIRS.backups, b.file);
      if (fsx.fileExists(p)) fs.unlinkSync(p);
    } catch { /* no crítico */ }
  }
  if (toDelete.length) {
    const delIds = new Set(toDelete.map((b) => b.id));
    saveIndex(idx.filter((b) => !delIds.has(b.id)));
  }
  return { deleted: toDelete.length };
}

function lastBackupFor(worldSlug) {
  const b = loadIndex().find((x) => x.world === worldSlug);
  return b || null;
}

module.exports = {
  LABELS, createBackup, listBackups, getBackup, backupPath, verifyBackup,
  restoreBackup, deleteBackup, applyRetention, lastBackupFor, configFiles,
};
