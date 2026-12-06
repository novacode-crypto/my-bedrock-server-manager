/**
 * worlds.js — World Manager: inventario, creación asistida, activación segura,
 * clonado, borrado, thumbnails y asociación de packs.
 *
 * Diseño de almacenamiento (importante):
 *  - Los mundos viven físicamente en `<root>/worlds/<slug>/` (almacén del panel).
 *  - BDS solo lee mundos desde `server/worlds/`, así que el panel crea un
 *    junction NTFS (`mklink /J`, sin privilegios) `server/worlds/<slug>` → `worlds/<slug>`.
 *  - La creación NO fabrica level.dat: al activar, BDS genera el mundo real
 *    (comportamiento documentado: si la carpeta no existe, BDS la genera con
 *    los valores de server.properties).
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const validators = require('../util/validators');
const nbt = require('../util/nbt');
const properties = require('../util/properties');
const errors = require('../core/errors');
const state = require('../core/state');
const bds = require('./bds');
const { bus, EVENTS } = require('../core/events');

const REGISTRY_DIR = DIRS.worldRegistry;
const RESERVED_SLUGS = new Set(['db', 'worlds', 'world', 'behavior_packs', 'resource_packs', 'development_behavior_packs', 'development_resource_packs']);

/* ------------------------------ Registro ------------------------------ */

function metaPath(slug) { return path.join(REGISTRY_DIR, slug + '.json'); }

function loadMeta(slug) {
  return fsx.readJson(metaPath(slug), null);
}

function saveMeta(meta) {
  meta.updatedAt = new Date().toISOString();
  fsx.writeJsonAtomic(metaPath(meta.id), meta);
}

function worldDir(slug) {
  return path.join(DIRS.worlds, slug);
}

function isRealDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function isJunction(p) {
  try { return fs.lstatSync(p).isSymbolicLink() || isJunctionWin(p); } catch { return false; }
}

function isJunctionWin(p) {
  try {
    const st = fs.lstatSync(p);
    return st.isSymbolicLink() || (st.isDirectory() && false);
  } catch { return false; }
}

function hasLevelDat(slug) {
  return fsx.fileExists(path.join(worldDir(slug), 'level.dat'));
}

/* --------------------------- Inventario --------------------------- */

/** Lee level.dat si existe y devuelve metadatos reales del mundo. */
function readLevelInfo(slug) {
  try {
    const buf = fsx.readFile(path.join(worldDir(slug), 'level.dat'));
    return nbt.levelInfo(buf);
  } catch {
    return null;
  }
}

/** Lista completa de mundos conocidos (registro + carpetas físicas). */
function inventory() {
  const active = getActiveWorldSlug();
  const slugs = new Set(fsx.listSubdirs(DIRS.worlds));
  const metas = fsx.listFiles(REGISTRY_DIR, '.json').map((f) => f.replace(/\.json$/, ''));
  for (const m of metas) slugs.add(m);

  const items = [];
  for (const slug of slugs) {
    if (RESERVED_SLUGS.has(slug)) continue;
    let meta = loadMeta(slug);
    const existsFolder = isRealDirectory(worldDir(slug));
    if (!meta) {
      // Mundo creado fuera del panel o generado por BDS: se adopta
      meta = {
        id: slug,
        displayName: slug,
        description: '',
        seed: '',
        gamemode: null,
        difficulty: null,
        cheats: null,
        createdAt: null,
        generated: existsFolder,
        adopted: true,
        lastBackupAt: null,
        packs: { behavior: [], resource: [] },
      };
      saveMeta(meta);
    }
    const levelInfo = existsFolder ? readLevelInfo(slug) : null;
    items.push({
      id: slug,
      displayName: meta.displayName || slug,
      description: meta.description || '',
      seed: meta.seed || '',
      gamemode: meta.gamemode,
      difficulty: meta.difficulty,
      cheats: meta.cheats,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      generated: !!existsFolder,
      adopted: !!meta.adopted,
      active: active === slug,
      sizeBytes: existsFolder ? fsx.sizeOfPath(worldDir(slug)) : 0,
      lastBackupAt: meta.lastBackupAt || null,
      levelName: levelInfo ? levelInfo.levelName : null,
      lastPlayed: levelInfo ? levelInfo.lastPlayed : null,
      thumbnail: thumbnailInfo(slug),
    });
  }
  items.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return items;
}

