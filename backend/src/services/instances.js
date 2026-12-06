/**
 * instances.js — Servidores múltiples (nivel mínimo): el panel puede CREAR y
 * CONSERVAR varias instancias de Bedrock Dedicated Server (cada una con su
 * propia carpeta, versión, puerto y mundo) y ACTIVAR una a la vez.
 *
 * Arquitectura:
 *  - La instancia "principal" es la carpeta server/ de siempre (no se migra nada).
 *  - Las instancias adicionales viven en servers/<id>/.
 *  - data/instances.json guarda el registro y qué instancia está activa.
 *  - Al activar, config.setActiveServerDir() reapunta DIRS.server/bdsExe/
 *    serverProperties, de modo que TODO el panel (consola, mundos, backups,
 *    jugadores, salud, actualizaciones) pasa a gestionar la instancia activa.
 *  - Solo puede estar en marcha una instancia a la vez: activar exige el
 *    servidor detenido.
 *
 * Versión de cliente: la convención oficial de Bedrock es que el cliente
 * necesario es EXACTAMENTE la misma versión de juego que el paquete del
 * servidor (bedrock-server-1.26.66.1 → cliente 1.26.66). No existe un archivo
 * oficial de Mojang que mapee cliente↔servidor: la equivalencia 1:1 es la
 * regla de compatibilidad del protocolo. Cada instancia guarda su versión de
 * cliente calculada para mostrarla como información al administrador.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { DIRS, setActiveServerDir, getActiveInstanceId } = require('../config');
const fsx = require('../util/fsx');
const validators = require('../util/validators');
const errors = require('../core/errors');
const state = require('../core/state');
const { bus, EVENTS } = require('../core/events');
const log = require('../util/log');

const DEFAULT_PORT = 19132;
const PRINCIPAL_ID = 'principal';

/* ------------------------------ Registro ------------------------------ */

let cache = null;

function registry() {
  if (cache) return cache;
  const disk = fsx.readJson(DIRS.instancesFile, null);
  if (disk && Array.isArray(disk.instances) && disk.instances.length) {
    cache = disk;
  } else {
    // Primer arranque: la carpeta server/ de siempre se registra como "principal".
    cache = {
      activeId: PRINCIPAL_ID,
      instances: [{
        id: PRINCIPAL_ID,
        name: 'Principal',
        dir: DIRS.defaultServer,
        version: state.get().bdsVersion || null,
        clientVersion: clientVersionFor(state.get().bdsVersion),
        createdAt: new Date().toISOString(),
      }],
    };
    save();
  }
  // Sincroniza las rutas dinámicas con la instancia activa registrada
  const act = cache.instances.find((i) => i.id === cache.activeId) || cache.instances[0];
  setActiveServerDir(act.dir, act.id);
  return cache;
}

function save() {
  try {
    fsx.writeJsonAtomic(DIRS.instancesFile, cache);
  } catch (e) {
    log.warn('No se pudo guardar el registro de instancias:', e.message);
  }
}

function find(id) {
  const reg = registry();
  const entry = reg.instances.find((i) => i.id === String(id || ''));
  if (!entry) throw errors.notFound(`La instancia "${id}" no existe.`, { fix: 'Consulta la lista de instancias en el Dashboard.' });
  return entry;
}

