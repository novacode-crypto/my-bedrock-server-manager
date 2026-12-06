/**
 * content.js — Content Manager: importación y gestión de .mcaddon/.mcpack.
 * Analiza manifest.json reales (UUID, version, modules, dependencies, min_engine_version),
 * calcula compatibilidad honesta con la versión del servidor y gestiona instalación
 * (server/*_packs) y asociación a mundos (world_*_packs.json).
 * NO soporta .jar de Java: se rechaza con explicación.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const zip = require('../util/zip');
const validators = require('../util/validators');
const errors = require('../core/errors');
const state = require('../core/state');
const { bus, EVENTS } = require('../core/events');

const CATEGORIES = ['addons', 'behavior-packs', 'resource-packs', 'skins', 'shaders'];

function metaFile(uuid) { return path.join(DIRS.content, 'metadata', uuid + '.json'); }
function manifestFile(uuid) { return path.join(DIRS.content, 'manifests', uuid + '.json'); }

/** Extensión almacenada del pack_icon extraído (o null si no hay). */
function storedIconFile(uuid) {
  for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
    const p = path.join(DIRS.contentIcons, uuid + '.' + ext);
    if (fsx.fileExists(p)) return p;
  }
  return null;
}

/**
 * Extrae el pack_icon.png/jpg/webp del pack (vive en la raíz del pack, junto a
 * manifest.json) y lo guarda en content/icons/<uuid>.<ext> para servirlo en la
 * biblioteca SIN descomprimir nada en cada página. Devuelve la extensión o null.
 */
function extractIcon(zipBuf, packRoot, uuid) {
  for (const e of zip.readCentralDirectory(zipBuf)) {
    if (e.isDir) continue;
    if (!e.name.startsWith(packRoot)) continue;
    const rel = e.name.slice(packRoot.length);
    if (!/^pack_icon\.(png|jpe?g|webp)$/i.test(rel)) continue;
    const ext = rel.split('.').pop().toLowerCase() === 'jpeg' ? 'jpg' : rel.split('.').pop().toLowerCase();
    fsx.ensureDir(DIRS.contentIcons);
    fs.writeFileSync(path.join(DIRS.contentIcons, uuid + '.' + ext), zip.readEntryData(zipBuf, e));
    return ext;
  }
  return null;
}

/**
 * Localiza el icono de un pack: primero el extraído en content/icons/, luego el
 * pack_icon original dentro de la carpeta de la biblioteca (packs importados
 * antes de que existiera la extracción). Ruta absoluta o null.
 */
function findIconFile(uuid, category, folder) {
  const stored = storedIconFile(uuid);
  if (stored) return stored;
  if (category && folder && validators.isSafeRelativePath(folder)) {
    const lib = path.join(libraryFolder(category), folder);
    if (fsx.dirExists(lib)) {
      for (const f of fsx.listFiles(lib)) {
        if (/^pack_icon\.(png|jpe?g|webp)$/i.test(f)) return path.join(lib, f);
      }
    }
  }
  return null;
}

function libraryFolder(kind) {
  return path.join(DIRS.content, kind);
}

/* ----------------------------- Importación ----------------------------- */

/**
 * Importa un .mcaddon (varios packs) o .mcpack (un pack).
 * Devuelve la lista de packs importados con su estado de compatibilidad.
 */