function getWorld(slug) {
  const items = inventory();
  return items.find((w) => w.id === slug) || null;
}

function assertWorld(slug) {
  const w = getWorld(slug);
  if (!w) throw errors.notFound('Mundo no encontrado: ' + slug);
  return w;
}

/* --------------------------- Mundo activo --------------------------- */

function getActiveWorldSlug() {
  const tokens = properties.load(DIRS.serverProperties);
  return properties.get(tokens, 'level-name', null) || state.get().activeWorld || null;
}

/* --------------------------- Junctions --------------------------- */

function ensureJunction(slug) {
  const link = path.join(DIRS.server, 'worlds', slug);
  const target = worldDir(slug);
  fsx.ensureDir(target); // el destino debe existir para que el junction resuelva
  fsx.ensureDir(path.join(DIRS.server, 'worlds'));
  if (fs.existsSync(link)) {
    // ¿Ya apunta al destino correcto?
    try { fs.statSync(path.join(link, '.')); } catch {
      removeLink(link);
    }
    if (fs.existsSync(link) && isJunction(link)) return link;
    if (fs.existsSync(link) && isRealDirectory(link)) {
      // Carpeta real creada por BDS sin junction (instalación externa): se fusiona
      fsx.copyTree(link, target);
      removeLink(link);
    }
  }
  if (process.platform === 'win32') {
    const { execFileSync } = require('child_process');
    try {
      execFileSync('cmd.exe', ['/c', 'mklink', '/J', link, target], { windowsHide: true, stdio: 'pipe' });
    } catch (e) {
      throw errors.internal('No se pudo crear el junction NTFS para el mundo.', {
        why: `mklink falló: ${e.message}`,
        fix: 'Verifica que la unidad sea NTFS y que la carpeta server/worlds exista.',
      });
    }
  } else {
    try {
      fs.symlinkSync(target, link, 'dir');
    } catch (e) {
      if (e.code !== 'EEXIST') throw errors.internal('No se pudo crear el enlace para el mundo: ' + e.message);
    }
  }
  return link;
}

/** Elimina el enlace SIN tocar el mundo real (nunca recursivo sobre junctions). */
function removeLink(link) {
  try {
    const st = fs.lstatSync(link);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      // En Windows, los junctions aparecen como directorio; rmdirSync sin recursive elimina el enlace
      fs.rmdirSync(link);
    } else {
      fs.unlinkSync(link);
    }
  } catch { /* ya no existe */ }
}

/* --------------------------- Creación --------------------------- */

/**
 * Crea un mundo nuevo (borrador) con su metadato; NO fabrica level.dat.
 * opts.activateNow: ejecuta la activación segura inmediatamente (BDS genera el mundo).
 */
function createWorld(input, actor = null) {
  const name = String(input.name || '').trim();
  if (!validators.isWorldName(name)) {
    throw errors.badRequest('Nombre de mundo inválido (1-48 caracteres: letras, números, espacios, guion).');
  }
  let slug = validators.slugifyWorldName(name);
  if (RESERVED_SLUGS.has(slug)) slug = slug + '-mundo';
  if (loadMeta(slug) || isRealDirectory(worldDir(slug))) {
    throw errors.conflict('Ya existe un mundo con ese nombre.', { fix: 'Elige otro nombre; los nombres se convierten a minúsculas sin acentos.' });
  }
  const gamemode = ['survival', 'creative', 'adventure'].includes(input.gamemode) ? input.gamemode : 'survival';
  const difficulty = ['peaceful', 'easy', 'normal', 'hard'].includes(input.difficulty) ? input.difficulty : 'normal';
  const meta = {
    id: slug,
    displayName: name,
    description: String(input.description || '').slice(0, 500),
    seed: String(input.seed || '').trim().slice(0, 64),
    gamemode,
    difficulty,
    cheats: !!input.cheats,
    createdAt: new Date().toISOString(),
    generated: false,
    adopted: false,
    lastBackupAt: null,
    packs: { behavior: [], resource: [] },
    creationRules: {
      immediateRespawn: !!input.immediateRespawn,
      keepInventory: !!input.keepInventory,
      pvp: input.pvp === undefined ? true : !!input.pvp,
    },
  };
  saveMeta(meta);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'world.create', target: slug, details: name });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
  return { meta, activateNow: !!input.activateNow };
}