function slugify(name) {
  const s = String(name || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return s || 'servidor';
}

/* --------------------------- Versión de cliente --------------------------- */

/**
 * Versión de cliente que corresponde a un build de servidor.
 * '1.26.66.1' → '1.26.66' · '1.21.62.01' → '1.21.62' · previews se dejan igual.
 * Regla de Bedrock: cliente y servidor deben estar en la misma versión de juego.
 */
function clientVersionFor(version) {
  const v = String(version || '').trim();
  if (!v) return null;
  if (v.includes('-preview')) return v;
  const m = v.match(/^(\d+\.\d+\.\d+)/);
  return m ? m[1] : v;
}

/* ------------------------------ Puertos ------------------------------ */

function readPorts(dir) {
  let port = DEFAULT_PORT;
  let portv6 = DEFAULT_PORT + 1;
  try {
    const text = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
    const p = text.match(/^server-port\s*=\s*(\d+)\s*$/m);
    const p6 = text.match(/^server-portv6\s*=\s*(\d+)\s*$/m);
    if (p) port = parseInt(p[1], 10) || port;
    if (p6) portv6 = parseInt(p6[1], 10) || portv6;
  } catch { /* propiedades ausentes: valores por defecto */ }
  return { port, portv6 };
}

/** Asigna el primer par de puertos (UDP juego + IPv6) libre entre instancias. */
function allocatePort() {
  const used = new Set();
  for (const i of registry().instances) {
    const { port, portv6 } = readPorts(i.dir);
    used.add(port); used.add(portv6);
  }
  let p = DEFAULT_PORT + 2; // 19132/19133 ya son de la principal
  while (used.has(p) || used.has(p + 1)) p += 2;
  return { port: p, portv6: p + 1 };
}

/** Fija server-port y server-portv6 en el server.properties de una carpeta. */
function writePorts(dir, { port, portv6 }) {
  const file = path.join(dir, 'server.properties');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* se crea abajo */ }
  const setLine = (src, key, value) => {
    const re = new RegExp(`^${key}\\s*=.*$`, 'm');
    if (re.test(src)) return src.replace(re, `${key}=${value}`);
    const sep = src.endsWith('\n') || src === '' ? '' : '\n';
    return `${src}${sep}${key}=${value}\n`;
  };
  text = setLine(text, 'server-port', port);
  text = setLine(text, 'server-portv6', portv6);
  fsx.writeFileAtomic(file, text);
}

/* ------------------------------ Consultas ------------------------------ */

function bdsRunningStatus() {
  try { return require('./bds').status().status; } catch { return 'stopped'; }
}

function decorate(entry) {
  const exe = path.join(entry.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server');
  const installed = fsx.fileExists(exe) || !!process.env.MBS_BDS_EXECUTABLE;
  const ports = readPorts(entry.dir);
  return {
    id: entry.id,
    name: entry.name,
    version: entry.version || null,
    clientVersion: entry.clientVersion || clientVersionFor(entry.version),
    port: ports.port,
    portv6: ports.portv6,
    dir: path.relative(DIRS.root, entry.dir) || entry.dir,
    installed,
    active: entry.id === getActiveInstanceId(),
    createdAt: entry.createdAt || null,
  };
}

function list() {
  const reg = registry();
  const bdsStatus = bdsRunningStatus();
  return {
    activeId: reg.activeId,
    runningStatus: bdsStatus,
    canSwitch: ['stopped', 'crashed', 'crash_loop'].includes(bdsStatus),
    instances: reg.instances.map(decorate),
  };
}

/* ------------------------------ Acciones ------------------------------ */

/** Activa una instancia: exige el servidor detenido y reapunta todo el panel. */
function activate(id, { requestedBy = null } = {}) {
  const reg = registry();
  const entry = find(id);
  const st = bdsRunningStatus();
  if (!['stopped', 'crashed', 'crash_loop'].includes(st)) {
    throw errors.conflict('No se puede cambiar de instancia con el servidor en marcha.', {
      why: 'Cada instancia tiene su propio mundo y puerto; cambiar de instancia detiene el servicio para los jugadores conectados.',
      fix: 'Detén el servidor y vuelve a intentarlo.',
    });
  }
  const bds = require('./bds');
  const orphan = bds.externalPid();
  if (orphan) bds.killExternalSync(orphan);
  setActiveServerDir(entry.dir, entry.id);
  reg.activeId = entry.id;
  save();
  bds.resetRuntimeInfo();

  // CONSISTENCIA MULTI-INSTANCIA: el mundo activo pasa a ser el level-name de
  // la server.properties de ESTA instancia (no el del mundo de la anterior) y
  // se auto-repara el enlace server/worlds/<mundo> si faltaba. Si el level-name
  // apunta a algo que ya no existe (mundo borrado, valor por defecto del zip
  // oficial), NO se anuncia como mundo activo: se deja vacío para que el panel
  // muestre "ninguno definido" en vez de un mundo fantasma.
  let activeWorld = null;
  try {
    const worlds = require('./worlds');
    const prop = worlds.getActiveWorldSlug();
    if (prop && (worlds.loadMeta(prop) || fsx.dirExists(worlds.worldDir(prop)))) {
      activeWorld = prop;
      worlds.ensureJunction(activeWorld);
    }
  } catch (e) { log.warn('No se pudo sincronizar el mundo de la instancia:', e.message); }
  state.patch({ bdsVersion: entry.version || null, activeWorld: activeWorld || null });

  bus.emit(EVENTS.SERVER_STATUS, { status: 'stopped', instanceId: entry.id, instanceName: entry.name });
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'instances.activate', target: entry.id, ip: '' });
  log.info(`Instancia activa: ${entry.name} (${entry.id})`);
  return list();
}

