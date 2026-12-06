/**
 * versions.js — Catálogo de versiones oficiales de Bedrock Dedicated Server.
 * Lista las versiones disponibles consultando ESPEJOS VERIFICADOS del índice
 * público (repositorio EndstoneMC/bedrock-server-data en GitHub y su espejo
 * jsDelivr). La descarga SIEMPRE apunta a la URL oficial de minecraft.net que
 * publica ese índice y cada paquete se verifica con SHA-256 antes de instalar.
 * El último índice consultado queda en caché local para mostrar la lista
 * aunque el panel esté sin conexión (marca offline).
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const errors = require('../core/errors');

const UA = 'Mozilla/5.0 (MinecraftBedrockServerManagerPanel/2.0)';

/** Espejos verificados del índice de versiones (en orden de preferencia). */
const MIRRORS = [
  {
    name: 'GitHub (raw.githubusercontent.com)',
    index: 'https://raw.githubusercontent.com/EndstoneMC/bedrock-server-data/master/versions.json',
    metadata: (channel, version) =>
      `https://raw.githubusercontent.com/EndstoneMC/bedrock-server-data/master/${channel}/${version}/metadata.json`,
  },
  {
    name: 'jsDelivr CDN (espejo del mismo índice)',
    index: 'https://cdn.jsdelivr.net/gh/EndstoneMC/bedrock-server-data@master/versions.json',
    metadata: (channel, version) =>
      `https://cdn.jsdelivr.net/gh/EndstoneMC/bedrock-server-data@master/${channel}/${version}/metadata.json`,
  },
];

/** Dominio único del que se permite descargar el paquete binario. */
const OFFICIAL_HOSTS = ['www.minecraft.net', 'minecraft.net'];

const CACHE_FILE = path.join(DIRS.data, 'panel', 'bedrock-versions-cache.json');
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas
const VERSION_RE = /^\d+\.\d+\.\d+(?:-preview\.\d+)?$/;

/**
 * Versión de CLIENTE oficial que corresponde a una versión de servidor.
 * Regla de Bedrock: el cliente debe estar en la MISMA versión de juego que el
 * servidor. El paquete del servidor es el único "archivo oficial" de esa
 * equivalencia: bedrock-server-1.26.66.1.zip → cliente 1.26.66 (el sufijo
 * final es solo el número de build del servidor). Mojang no publica una tabla
 * aparte de compatibilidad cliente↔servidor para Bedrock.
 */
function clientVersionFor(version) {
  const v = String(version || '').trim();
  if (!v) return null;
  if (v.includes('-preview')) return v; // los previews se numeran igual en cliente
  const m = v.match(/^(\d+\.\d+\.\d+)/);
  return m ? m[1] : v;
}

/** Información de conexión para celulares derivada de la versión elegida. */
function clientInfo(version, channel = 'release') {
  const client = clientVersionFor(version);
  const isPreview = channel === 'preview' || String(version || '').includes('-preview');
  const numeric = client ? client.split('.').map((n) => parseInt(n, 10) || 0) : [];
  const old = numeric.length >= 2 && (numeric[0] < 1 || (numeric[0] === 1 && numeric[1] < 26));
  return {
    clientVersion: client,
    rule: isPreview
      ? 'Esta versión es Preview (beta): el celular necesita la app Minecraft Preview actualizada a la misma versión de juego (' + (client || '?') + ').'
      : 'El cliente del celular debe estar en la misma versión de juego que el servidor: Minecraft ' + (client || '?') + '.',
    howTo: isPreview
      ? 'Es una versión Preview (beta): los celulares solo pueden entrar con Minecraft Preview, que es para probar novedades. Para jugar en familia elige una versión estable.'
      : 'Android (Play Store) e iOS (App Store) instalan y actualizan la versión estable automáticamente; no se puede elegir una versión antigua en la tienda oficial.',
    warning: isPreview
      ? 'No mezcles clientes Preview con servidores estables: el protocolo no es compatible.'
      : old
        ? 'Las tiendas ya no ofrecen esta versión: solo podrán entrar equipos que aún la tengan instalada o celulares tan antiguos que no pueden actualizar. Para ellos, crea una instancia aparte con esta versión y otro puerto.'
        : null,
  };
}

function fetchJson(url, timeoutMs = 12000) {
  return fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** Ordena versiones Bedrock: '1.26.66' y '1.27.0-preview.20' (descendente). */
function versionKey(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-preview\.(\d+))?$/);
  if (!m) return null;
  return { a: +m[1], b: +m[2], c: +m[3], p: m[4] === undefined ? Infinity : +m[4] };
}

function sortVersions(list) {
  return list
    .map((v) => ({ v, k: versionKey(v) }))
    .filter((x) => x.k)
    .sort((x, y) =>
      y.k.a - x.k.a || y.k.b - x.k.b || y.k.c - x.k.c || y.k.p - x.k.p)
    .map((x) => x.v);
}