/* --------------------------- Activación segura --------------------------- */

/**
 * Cambia el mundo activo con el procedimiento seguro completo:
 * backup previo → stop limpio → verificar → configurar packs/properties →
 * junction → start → salud.
 */
async function activateWorld(slug, { requestedBy = null, skipBackup = false } = {}) {
  const meta = loadMeta(slug);
  const world = getWorld(slug);
  if (!world) throw errors.notFound('Mundo no encontrado: ' + slug);
  if (slug === getActiveWorldSlug() && bds.status().status === 'running') {
    throw errors.badRequest('Ese mundo ya está activo y el servidor está encendido.');
  }

  const wasRunning = ['running', 'starting'].includes(bds.status().status);
  const steps = [];
  const mark = (s, ok = true) => { steps.push({ step: s, ok, at: new Date().toISOString() }); };

  // 1. Backup del estado actual antes del cambio importante
  if (!skipBackup && getActiveWorldSlug() && hasLevelDat(getActiveWorldSlug())) {
    const backups = require('./backups');
    try {
      const b = await backups.createBackup({ scope: 'world', worldSlug: getActiveWorldSlug(), label: 'Before Content Change', requestedBy });
      mark(`backup previo (${b.id})`);
    } catch (e) {
      mark('backup previo falló: ' + e.message, false);
      throw errors.internal('No se pudo crear el backup previo al cambio de mundo.', { why: e.message, fix: 'Revisa espacio en disco y permisos de la carpeta backups/.' });
    }
  }

  // 2. Detener el servidor de forma limpia
  if (wasRunning) {
    await bds.stop({ requestedBy });
    mark('servidor detenido');
  }

  // 3. Verificar integridad si el mundo ya existe
  if (isRealDirectory(worldDir(slug)) && !hasLevelDat(slug)) {
    throw errors.badRequest(
      'El mundo existe pero no tiene level.dat.',
      { why: 'La carpeta puede estar corrupta o incompleta.', fix: 'Restaura un backup de este mundo o elimina la carpeta dañada.' },
    );
  }

  // 4. Configurar packs asociados (world_*_packs.json) y properties
  ensureJunction(slug);
  writeWorldPackFiles(slug, meta);
  const tokens = properties.load(DIRS.serverProperties);
  const values = { 'level-name': slug };
  if (!meta.generated && isRealDirectory(worldDir(slug)) === false) {
    // Mundo NUEVO: BDS aplicará estos valores al generarlo
    if (meta.seed) values['level-seed'] = meta.seed;
    if (meta.gamemode) values.gamemode = meta.gamemode;
    if (meta.difficulty) values.difficulty = meta.difficulty;
    if (meta.cheats !== null && meta.cheats !== undefined) values['allow-cheats'] = String(!!meta.cheats);
  }
  properties.setMany(tokens, values);
  properties.save(DIRS.serverProperties, tokens);
  mark('server.properties actualizado (level-name=' + slug + ')');

  // 5. Iniciar y comprobar salud básica
  bds.start({ requestedBy });
  mark('servidor iniciado');
  const ok = await waitForRunning(15000);
  if (!ok) {
    mark('el servidor está generando el mundo o tarda en arrancar', false);
  }

  // 6. Registro
  meta.generated = isRealDirectory(worldDir(slug));
  saveMeta(meta);
  state.patch({ activeWorld: slug });
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy, action: 'world.activate', target: slug, result: ok ? 'ok' : 'warn' });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
  return { ok, steps, active: slug, generating: !meta.generated };
}