/** Sincroniza la versión detectada por el banner de BDS con el registro. */
function noteVersion(fullBuild) {
  try {
    const reg = registry();
    const entry = reg.instances.find((i) => i.id === reg.activeId);
    if (!entry || entry.version === fullBuild) return;
    entry.version = fullBuild;
    entry.clientVersion = clientVersionFor(fullBuild);
    save();
  } catch { /* nunca rompe el parseo de consola */ }
}

/**
 * Crea una instancia nueva instalando una versión del catálogo oficial.
 * Descarga (o reutiliza) el zip verificado, extrae COMPLETO en servers/<id>/,
 * asigna un par de puertos libre y la registra como inactiva.
 */
async function create({ name, version, channel = 'release', requestedBy = null } = {}) {
  const reg = registry();
  const cleanName = String(name || '').trim().slice(0, 40);
  if (!cleanName) throw errors.badRequest('Ponle un nombre a la instancia (ej. "Amigos", "Pruebas").');
  const id = slugify(cleanName);
  if (reg.instances.some((i) => i.id === id)) {
    throw errors.conflict(`Ya existe una instancia llamada "${id}".`, { fix: 'Elige otro nombre.' });
  }
  const dir = path.join(DIRS.serversRoot, id);
  if (fsx.dirExists(dir)) {
    throw errors.conflict(`Ya existe la carpeta servers/${id}.`, { fix: 'Elige otro nombre para la instancia.' });
  }

  const versions = require('./versions');
  const updates = require('./updates');
  const zip = require('../util/zip');
  const { diskFree } = require('./health');

  emit('precheck', 2, `Comprobaciones para la nueva instancia "${cleanName}"...`);
  const free = diskFree();
  if (free !== null && free < 1.5 * 1024 ** 3) {
    throw errors.conflict('Espacio insuficiente para crear otra instancia (se necesitan ~1.5 GB libres).');
  }

  const detail = await versions.getVersionDetail({ version, channel });
  if (!detail.available) {
    throw errors.badRequest(detail.reason || 'La versión no está disponible para descarga.', { fix: detail.fix });
  }
  const fullBuild = detail.fullBuild || version;

  // Zip: reutiliza el ya descargado si su SHA-256 coincide (reintentos sin red)
  const dest = path.join(DIRS.downloads, `bedrock-server-${fullBuild}.zip`);
  let zipFile = null;
  if (detail.sha256 && fsx.fileExists(dest)) {
    emit('precheck', 4, 'Comprobando el zip ya descargado (SHA-256)...');
    const existing = await versions.sha256File(dest);
    if (existing.toLowerCase() === String(detail.sha256).toLowerCase()) {
      zipFile = dest;
      emit('download', 45, 'Usando el zip ya descargado y verificado (no se descarga de nuevo).');
    }
  }
  if (!zipFile) {
    emit('download', 6, `Descargando bedrock-server-${fullBuild}.zip desde minecraft.net...`);
    zipFile = await updates.downloadOfficialZip(fullBuild, detail.url);
  }
  if (detail.sha256) {
    emit('validate', 45, 'Verificando SHA-256 del paquete...');
    const hash = await versions.sha256File(zipFile);
    if (hash.toLowerCase() !== String(detail.sha256).toLowerCase()) {
      try { fs.unlinkSync(zipFile); } catch { /* limpiar */ }
      throw errors.badRequest('El SHA-256 del paquete NO coincide con el publicado por el índice verificado.', {
        why: 'La descarga podría estar corrupta o manipulada; se descartó.',
        fix: 'Reintenta la creación de la instancia.',
      });
    }
  }

  // Extracción COMPLETA en la carpeta de la instancia (mundo nuevo incluido)
  emit('validate', 55, 'Validando el paquete (integridad CRC + bedrock_server.exe)...');
  const zipBuf = fsx.readFile(zipFile);
  const ver = zip.verifyZip(zipBuf);
  if (!ver.files) throw errors.badRequest('El paquete no pasó la validación de integridad.');
  fsx.ensureDir(dir);
  try {
    emit('extract', 60, `Extrayendo el servidor en servers/${id}/...`);
    zip.extractZip(zipBuf, dir, {
      stripFirstSegment: false,
      onEntry: (nm, done, total) => {
        const pct = 60 + Math.floor(done / total * 34);
        if (done % 25 === 0) emit('extract', pct, `Instalando ${nm}`);
      },
    });
  } catch (e) {
    try { fsx.removeTree(dir); } catch { /* limpieza */ }
    emit('error', 100, `Fallo extrayendo el paquete: ${e.message}`);
    throw errors.internal('La creación de la instancia falló al extraer el paquete.', { why: e.message });
  }
  if (!fsx.fileExists(path.join(dir, 'bedrock_server.exe')) && !fsx.fileExists(path.join(dir, 'bedrock_server'))) {
    try { fsx.removeTree(dir); } catch { /* limpieza */ }
    throw errors.internal('Tras extraer no se encontró el ejecutable del servidor.', {
      fix: 'Revisa el espacio en disco e inténtalo de nuevo; el zip queda en downloads/ para reintentar.',
    });
  }

  // Puertos propios (evita chocar con las instancias existentes)
  const ports = allocatePort();
  writePorts(dir, ports);

  const entry = {
    id,
    name: cleanName,
    dir,
    version: fullBuild,
    clientVersion: clientVersionFor(fullBuild),
    createdAt: new Date().toISOString(),
  };
  reg.instances.push(entry);
  save();

  // Si la instancia activa no tiene servidor instalado, esta nueva pasa a ser la activa
  const active = reg.instances.find((i) => i.id === reg.activeId);
  const activeInstalled = active && (fsx.fileExists(path.join(active.dir, 'bedrock_server.exe'))
    || fsx.fileExists(path.join(active.dir, 'bedrock_server')));
  if (!activeInstalled) {
    try { activate(id, { requestedBy }); } catch { /* se queda inactiva si algo falla */ }
  }

  emit('done', 100, `Instancia "${cleanName}" creada con Bedrock ${fullBuild} (puertos UDP ${ports.port}/${ports.portv6}).`);
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'instances.create', target: id, details: `versión ${fullBuild}`, ip: '' });
  const { push } = require('./notifications');
  push({ type: 'server', severity: 'ok', title: 'Nueva instancia creada', body: `"${cleanName}" con Bedrock ${fullBuild} en servers/${id}/ · puertos UDP ${ports.port}/${ports.portv6}. Cliente necesario en los celulares: ${clientVersionFor(fullBuild)}.` });
  return list();
}