async function fetchIndexFromMirrors() {
  let lastErr = null;
  for (const mirror of MIRRORS) {
    try {
      const res = await fetchJson(mirror.index);
      if (!res.ok) { lastErr = new Error(`HTTP ${res.status} en ${mirror.name}`); continue; }
      const data = await res.json();
      if (!data || !Array.isArray(data.release && data.release.versions) || !Array.isArray(data.preview && data.preview.versions)) {
        lastErr = new Error(`Índice con formato inesperado en ${mirror.name}`);
        continue;
      }
      return { data, source: mirror.name };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Ningún espejo de versiones respondió.');
}

/**
 * Lista de versiones disponibles (estable y preview).
 * Usa caché local con TTL; `refresh=1` fuerza reconsulta a los espejos.
 */
async function listVersions({ refresh = false } = {}) {
  const cache = fsx.readJson(CACHE_FILE, null);
  const cacheFresh = cache && (Date.now() - new Date(cache.checkedAt).getTime() < CACHE_TTL_MS);
  if (!refresh && cacheFresh) {
    return { ...cache, cached: true, offline: false };
  }
  try {
    const { data, source } = await fetchIndexFromMirrors();
    const result = {
      checkedAt: new Date().toISOString(),
      source,
      release: sortVersions(data.release.versions || []),
      preview: sortVersions(data.preview.versions || []),
      latestRelease: data.release.latest || null,
      latestPreview: data.preview.latest || null,
      cached: false,
      offline: false,
    };
    try {
      fsx.ensureDir(path.dirname(CACHE_FILE));
      fsx.writeJsonAtomic(CACHE_FILE, result);
    } catch { /* caché no crítica */ }
    return result;
  } catch (e) {
    if (cache) {
      return { ...cache, cached: true, offline: true, offlineReason: e.message };
    }
    throw errors.badRequest('No se pudo obtener el índice de versiones.', {
      why: `El panel necesita Internet para consultar los espejos verificados (${e.message}).`,
      fix: 'Conéctate a Internet y reintenta, o descarga un zip oficial a mano y usa "Usar zip ya descargado" en Configuración.',
    });
  }
}

/** sha256 de un archivo (stream, sin cargar en memoria). */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Detalle de una versión concreta: URL oficial, SHA-256 y tamaño real
 * (verificado con HEAD contra minecraft.net).
 */
async function getVersionDetail({ version, channel = 'release' }) {
  const v = String(version || '').trim();
  if (!VERSION_RE.test(v)) throw errors.badRequest('Número de versión inválido.', { fix: 'Usa el selector: por ejemplo 1.26.66 o 1.27.0-preview.20.' });
  const ch = channel === 'preview' ? 'preview' : 'release';
  if (!versionKey(v)) throw errors.badRequest('Número de versión inválido.');
  if (ch === 'preview' && !v.includes('-preview')) {
    throw errors.badRequest('Esa versión es del canal estable; cambia a la pestaña Estable o elige una versión preview.');
  }
  if (ch === 'release' && v.includes('-preview')) {
    throw errors.badRequest('Esa versión es preview; cambia a la pestaña Preview.');
  }

  // 1) Metadatos (URL oficial + hash) desde los espejos verificados
  let meta = null;
  let source = null;
  let mirrorError = null;
  for (const mirror of MIRRORS) {
    try {
      const res = await fetchJson(mirror.metadata(ch, v));
      if (!res.ok) { mirrorError = mirrorError || `HTTP ${res.status}`; continue; }
      const data = await res.json();
      const url = data && data.binary && data.binary.windows && data.binary.windows.url;
      const sha256 = data && data.binary && data.binary.windows && data.binary.windows.sha256;
      if (!url) { mirrorError = mirrorError || 'metadata sin URL'; continue; }
      meta = { url, sha256: sha256 || null };
      source = mirror.name;
      break;
    } catch (e) { mirrorError = mirrorError || e.message; }
  }

  // 2) Fallback honesto: si el índice no tiene esta versión, no adivinamos URLs
  if (!meta) {
    return {
      version: v,
      channel: ch,
      available: false,
      reason: 'Esta versión no tiene metadatos en el índice de espejos verificados.',
      fix: 'Elige otra versión, o descarga el zip oficial a mano y súbelo en Configuración → Actualizaciones.',
      mirrorError: String(mirrorError || ''),
    };
  }

  // 3) Seguridad: la URL de descarga debe ser del CDN oficial de Mojang
  let host = '';
  try { host = new URL(meta.url).host; } catch { host = ''; }
  if (!OFFICIAL_HOSTS.includes(host)) {
    return {
      version: v, channel: ch, available: false,
      reason: 'La URL publicada por el índice no pertenece al CDN oficial de minecraft.net; por seguridad no se descargará.',
      fix: 'Descarga el zip oficial a mano y súbelo en Configuración → Actualizaciones.',
    };
  }

  // 4) Verificación real de disponibilidad y tamaño (HEAD)
  let sizeBytes = null;
  let available = false;
  try {
    const head = await fetch(meta.url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    available = head.ok;
    if (head.ok) {
      const len = parseInt(head.headers.get('content-length') || '0', 10);
      sizeBytes = len > 0 ? len : null;
    }
  } catch (e) {
    available = false;
    return {
      version: v, channel: ch, url: meta.url, sha256: meta.sha256, source,
      available: false, sizeBytes: null,
      reason: `No se pudo verificar la descarga oficial (${e.message}).`,
      fix: 'Comprueba tu conexión a Internet y reintenta.',
    };
  }

  const fullBuild = (meta.url.match(/bedrock-server-([\d.]+)\.zip/) || [])[1] || v;
  return {
    version: v,
    channel: ch,
    fullBuild,
    clientVersion: clientVersionFor(fullBuild),
    clientInfo: clientInfo(fullBuild, ch),
    url: meta.url,
    sha256: meta.sha256,
    sizeBytes,
    available,
    reason: available ? null : `El servidor oficial respondió que el paquete no está disponible (HTTP).`,
    fix: available ? null : 'Elige otra versión o usa el zip manual.',
    source,
  };
}

module.exports = { listVersions, getVersionDetail, sha256File, sortVersions, MIRRORS, clientVersionFor, clientInfo };