function waitForRunning(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const st = bds.status();
      if (st.status === 'running') { clearInterval(timer); resolve(true); }
      else if (st.status === 'crashed' || st.status === 'crash_loop') { clearInterval(timer); resolve(false); }
      else if (Date.now() - t0 > ms) { clearInterval(timer); resolve(false); }
    }, 500);
  });
}

/* --------------------------- Packs del mundo --------------------------- */

function worldPackFile(slug, kind) {
  return path.join(worldDir(slug), kind === 'behavior' ? 'world_behavior_packs.json' : 'world_resource_packs.json');
}

function writeWorldPackFiles(slug, meta) {
  for (const kind of ['behavior', 'resource']) {
    const refs = (meta.packs && meta.packs[kind]) || [];
    const data = refs.map((r) => ({ pack_id: r.uuid, version: r.version || [1, 0, 0] }));
    fsx.writeJsonAtomic(worldPackFile(slug, kind), data);
  }
}

function getWorldPacks(slug) {
  assertWorld(slug);
  return {
    behavior: fsx.readJson(worldPackFile(slug, 'behavior'), []),
    resource: fsx.readJson(worldPackFile(slug, 'resource'), []),
  };
}

/* --------------------------- Clonado y borrado --------------------------- */

async function cloneWorld(slug, { newName, copyThumbnail = true, keepSeed = true }, actor = null) {
  const meta = loadMeta(slug);
  if (!meta) throw errors.notFound('Mundo no encontrado: ' + slug);
  const name = String(newName || '').trim();
  if (!validators.isWorldName(name)) throw errors.badRequest('Nombre del clon inválido.');
  let newSlug = validators.slugifyWorldName(name);
  if (RESERVED_SLUGS.has(newSlug)) newSlug += '-mundo';
  if (loadMeta(newSlug) || isRealDirectory(worldDir(newSlug))) {
    throw errors.conflict('Ya existe un mundo llamado así.');
  }
  const wasRunning = ['running', 'starting'].includes(bds.status().status);
  if (wasRunning) {
    // Copiar en vivo corrompe el levelDB: se detiene de forma controlada
    await bds.stop({ requestedBy: actor });
  }
  let copied = 0;
  if (isRealDirectory(worldDir(slug))) {
    copied = fsx.copyTree(worldDir(slug), worldDir(newSlug));
  }
  const cloneMeta = JSON.parse(JSON.stringify(meta));
  cloneMeta.id = newSlug;
  cloneMeta.displayName = name;
  cloneMeta.createdAt = new Date().toISOString();
  cloneMeta.updatedAt = cloneMeta.createdAt;
  cloneMeta.generated = copied > 0;
  cloneMeta.adopted = false;
  cloneMeta.clonedFrom = slug;
  if (!keepSeed) cloneMeta.seed = '';
  saveMeta(cloneMeta);
  if (copyThumbnail) {
    const src = findThumbnailFile(slug);
    if (src) {
      const targetName = path.basename(src).replace(slug, newSlug);
      fs.copyFileSync(src, path.join(DIRS.worldThumbnails, targetName));
    }
  }
  ensureJunction(newSlug);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'world.clone', target: `${slug} → ${newSlug}`, details: `${copied} archivos` });
  bus.emit(EVENTS.WORLD_CHANGED, { id: newSlug });
  return { id: newSlug, filesCopied: copied, serverWasStopped: wasRunning };
}