/**
 * Fija la versión de una instancia del registro (se usa tras instalar/actualizar
 * binarios SIN iniciar el servidor: hasta que el banner confirme, TODAS las
 * vistas muestran la misma versión porque la fuente es el registro).
 */
function setVersion(id, fullBuild) {
  try {
    const reg = registry();
    const entry = reg.instances.find((i) => i.id === String(id || ''));
    if (!entry || !fullBuild || entry.version === fullBuild) return;
    entry.version = String(fullBuild);
    entry.clientVersion = clientVersionFor(fullBuild);
    save();
    log.info(`Versión de la instancia "${entry.name}" actualizada a ${fullBuild} en el registro.`);
  } catch (e) { log.warn('No se pudo fijar la versión de la instancia:', e.message); }
}

/** Renombra una instancia (no toca carpetas ni puertos). */
function rename(id, name, { requestedBy = null } = {}) {
  const entry = find(id);
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) throw errors.badRequest('Nombre vacío.');
  entry.name = clean;
  save();
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'instances.rename', target: entry.id, details: clean, ip: '' });
  return list();
}

/**
 * Elimina una instancia adicional con su carpeta completa (binarios + mundo).
 * La instancia "principal" (la carpeta server/ original) nunca se borra aquí.
 * Si la instancia a borrar es la ACTIVA, el panel cambia SOLO a otra instancia
 * con servidor instalado antes de borrar (exige el servidor detenido).
 */