function importContent(buffer, filename, actor = null) {
  const fname = String(filename || '');
  const lower = fname.toLowerCase();
  if (lower.endsWith('.jar')) {
    throw errors.badRequest(
      'Los archivos .jar de Java NO son compatibles con Bedrock.',
      { why: 'Bedrock Edition no ejecuta mods de Java Edition; son juegos distintos con formatos incompatibles.', fix: 'Busca la versión Bedrock del contenido (.mcaddon o .mcpack) o pide al creador el port oficial.' },
    );
  }
  if (!lower.endsWith('.mcaddon') && !lower.endsWith('.mcpack')) {
    throw errors.badRequest('Solo se admiten archivos .mcaddon o .mcpack.');
  }
  if (buffer.length > 300 * 1024 * 1024) {
    throw errors.badRequest('El archivo supera 300 MB.');
  }
  let entries;
  try {
    entries = zip.readCentralDirectory(buffer);
  } catch (e) {
    throw errors.badRequest('El archivo no es un ZIP válido: ' + e.message);
  }
  const manifestEntries = entries.filter((e) => !e.isDir && /manifest\.json$/i.test(e.name) && !/subpacks\//i.test(e.name));
  if (!manifestEntries.length) {
    throw errors.badRequest('No se encontró ningún manifest.json dentro del archivo.',
      { why: 'Un .mcaddon/.mcpack válido contiene una carpeta por pack con su manifest.json.', fix: 'Verifica que el archivo proviene de una fuente legítima de contenido Bedrock.' });
  }
  const imported = [];
  for (const me of manifestEntries) {
    const packRoot = me.name.replace(/manifest\.json$/i, '');
    try {
      const manifestBuf = zip.readEntryData(buffer, me);
      const manifest = JSON.parse(manifestBuf.toString('utf8'));
      const res = importPack(buffer, manifest, packRoot, fname, actor);
      imported.push(res);
    } catch (e) {
      if (e.status) throw e;
      throw errors.badRequest(`Manifest inválido en "${me.name}": ${e.message}`);
    }
  }
  if (!imported.length) throw errors.badRequest('No se importó ningún pack válido.');
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.import', target: fname, details: `${imported.length} pack(s)` });
  bus.emit(EVENTS.WORLD_CHANGED, { content: true });
  return imported;
}

function importPack(zipBuf, manifest, packRoot, filename, actor) {
  const header = manifest.header || {};
  if (!validators.isUUID(header.uuid)) {
    throw errors.badRequest('El manifest no tiene un UUID de cabecera válido.');
  }
  const moduleTypes = (manifest.modules || []).map((m) => m.type);
  let kind = 'addons';
  if (moduleTypes.includes('data')) kind = 'behavior-packs';
  else if (moduleTypes.includes('resources')) kind = 'resource-packs';
  else if (moduleTypes.includes('skin_pack')) kind = 'skins';
  if (kind === 'resource-packs' && /shader|rtx|deferred|vibrant visual|pbr/i.test(`${header.name || ''} ${header.description || ''}`)) {
    kind = 'shaders';
  }
  const version = Array.isArray(header.version) ? header.version.map((n) => Number(n) || 0) : [1, 0, 0];
  const minEngine = Array.isArray(header.min_engine_version) ? header.min_engine_version.map((n) => Number(n) || 0) : null;
  // En el formato real de Bedrock, "dependencies" es un array al nivel superior del manifest
  const dependencies = Array.isArray(manifest.dependencies) ? manifest.dependencies : [];

  // Copiar la carpeta del pack a la biblioteca
  const folderName = `${validators.slugifyWorldName(header.name || 'pack')}-${header.uuid.slice(0, 8)}`;
  const destDir = path.join(libraryFolder(kind), folderName);
  if (fsx.dirExists(destDir)) fsx.removeTree(destDir);
  fsx.ensureDir(destDir);
  let filesCopied = 0;
  for (const e of zip.readCentralDirectory(zipBuf)) {
    if (e.isDir) continue;
    if (!e.name.startsWith(packRoot)) continue;
    const rel = e.name.slice(packRoot.length);
    if (!rel) continue;
    if (!validators.isSafeRelativePath(rel)) continue;
    const data = zip.readEntryData(zipBuf, e);
    const target = path.resolve(destDir, rel);
    if (!target.startsWith(path.resolve(destDir) + path.sep)) continue;
    fsx.ensureDir(path.dirname(target));
    fs.writeFileSync(target, data);
    filesCopied++;
  }
  // Manifest dentro del pack
  fsx.writeJsonAtomic(path.join(destDir, 'manifest.json'), manifest);
  fsx.writeJsonAtomic(manifestFile(header.uuid), manifest);

  // Icono del pack (pack_icon.png junto al manifest): se guarda aparte para la biblioteca
  const iconExt = extractIcon(zipBuf, packRoot, header.uuid);

  const compat = computeCompatibility({ minEngine, dependencies });
  const meta = {
    uuid: header.uuid,
    name: header.name || 'Pack sin nombre',
    summary: header.description || '',
    kind,
    category: kind,
    version,
    versionText: version.join('.'),
    minEngineVersion: minEngine,
    dependencies,
    subpacks: (manifest.subpacks || []).map((s) => s.name),
    fileName: filename,
    folder: folderName,
    iconExt,
    importedAt: new Date().toISOString(),
    importedBy: actor ? actor.username : null,
    approved: false, // para MiniAdmin: solo contenido aprobado por SuperAdmin
    installed: false,
    filesCopied,
    ...compat,
  };
  fsx.writeJsonAtomic(metaFile(header.uuid), meta);
  if (meta.compatStatus === 'incompatible' || meta.compatStatus === 'missing-dependency') {
    const { push } = require('./notifications');
    push({
      type: 'content', severity: 'warn',
      title: 'Contenido importado con advertencias',
      body: `${meta.name}: ${meta.compatMessage}`,
    });
  }
  return meta;
}

/** Compatibilidad honesta contra la versión real del servidor. */
function computeCompatibility({ minEngine, dependencies }) {
  const serverVersion = state.get().bdsVersion;
  let compatStatus = 'unknown';
  let compatMessage = 'No se puede determinar: el panel no conoce aún la versión del servidor (arranca el servidor una vez para detectarla).';
  if (minEngine && serverVersion) {
    const cmp = validators.compareVersions(minEngine.join('.'), serverVersion);
    if (cmp > 0) {
      compatStatus = 'incompatible';
      compatMessage = `Requiere Bedrock ${minEngine.join('.')} y el servidor es ${serverVersion}. Los clientes o el servidor más antiguos pueden fallar.`;
    } else {
      compatStatus = 'compatible';
      compatMessage = `Compatible con el servidor ${serverVersion} (requisito mínimo ${minEngine.join('.')}).`;
    }
  } else if (minEngine && !serverVersion) {
    compatStatus = 'unknown';
    compatMessage = `Requiere Bedrock ${minEngine.join('.')}. El servidor aún no reportó su versión.`;
  }
  // Dependencias faltantes
  const missing = [];
  const lib = listLibrary();
  const knownUuids = new Set(lib.map((m) => m.uuid));
  for (const dep of (dependencies || [])) {
    if (dep.uuid && !knownUuids.has(dep.uuid)) missing.push(dep.uuid);
  }
  if (missing.length && compatStatus !== 'incompatible') {
    compatStatus = 'missing-dependency';
    compatMessage = `Faltan dependencias (instálalas primero): ${missing.join(', ')}`;
  }
  return { compatStatus, compatMessage, missingDependencies: missing };
}

/* ----------------------------- Biblioteca ----------------------------- */

function listLibrary({ category = '', q = '' } = {}) {
  const out = [];
  const metaFiles = fsx.listFiles(path.join(DIRS.content, 'metadata'), '.json');
  for (const f of metaFiles) {
    const m = fsx.readJson(path.join(DIRS.content, 'metadata', f), null);
    if (!m) continue;
    if (category && m.category !== category) continue;
    if (q && !(`${m.name} ${m.summary}`.toLowerCase().includes(q.toLowerCase()))) continue;
    out.push({
      ...m,
      installed: isInstalled(m.uuid),
      libraryPathExists: fsx.dirExists(path.join(libraryFolder(m.category), m.folder || '')),
    });
  }
  out.sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
  return out;
}

function getMeta(uuid) {
  const m = fsx.readJson(metaFile(uuid), null);
  if (!m) throw errors.notFound('Contenido no encontrado en la biblioteca.');
  return m;
}

function saveMeta(m) {
  fsx.writeJsonAtomic(metaFile(m.uuid), m);
}

function installedDirsFor(kind) {
  if (kind === 'behavior-packs') return [path.join(DIRS.server, 'behavior_packs')];
  if (kind === 'skins') return [path.join(DIRS.server, 'development_skin_packs')];
  return [path.join(DIRS.server, 'resource_packs')];
}

function isInstalled(uuid) {
  const m = fsx.readJson(metaFile(uuid), null);
  if (!m) return false;
  return installedDirsFor(m.category).some((dir) => {
    const p = path.join(dir, m.folder || '');
    return fsx.dirExists(p) && fsx.fileExists(path.join(p, 'manifest.json'));
  });
}

/** Copia el pack de la biblioteca a server/*_packs para que BDS lo cargue. */
function installToServer(uuid, actor = null) {
  const m = getMeta(uuid);
  if (m.category === 'shaders' || m.category === 'skins') {
    const { push } = require('./notifications');
    push({
      type: 'content', severity: 'warn',
      title: 'Contenido con compatibilidad dependiente del cliente',
      body: m.category === 'shaders'
        ? 'Los shaders los aplica el CLIENTE (render de cada dispositivo); el servidor solo distribuye el pack. La compatibilidad real depende de la plataforma y del render pipeline de cada dispositivo.'
        : 'Las skins son del cliente: el servidor no las asigna ni las cambia.',
    });
  }
  const destDir = path.join(installedDirsFor(m.category)[0], m.folder);
  fsx.ensureDir(path.dirname(destDir));
  const src = path.join(libraryFolder(m.category), m.folder);
  if (!fsx.dirExists(src)) throw errors.notFound('La carpeta del pack no está en la biblioteca (¿se borró manualmente?).');
  if (fsx.dirExists(destDir)) fsx.removeTree(destDir);
  fsx.copyTree(src, destDir);
  if (!fsx.fileExists(path.join(destDir, 'manifest.json'))) {
    throw errors.conflict('El pack instalado no tiene manifest.json: no será cargado por BDS.');
  }
  m.installed = true;
  saveMeta(m);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.install', target: m.name, details: uuid });
  return { installed: true, folder: m.folder };
}

/** Quita el pack de server/*_packs. Exige desasociarlo antes de los mundos. */
function uninstallFromServer(uuid, actor = null) {
  const m = getMeta(uuid);
  const associated = findAssociations(uuid);
  if (associated.length) {
    throw errors.conflict(
      `El pack está asociado a ${associated.length} mundo(s): ${associated.map((a) => a.world).join(', ')}.`,
      { fix: 'Desasócialo de esos mundos desde la ficha del contenido antes de desinstalarlo.' },
    );
  }
  for (const dir of installedDirsFor(m.category)) {
    const p = path.join(dir, m.folder);
    if (fsx.dirExists(p)) fsx.removeTree(p);
  }
  m.installed = false;
  saveMeta(m);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.uninstall', target: m.name, details: uuid });
  return { installed: false };
}

/** Asocia el pack instalado a un mundo (edita world_*_packs.json real). */
function associateToWorld(uuid, worldSlug, actor = null) {
  const m = getMeta(uuid);
  if (!isInstalled(uuid)) {
    throw errors.badRequest('Primero instala el pack en el servidor.', { fix: 'Usa "Instalar en servidor" en la ficha del contenido.' });
  }
  if (m.category === 'shaders' || m.category === 'skins') {
    throw errors.badRequest(
      m.category === 'shaders'
        ? 'Los shaders no se asocian por mundo en BDS: instala el pack en el servidor y actívalo según el cliente.'
        : 'Las skins son del cliente y no se asocian a mundos del servidor.',
    );
  }
  const worlds = require('./worlds');
  const meta = worlds.loadMeta(worldSlug);
  if (!meta) throw errors.notFound('Mundo no encontrado: ' + worldSlug);
  const kind = m.category === 'behavior-packs' ? 'behavior' : 'resource';
  const list = fsx.readJson(worlds.worldPackFile(worldSlug, kind), []);
  if (!list.some((r) => r.pack_id === uuid)) {
    list.push({ pack_id: uuid, version: m.version || [1, 0, 0] });
  }
  fsx.writeJsonAtomic(worlds.worldPackFile(worldSlug, kind), list);
  meta.packs[kind] = list.map((r) => ({ uuid: r.pack_id, version: r.version }));
  worlds.saveMeta(meta);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.associate', target: `${m.name} → ${worldSlug}` });
  return { associated: true, world: worldSlug, kind };
}

function dissociateFromWorld(uuid, worldSlug, actor = null) {
  const m = getMeta(uuid);
  const worlds = require('./worlds');
  const meta = worlds.loadMeta(worldSlug);
  if (!meta) throw errors.notFound('Mundo no encontrado: ' + worldSlug);
  for (const kind of ['behavior', 'resource']) {
    const list = fsx.readJson(worlds.worldPackFile(worldSlug, kind), []).filter((r) => r.pack_id !== uuid);
    fsx.writeJsonAtomic(worlds.worldPackFile(worldSlug, kind), list);
    if (meta.packs) meta.packs[kind] = list.map((r) => ({ uuid: r.pack_id, version: r.version }));
  }
  worlds.saveMeta(meta);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.dissociate', target: `${m.name} ← ${worldSlug}` });
  return { associated: false };
}

/** Busca en qué mundos está referenciado un pack. */
function findAssociations(uuid) {
  const worlds = require('./worlds');
  const out = [];
  for (const w of worlds.inventory()) {
    for (const kind of ['behavior', 'resource']) {
      const list = fsx.readJson(worlds.worldPackFile(w.id, kind), []);
      if (list.some((r) => r.pack_id === uuid)) out.push({ world: w.id, kind });
    }
  }
  return out;
}

/** SuperAdmin aprueba contenido para uso de MiniAdmin. */
function setApproved(uuid, approved, actor = null) {
  const m = getMeta(uuid);
  m.approved = !!approved;
  saveMeta(m);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.approve', target: m.name, details: approved ? 'aprobado' : 'revocado' });
  return m;
}

function deleteFromLibrary(uuid, actor = null) {
  const m = getMeta(uuid);
  if (isInstalled(uuid)) throw errors.conflict('El pack está instalado en el servidor: desinstálalo primero.');
  const associated = findAssociations(uuid);
  if (associated.length) throw errors.conflict('El pack está asociado a mundos: desasócialo primero.');
  const dir = path.join(libraryFolder(m.category), m.folder);
  if (fsx.dirExists(dir)) fsx.removeTree(dir);
  const icon = storedIconFile(uuid);
  if (icon) { try { fs.unlinkSync(icon); } catch { /* no crítico */ } }
  try { fs.unlinkSync(metaFile(uuid)); } catch { /* no crítico */ }
  try { fs.unlinkSync(manifestFile(uuid)); } catch { /* no crítico */ }
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'content.delete', target: m.name, details: uuid });
  return { deleted: uuid };
}

/** Recalcula compatibilidad de toda la biblioteca (útil tras detectar versión). */
function refreshCompatibility() {
  const lib = listLibrary();
  const serverVersion = state.get().bdsVersion;
  const updated = [];
  for (const m of lib) {
    const res = computeCompatibility({ minEngine: m.minEngineVersion, dependencies: m.dependencies || [] });
    Object.assign(m, res);
    // Dependencias pueden existir ahora
    if ((!res.missingDependencies || res.missingDependencies.length === 0) && m.compatStatus === 'missing-dependency' && serverVersion) {
      const cmp = m.minEngineVersion ? validators.compareVersions(m.minEngineVersion.join('.'), serverVersion) : -1;
      m.compatStatus = cmp > 0 ? 'incompatible' : 'compatible';
      m.compatMessage = `Dependencias resueltas. ${m.compatMessage}`;
    }
    saveMeta({ ...m });
    updated.push(m.uuid);
  }
  return updated.length;
}

module.exports = {
  CATEGORIES, importContent, listLibrary, getMeta, installToServer, uninstallFromServer,
  associateToWorld, dissociateFromWorld, findAssociations, setApproved, deleteFromLibrary,
  isInstalled, refreshCompatibility, computeCompatibility, findIconFile,
};