async function deleteWorld(slug, { confirmText }, actor = null) {
  if (confirmText !== slug) {
    throw errors.badRequest('Confirmación incorrecta: escribe el nombre exacto del mundo para confirmar.', { fix: 'Esta protección evita borrados accidentales.' });
  }
  const meta = loadMeta(slug);
  if (!meta && !isRealDirectory(worldDir(slug))) throw errors.notFound('Mundo no encontrado: ' + slug);
  // Backup de protección antes de borrar (etiqueta Recovery: la retención no la borra)
  if (hasLevelDat(slug)) {
    const backups = require('./backups');
    await backups.createBackup({ scope: 'world', worldSlug: slug, label: 'Recovery', requestedBy: actor });
  }
  const wasRunning = ['running', 'starting'].includes(bds.status().status);
  const active = getActiveWorldSlug() === slug;
  if (wasRunning && active) {
    await bds.stop({ requestedBy: actor });
  }
  // LIMPIEZA COMPLETA de referencias al mundo borrado, aunque el servidor esté
  // parado. Antes solo se limpiaba si estaba en marcha: level-name seguía
  // apuntando al mundo eliminado, el Dashboard mostraba "Mundo activo: <borrado>"
  // y el Health Check lo marcaba como problema crítico hasta refrescar a mano.
  if (active) {
    const tokens = properties.load(DIRS.serverProperties);
    properties.setMany(tokens, { 'level-name': 'world' });
    properties.save(DIRS.serverProperties, tokens);
    state.patch({ activeWorld: null });
  }
  removeLink(path.join(DIRS.server, 'worlds', slug));
  if (isRealDirectory(worldDir(slug))) fsx.removeTree(worldDir(slug));
  try { fs.unlinkSync(metaPath(slug)); } catch { /* sin registro */ }
  const thumb = findThumbnailFile(slug);
  if (thumb) { try { fs.unlinkSync(thumb); } catch { /* no crítico */ } }
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'world.delete', target: slug });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
  // Refresco inmediato de lo que depende del mundo activo (Dashboard, estado)
  bus.emit(EVENTS.SERVER_STATUS, { status: bds.status().status });
  return { deleted: slug, backupProtected: true, wasActive: active };
}

function editMeta(slug, patch, actor = null) {
  const meta = loadMeta(slug);
  if (!meta) throw errors.notFound('Mundo no encontrado: ' + slug);
  if (patch.displayName !== undefined) {
    const name = String(patch.displayName).trim();
    if (!validators.isWorldName(name)) throw errors.badRequest('Nombre para mostrar inválido.');
    meta.displayName = name;
  }
  if (patch.description !== undefined) {
    meta.description = String(patch.description).slice(0, 500);
  }
  saveMeta(meta);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'world.edit', target: slug });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
  return meta;
}

/* --------------------------- Thumbnails --------------------------- */

function findThumbnailFile(slug) {
  for (const ext of ['jpg', 'png', 'webp']) {
    const p = path.join(DIRS.worldThumbnails, `${slug}.${ext}`);
    if (fsx.fileExists(p)) return p;
  }
  return null;
}

function thumbnailInfo(slug) {
  const p = findThumbnailFile(slug);
  return p ? { hasCustom: true, ext: path.extname(p).slice(1), url: `/api/worlds/${slug}/thumbnail` }
    : { hasCustom: false, url: `/api/worlds/${slug}/thumbnail` };
}

/** Guarda una imagen personalizada (jpg/png/webp ya validados). */
function setThumbnail(slug, buffer) {
  assertWorld(slug);
  const type = validators.imageTypeFromBuffer(buffer);
  if (!type) {
    throw errors.badRequest('Formato de imagen no admitido. Usa JPG, PNG o WebP.',
      { why: 'El panel valida los bytes mágicos del archivo, no solo la extensión.' });
  }
  if (buffer.length > 5 * 1024 * 1024) {
    throw errors.badRequest('La imagen supera 5 MB. Reduce su tamaño e inténtalo de nuevo.');
  }
  // Eliminar variantes previas
  for (const ext of ['jpg', 'png', 'webp']) {
    try { fs.unlinkSync(path.join(DIRS.worldThumbnails, `${slug}.${ext}`)); } catch { /* no existía */ }
  }
  fsx.writeFile(path.join(DIRS.worldThumbnails, `${slug}.${type}`), buffer);
  const { append: audit } = require('../audit/audit');
  audit({ user: 'panel', action: 'world.thumbnail.set', target: slug });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
  return { ext: type };
}