function remove(id, { requestedBy = null } = {}) {
  const reg = registry();
  const entry = find(id);
  if (entry.id === PRINCIPAL_ID) {
    throw errors.forbidden('La instancia Principal (la carpeta server/ original) no se puede eliminar.', {
      fix: 'Puedes eliminar cualquier otra instancia desde el Dashboard.',
    });
  }
  if (reg.instances.length <= 1) {
    throw errors.conflict('No puede quedarse el panel sin instancias.');
  }
  const st = bdsRunningStatus();
  if (!['stopped', 'crashed', 'crash_loop'].includes(st)) {
    throw errors.conflict('Hay un servidor en marcha; deténlo antes de eliminar instancias.');
  }
  const hasExe = (i) => fsx.fileExists(path.join(i.dir, process.platform === 'win32' ? 'bedrock_server.exe' : 'bedrock_server'));
  if (entry.id === reg.activeId) {
    // Activa: cambia a otra instancia instalada antes de borrar para que el
    // panel nunca quede apuntando a una carpeta eliminada.
    const others = reg.instances.filter((i) => i.id !== entry.id);
    const fallback = others.find(hasExe) || others[0];
    try {
      activate(fallback.id, { requestedBy });
    } catch (e) {
      throw errors.conflict(`No se pudo cambiar a otra instancia antes de eliminar "${entry.name}".`, {
        why: e.message,
        fix: 'Activa manualmente otra instancia desde el Dashboard y vuelve a intentarlo.',
      });
    }
  }
  try { fsx.removeTree(entry.dir); } catch (e) {
    throw errors.internal(`No se pudo eliminar la carpeta de la instancia: ${e.message}`);
  }
  reg.instances = reg.instances.filter((i) => i.id !== entry.id);
  save();
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'instances.delete', target: entry.id, ip: '' });
  log.info(`Instancia eliminada: ${entry.id}`);
  return list();
}

/**
 * Crea una instancia desde un ZIP OFICIAL YA DESCARGADO A MANO (sin Internet).
 * Valida que sea el paquete oficial (bedrock_server.exe + integridad CRC),
 * extrae completo en servers/<id>/, asigna puertos libres y lo registra.
 * La versión se toma del nombre de archivo (bedrock-server-1.21.62.01.zip);
 * si no se puede deducir, el banner de BDS la detectará al primer arranque.
 */
async function createFromZip({ name, zipPath, originalName = '', requestedBy = null } = {}) {
  const updates = require('./updates');
  if (updates.isBusy()) {
    throw errors.conflict('Ya hay una instalación en marcha. Espera a que termine.',
      { fix: 'El progreso se muestra en la sección Descargar servidor.' });
  }
  const reg = registry();
  const cleanName = String(name || '').trim().slice(0, 40);
  if (!cleanName) throw errors.badRequest('Ponle un nombre a la instancia (ej. "Servidor viejo").');
  const id = slugify(cleanName);
  if (reg.instances.some((i) => i.id === id)) {
    throw errors.conflict(`Ya existe una instancia llamada "${id}".`, { fix: 'Elige otro nombre.' });
  }
  const dir = path.join(DIRS.serversRoot, id);
  if (fsx.dirExists(dir)) {
    throw errors.conflict(`Ya existe la carpeta servers/${id}.`, { fix: 'Elige otro nombre para la instancia.' });
  }
  if (!zipPath || !fsx.fileExists(zipPath)) {
    throw errors.badRequest('No llegó el archivo del paquete (zip).', { fix: 'Vuelve a subirlo desde Descargar servidor → Subir zip manual.' });
  }
  const { diskFree } = require('./health');
  emit('precheck', 4, `Comprobaciones para la nueva instancia "${cleanName}"...`);
  const free = diskFree();
  if (free !== null && free < 1.5 * 1024 ** 3) {
    throw errors.conflict('Espacio insuficiente para crear otra instancia (se necesitan ~1.5 GB libres).');
  }

  emit('validate', 20, 'Validando el paquete subido (zip oficial: ejecutable + integridad CRC)...');
  const zip = require('../util/zip');
  const zipBuf = fsx.readFile(zipPath);
  updates.validateOfficialZip(zipBuf);

  // La versión se deduce del NOMBRE ORIGINAL del archivo subido
  // (bedrock-server-1.21.99.99.zip), no del temporal del servidor.
  const m = path.basename(String(originalName || '') || zipPath).match(/bedrock-server-([\d.]+)\.zip/i);
  const fullBuild = m ? m[1] : null;
  if (fullBuild) emit('validate', 40, `Paquete oficial reconocido: Bedrock ${fullBuild}.`);

  fsx.ensureDir(dir);
  try {
    emit('extract', 55, `Extrayendo el servidor en servers/${id}/...`);
    zip.extractZip(zipBuf, dir, {
      stripFirstSegment: false,
      onEntry: (nm, done, total) => {
        const pct = 55 + Math.floor(done / total * 35);
        if (done % 25 === 0) emit('extract', pct, `Instalando ${nm}`);
      },
    });
  } catch (e) {
    try { fsx.removeTree(dir); } catch { /* limpieza */ }
    emit('error', 100, `Fallo extrayendo el paquete: ${e.message}`);
    throw errors.internal('La creación de la instancia falló al extraer el paquete.', { why: e.message });
  }
  if (!fsx.fileExists(path.join(dir, 'bedrock_server.exe')) && !fsx.fileExists(path.join(dir, 'bedrock_server'))) {
    try { fsx.removeTree(dir); } catch { /* limpieza */ }
    throw errors.internal('Tras extraer no se encontró el ejecutable del servidor.', {
      fix: 'Verifica que el zip sea el oficial de minecraft.net e inténtalo de nuevo.',
    });
  }

  const ports = allocatePort();
  writePorts(dir, ports);
  const entry = {
    id,
    name: cleanName,
    dir,
    version: fullBuild,
    clientVersion: clientVersionFor(fullBuild),
    createdAt: new Date().toISOString(),
  };
  reg.instances.push(entry);
  save();

  // Si la instancia activa no tiene servidor instalado, esta nueva pasa a ser la activa
  const active = reg.instances.find((i) => i.id === reg.activeId);
  const activeInstalled = active && (fsx.fileExists(path.join(active.dir, 'bedrock_server.exe'))
    || fsx.fileExists(path.join(active.dir, 'bedrock_server')));
  if (!activeInstalled) {
    try { activate(id, { requestedBy }); } catch { /* se queda inactiva si algo falla */ }
  }

  emit('done', 100, `Instancia "${cleanName}" creada desde el zip subido${fullBuild ? ` (Bedrock ${fullBuild})` : ''} (puertos UDP ${ports.port}/${ports.portv6}).`);
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'instances.create-from-zip', target: id, details: fullBuild ? `versión ${fullBuild}` : 'versión por detectar', ip: '' });
  const { push } = require('./notifications');
  push({
    type: 'server', severity: 'ok', title: 'Nueva instancia desde zip manual',
    body: `"${cleanName}" instalada en servers/${id}/ · puertos UDP ${ports.port}/${ports.portv6}.${fullBuild ? ` Cliente necesario en los celulares: Minecraft ${clientVersionFor(fullBuild)}.` : ' La versión se detectará al iniciar el servidor por primera vez.'}`,
  });
  return list();
}

function emit(p, pct, message) {
  bus.emit(EVENTS.UPDATE_PROGRESS, { phase: p, pct, message });
}

module.exports = {
  list, create, createFromZip, activate, remove, rename, noteVersion, setVersion, clientVersionFor,
  find, registry,
  PRINCIPAL_ID,
};