function removeThumbnail(slug) {
  assertWorld(slug);
  const p = findThumbnailFile(slug);
  if (p) fs.unlinkSync(p);
  const { append: audit } = require('../audit/audit');
  audit({ user: 'panel', action: 'world.thumbnail.remove', target: slug });
  bus.emit(EVENTS.WORLD_CHANGED, { id: slug });
}

/**
 * Comprobación honesta de la capacidad de captura automática:
 * Bedrock Dedicated Server NO expone ninguna API de captura de pantalla.
 * Se verifica por versión y se devuelve la explicación para la UI.
 */
function captureCapability() {
  const ver = state.get().bdsVersion;
  return {
    supported: false,
    checkedVersion: ver || 'desconocida',
    reason: 'Bedrock Dedicated Server no ofrece ninguna API oficial para capturar imágenes del mundo desde el servidor. Es una limitación real de la plataforma, no del panel.',
    alternatives: [
      'Sube una captura hecida desde el juego (F2 en PC con la captura en tu galería, o botón de captura en Android/iPhone).',
      'Usa la imagen predeterminada generada por el panel para identificar el mundo.',
    ],
  };
}

/** SVG determinista como imagen predeterminada (identificable por slug+seed). */
function generateThumbSvg(slug, displayName) {
  let h = 0;
  const key = slug + '|' + (displayName || '');
  for (let i = 0; i < key.length; i++) { h = (h * 31 + key.charCodeAt(i)) >>> 0; }
  const hue = h % 360;
  const hue2 = (hue + 40) % 360;
  const letter = (displayName || slug || 'M').trim().charAt(0).toUpperCase() || 'M';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288" viewBox="0 0 512 288">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${hue},45%,28%)"/><stop offset="1" stop-color="hsl(${hue2},50%,18%)"/>
  </linearGradient></defs>
  <rect width="512" height="288" fill="url(#g)"/>
  <g fill="none" stroke="hsl(${hue},40%,40%)" stroke-width="1.5" opacity="0.5">
    <path d="M0 200 L120 150 L240 190 L360 130 L512 170"/>
    <path d="M0 230 L140 185 L260 225 L390 165 L512 205"/>
  </g>
  <circle cx="410" cy="80" r="34" fill="hsl(${hue2},55%,55%)" opacity="0.85"/>
  <rect x="24" y="96" width="120" height="120" rx="14" fill="rgba(0,0,0,0.35)"/>
  <text x="84" y="178" font-family="Segoe UI, Arial, sans-serif" font-size="64" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

/** Aplica gamerules de creación (PvP, respawn inmediato, keepInventory) vía comandos. */
function applyCreationRules(slug, actor = null) {
  const meta = loadMeta(slug);
  if (!meta || !meta.creationRules) return { applied: [] };
  const rules = meta.creationRules;
  const applied = [];
  const cmds = [];
  if (rules.pvp === false) cmds.push('gamerule pvp false');
  if (rules.immediateRespawn) cmds.push('gamerule doimmediaterespawn true');
  if (rules.keepInventory) cmds.push('gamerule keepinventory true');
  for (const c of cmds) {
    try { bds.sendCommand(c); applied.push(c); } catch { /* servidor parado */ }
  }
  return { applied };
}

module.exports = {
  inventory, getWorld, assertWorld, loadMeta, saveMeta, worldDir,
  getActiveWorldSlug, ensureJunction, removeLink,
  createWorld, activateWorld, cloneWorld, deleteWorld, editMeta,
  worldPackFile, writeWorldPackFiles, getWorldPacks,
  findThumbnailFile, thumbnailInfo, setThumbnail, removeThumbnail,
  captureCapability, generateThumbSvg, applyCreationRules,
  hasLevelDat, readLevelInfo, RESERVED_SLUGS,
};
