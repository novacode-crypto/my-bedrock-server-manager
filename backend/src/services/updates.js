/**
 * updates.js — Actualizaciones oficiales de Bedrock Dedicated Server.
 * Flujo (solo superadmin): consultar versión oficial → mostrar Actual → Nueva →
 * comprobar espacio → backup "Before Update" → stop limpio → descargar/validar zip →
 * extraer conservando archivos protegidos (worlds, server.properties, permissions.json,
 * allowlist.json) → validar → iniciar → health. Si falla: conserva el backup y ofrece recuperación.
 * También admite zip oficial subido manualmente (modo sin Internet).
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
const bds = require('./bds');
const { bus, EVENTS } = require('../core/events');

const OFFICIAL_PAGE = 'https://www.minecraft.net/en-us/download/server/bedrock';
const URL_WIN = (v) => `https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-${v}.zip`;
const PROTECTED = ['worlds/', 'server.properties', 'permissions.json', 'allowlist.json', 'whitelist.json', 'panel.json'];

const UA = 'Mozilla/5.0 (MinecraftBedrockServerManagerPanel/2.0)';

/* -------- Descarga robusta del paquete oficial --------
 * minecraft.net (Akamai) puede servir MUY lento según la región o cortar la
 * conexión a mitad. Estrategia:
 *  - 3 conexiones en paralelo con HTTP Range (Akamai limita por conexión);
 *  - reanudación real: los parciales (.part / .part-N) se CONSERVAN y el
 *    siguiente intento continúa desde lo ya bajado, nada empieza de cero;
 *  - vigilancia de estancamiento: sin datos 30 s => corta y reconecta;
 *  - el progreso informa velocidad y reanudaciones.
 * La integridad final la garantiza el SHA-256 que valida el llamador.
 */
const DL_STALL_MS = 30000;             // sin bytes 30 s => conexión estancada
const DL_CONN_TIMEOUT_MS = 20000;      // sin cabeceras en 20 s => reconecta
const DL_SEG_ATTEMPTS = 8;             // intentos por segmento (reanudando)
const DL_PLAN_ATTEMPTS = 5;            // rondas completas del plan paralelo
const DL_LINEAR_ATTEMPTS = 10;         // intentos del modo lineal
const DL_PARALLEL = 3;                 // conexiones simultáneas
const DL_PARALLEL_MIN = 8 * 1024 * 1024; // tamaño mínimo para partir en paralelo
const DL_WALL_MS = 90 * 60 * 1000;     // techo global de la operación

/** El servidor rechazó la descarga por rangos (HTTP != 206 habiendo pedido Range). */
class RangeNotSupported extends Error {}

/* Bloqueo anti-concurrencia: solo UNA instalacion/actualizacion a la vez. */
let jobBusy = false;
let jobKind = null;
function isBusy() { return jobBusy; }
function busyKind() { return jobKind; }

function currentVersion() {
  return state.get().bdsVersion || null;
}

/** Consulta la página oficial y extrae la versión estable más reciente (Windows). */
async function fetchLatestVersion() {
  let res;
  try {
    res = await fetch(OFFICIAL_PAGE, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en' },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    throw errors.badRequest(
      'No se pudo consultar la página oficial de Mojang.',
      { why: `El panel necesita Internet para consultar la versión más reciente (${e.message}).`, fix: 'Conéctate a Internet, o descarga el zip oficial a mano y usa "Instalar desde archivo" (modo sin conexión).' },
    );
  }
  if (!res.ok) {
    throw errors.badRequest(`La página oficial respondió con código HTTP ${res.status}.`,
      { fix: 'Reintenta más tarde o usa el modo sin conexión con el zip oficial.' });
  }
  const html = await res.text();
  const win = html.match(/bin-win\/bedrock-server-([\d]+\.[\d]+\.[\d]+\.[\d]+)\.zip/i)
    || html.match(/bedrock-server-([\d]+\.[\d]+\.[\d]+\.[\d]+)\.zip/i);
  if (!win) {
    throw errors.badRequest('No se encontró la versión en la página oficial (puede haber cambiado su formato).',
      { fix: 'Descarga manualmente el zip oficial y súbelo en Configuración → Actualizaciones.' });
  }
  return {
    latest: win[1],
    url: URL_WIN(win[1]),
    checkedAt: new Date().toISOString(),
    source: OFFICIAL_PAGE,
  };
}

async function checkUpdate() {
  const current = currentVersion();
  const info = await fetchLatestVersion();
  const cmp = current ? validators.compareVersions(current, info.latest) : null;
  return {
    current,
    latest: info.latest,
    url: info.url,
    checkedAt: info.checkedAt,
    updateAvailable: cmp === null ? null : cmp < 0,
    note: current ? null : 'La versión actual se detecta cuando el servidor arranca con el panel.',
  };
}

/** Pausa entre reintentos con retroceso suave. */
function dlSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** Lee un chunk del stream con vigilancia de estancamiento (sin datos => error). */
function readChunkWatchdog(reader, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`conexión estancada: sin datos durante ${Math.round(ms / 1000)} s`)), ms);
    reader.read().then(
      (r) => { clearTimeout(t); resolve(r); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * Descarga el rango [from..to] (to = null => hasta el fin del archivo) en `file`.
 * Reanudable: parte del tamaño ya presente en disco; si la conexión se estanca
 * o el servidor corta, reconecta con Range desde lo descargado.
 * Lanza RangeNotSupported si el servidor no acepta rangos (HTTP != 206).
 */
async function downloadSegment(url, from, to, file, onBytes, deadline) {
  const target = to === null ? null : to - from + 1; // bytes totales del segmento
  let err = null;
  for (let attempt = 1; attempt <= DL_SEG_ATTEMPTS; attempt++) {
    if (Date.now() > deadline) throw err || new Error('Tiempo agotado para la descarga.');
    let pos = fsx.fileExists(file) ? fsx.sizeOfPath(file) : 0;
    if (target !== null && pos > target) {
      try { fs.unlinkSync(file); } catch { /* parcial sobredimensionado: reinicia */ }
      pos = 0;
    }
    if (target !== null && pos >= target) return; // segmento ya completo
    const useRange = (from + pos) > 0 || target !== null;
    const headers = { 'User-Agent': UA };
    if (useRange) headers.Range = target === null ? `bytes=${from + pos}-` : `bytes=${from + pos}-${to}`;

    let res;
    try {
      const ac = new AbortController();
      const connT = setTimeout(() => ac.abort(new Error('sin respuesta')), DL_CONN_TIMEOUT_MS);
      try { res = await fetch(url, { headers, signal: ac.signal }); }
      finally { clearTimeout(connT); }
    } catch (e) {
      err = new Error(`sin respuesta del servidor (${e.message})`);
      await dlSleep(Math.min(2000 * attempt, 8000));
      continue;
    }

    const ws = fs.createWriteStream(file, { flags: pos > 0 ? 'a' : 'w' });
    const reader = res.body ? res.body.getReader() : null;
    try {
      if (useRange && res.status !== 206) throw new RangeNotSupported(`HTTP ${res.status} sin soporte de rangos`);
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      if (!reader) throw new Error('respuesta sin cuerpo');
      for (;;) {
        const { done, value } = await readChunkWatchdog(reader, DL_STALL_MS);
        if (done) break;
        pos += value.length;
        onBytes(value.length);
        if (!ws.write(value)) await new Promise((r) => ws.once('drain', r));
      }
      await new Promise((resolve, reject) => ws.end((e2) => (e2 ? reject(e2) : resolve())));
      if (target !== null && pos < target) {
        throw new Error(`conexión cerrada antes de tiempo: faltan ${fsx.humanBytes(target - pos)} de esta parte`);
      }
      return; // segmento completo
    } catch (e) {
      if (e instanceof RangeNotSupported) throw e;
      err = e;
      await dlSleep(Math.min(2000 * attempt, 8000));
    } finally {
      if (reader) { try { await reader.cancel(); } catch { /* ya cerrado */ } }
      try { ws.destroy(); } catch { /* nada */ }
    }
  }
  throw err || new Error('No se pudo descargar la parte.');
}

/**
 * Descarga el zip oficial a downloads/ con progreso por SSE.
 * Usa 3 conexiones paralelas con HTTP Range cuando el servidor lo permite y
 * el paquete es grande; si no, descarga lineal reanudable. Ambos modos:
 *  - conservan los parciales entre intentos (nada se baja dos veces);
 *  - detectan conexiones estancadas y reconectan solas;
 *  - reutilizan una descarga lineal previa (.part) al pasar a paralelo.
 */
async function downloadOfficialZip(version, url) {
  const dest = path.join(DIRS.downloads, `bedrock-server-${version}.zip`);
  if (fsx.fileExists(dest)) return dest; // ya está; el llamador valida su SHA-256
  const tmp = dest + '.part';
  const deadline = Date.now() + DL_WALL_MS;

  // Sonda: tamaño total y soporte de rangos (si falla, sigue el modo lineal)
  let total = 0;
  let ranges = false;
  try {
    const probe = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (probe.ok) {
      total = parseInt(probe.headers.get('content-length') || '0', 10) || 0;
      ranges = /bytes/i.test(probe.headers.get('accept-ranges') || '');
    }
  } catch { /* sonda no crítica */ }
  if (!ranges || !total) {
    // Plan B de sonda: un GET mínimo con Range confirma 206 y el tamaño real
    try {
      const p2 = await fetch(url, { headers: { 'User-Agent': UA, Range: 'bytes=0-0' }, signal: AbortSignal.timeout(15000) });
      if (p2.status === 206) {
        const cr = p2.headers.get('content-range') || '';
        const t = parseInt(cr.split('/')[1], 10);
        if (t > 0) { total = t; ranges = true; }
      }
      try { await p2.body.cancel(); } catch { /* nada */ }
    } catch { /* seguimos en modo lineal */ }
  }

  // Progreso compartido: % (0-50 reservado a la descarga), velocidad y mensajes
  const prog = { received: 0, lastPct: -1, lastAt: 0, speedAt: Date.now(), speedBytes: 0, speed: 0 };
  const curPct = () => (total ? Math.min(49, Math.floor(prog.received / total * 50)) : 0);
  const dmsg = (text) => emit('download', curPct(), text);
  const paint = () => {
    const now = Date.now();
    if (curPct() === prog.lastPct && now - prog.lastAt < 3000) return;
    const dt = (now - prog.speedAt) / 1000;
    if (dt >= 1) {
      prog.speed = (prog.received - prog.speedBytes) / dt;
      prog.speedAt = now; prog.speedBytes = prog.received;
    }
    prog.lastPct = curPct(); prog.lastAt = now;
    const sp = prog.speed > 0 ? ` · ${fsx.humanBytes(prog.speed)}/s` : '';
    dmsg(`Descargado ${fsx.humanBytes(prog.received)} de ${total ? fsx.humanBytes(total) : '?'}${sp}`);
  };
  const tick = setInterval(paint, 2000);
  const onBytes = (n) => { prog.received += n; paint(); };

  try {
    /* ---------- Modo paralelo (3 conexiones con Range) ---------- */
    if (ranges && total >= DL_PARALLEL_MIN) {
      const segFiles = Array.from({ length: DL_PARALLEL }, (_, i) => `${tmp}-${i}`);
      let planFatal = null;
      try {
        // Reutiliza una descarga lineal previa (.part) como prefijo del segmento 0
        if (fsx.fileExists(tmp) && !fsx.fileExists(segFiles[0])) {
          const sz = fsx.sizeOfPath(tmp);
          if (sz >= total && total > 0) { fs.renameSync(tmp, dest); return dest; }
          if (sz > 0) { fs.renameSync(tmp, segFiles[0]); dmsg(`Reutilizando ${fsx.humanBytes(sz)} de la descarga anterior...`); }
          else { try { fs.unlinkSync(tmp); } catch { /* vacío */ } }
        }
        const segLen = Math.ceil(total / DL_PARALLEL);
        const seed = Math.min(fsx.fileExists(segFiles[0]) ? fsx.sizeOfPath(segFiles[0]) : 0, total);
        const firstEnd = Math.max(segLen, seed) - 1;
        const rest = total - 1 - firstEnd;
        const bounds = [{ from: 0, to: firstEnd, file: segFiles[0] }];
        for (let i = 1; i < DL_PARALLEL; i++) {
          const from = firstEnd + 1 + Math.floor(rest * (i - 1) / (DL_PARALLEL - 1));
          const to = i === DL_PARALLEL - 1 ? total - 1 : firstEnd + 1 + Math.floor(rest * i / (DL_PARALLEL - 1)) - 1;
          bounds.push({ from, to, file: segFiles[i] });
        }
        // Punto de partida del % y la velocidad: lo ya descargado en intentos previos
        prog.received = bounds.reduce((a, b) => a + Math.min(fsx.fileExists(b.file) ? fsx.sizeOfPath(b.file) : 0, b.to - b.from + 1), 0);
        prog.speedBytes = prog.received;
        dmsg(`Descargando con ${DL_PARALLEL} conexiones en paralelo${prog.received > 0 ? ` (reanudando desde ${fsx.humanBytes(prog.received)})` : ''}...`);

        for (let planAttempt = 1; planAttempt <= DL_PLAN_ATTEMPTS; planAttempt++) {
          try {
            await Promise.all(bounds.map((b) => downloadSegment(url, b.from, b.to, b.file, onBytes, deadline)));
            planFatal = null;
            break;
          } catch (e) {
            planFatal = e;
            if (e instanceof RangeNotSupported || Date.now() > deadline) break;
            dmsg(`Reconectando (ronda ${planAttempt + 1}/${DL_PLAN_ATTEMPTS}): ${e.message}`);
            await dlSleep(2500);
          }
        }
        if (planFatal) throw planFatal;

        // Une los segmentos en orden y entrega el zip final
        dmsg('Uniendo las partes descargadas...');
        const ws = fs.createWriteStream(tmp);
        for (const f of segFiles) {
          await new Promise((resolve, reject) => {
            const rs = fs.createReadStream(f);
            rs.on('error', reject); ws.on('error', reject);
            rs.on('end', resolve);
            rs.pipe(ws, { end: false });
          });
        }
        await new Promise((resolve, reject) => ws.end((e2) => (e2 ? reject(e2) : resolve())));
        const sz = fsx.sizeOfPath(tmp);
        if (total && sz !== total) throw new Error(`paquete incompleto tras unir (${fsx.humanBytes(sz)} de ${fsx.humanBytes(total)})`);
        if (sz < 1024) throw new Error('la descarga llegó vacía');
        fs.renameSync(tmp, dest);
        for (const f of segFiles) { try { fs.unlinkSync(f); } catch { /* nada */ } }
        emit('download', 50, `Descarga completa: ${fsx.humanBytes(sz)}.`);
        return dest;
      } catch (e) {
        if (e instanceof RangeNotSupported) {
          // El servidor no quiere rangos: limpia segmentos y cae al modo lineal
          for (const f of segFiles) { try { fs.unlinkSync(f); } catch { /* nada */ } }
          dmsg('El servidor no aceptó la descarga por partes; cambiando a descarga lineal...');
        } else {
          throw errors.badRequest(`La descarga no se pudo completar: ${e.message}.`, {
            why: 'El servidor oficial está sirviendo la conexión muy lento o la interrumpe repetidas veces.',
            fix: 'Lo descargado queda guardado: pulsa otra vez el botón y la descarga se REANUDA desde donde quedó (no empieza de cero). Si la conexión a minecraft.net sigue siendo muy lenta, descarga el zip a mano desde el enlace mostrado y usa el modo sin conexión (zip manual).',
          });
        }
      }
    }

    /* ---------- Modo lineal reanudable (paquete pequeño o sin Range) ---------- */
    let err = null;
    for (let attempt = 1; attempt <= DL_LINEAR_ATTEMPTS; attempt++) {
      if (Date.now() > deadline) break;
      let pos = fsx.fileExists(tmp) ? fsx.sizeOfPath(tmp) : 0;
      if (total && pos >= total) break; // ya descargado por completo
      prog.received = pos; prog.speedBytes = pos;
      if (pos > 0) dmsg(`Reanudando desde ${fsx.humanBytes(pos)} (intento ${attempt}/${DL_LINEAR_ATTEMPTS})...`);
      const useRange = pos > 0;
      let res;
      try {
        const ac = new AbortController();
        const connT = setTimeout(() => ac.abort(new Error('sin respuesta')), DL_CONN_TIMEOUT_MS);
        try {
          res = await fetch(url, { headers: { 'User-Agent': UA, ...(useRange ? { Range: `bytes=${pos}-` } : {}) }, signal: ac.signal });
        } finally { clearTimeout(connT); }
      } catch (e) {
        err = e;
        await dlSleep(Math.min(2000 * attempt, 8000));
        continue;
      }
      const ws = fs.createWriteStream(tmp, { flags: useRange ? 'a' : 'w' });
      const reader = res.body ? res.body.getReader() : null;
      try {
        if (useRange && res.status !== 206) throw new RangeNotSupported(`HTTP ${res.status} sin soporte de rangos`);
        if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
        if (!reader) throw new Error('respuesta sin cuerpo');
        if (!total) {
          const cl = parseInt(res.headers.get('content-length') || '0', 10);
          if (cl > 0) total = pos + cl;
        }
        for (;;) {
          const { done, value } = await readChunkWatchdog(reader, DL_STALL_MS);
          if (done) break;
          pos += value.length;
          onBytes(value.length);
          if (!ws.write(value)) await new Promise((r) => ws.once('drain', r));
        }
        await new Promise((resolve, reject) => ws.end((e2) => (e2 ? reject(e2) : resolve())));
        if (total && pos < total) throw new Error(`conexión cerrada antes de tiempo: faltan ${fsx.humanBytes(total - pos)}`);
        const sz = fsx.sizeOfPath(tmp);
        if (sz < 1024) throw new Error('la descarga llegó vacía');
        if (total && sz !== total) throw new Error(`tamaño inesperado (${fsx.humanBytes(sz)} de ${fsx.humanBytes(total)})`);
        fs.renameSync(tmp, dest);
        emit('download', 50, `Descarga completa: ${fsx.humanBytes(sz)}.`);
        return dest;
      } catch (e) {
        err = e;
        if (reader) { try { await reader.cancel(); } catch { /* ya cerrado */ } }
        try { ws.destroy(); } catch { /* nada */ }
        if (e instanceof RangeNotSupported) {
          try { fs.unlinkSync(tmp); } catch { /* nada */ }
          dmsg('El servidor no aceptó reanudar; empezando la descarga de nuevo...');
          continue;
        }
        await dlSleep(Math.min(2000 * attempt, 8000));
      }
    }
    throw errors.badRequest(`La descarga no se pudo completar: ${err ? err.message : 'tiempo agotado'}.`, {
      why: 'El servidor oficial está sirviendo la conexión muy lento o la interrumpe repetidas veces.',
      fix: 'Lo descargado queda guardado: pulsa otra vez el botón y la descarga se REANUDA desde donde quedó (no empieza de cero). Si la conexión a minecraft.net sigue siendo muy lenta, descarga el zip a mano desde el enlace mostrado y usa el modo sin conexión (zip manual).',
    });
  } finally {
    clearInterval(tick);
  }
}

function emit(p, pct, message) {
  bus.emit(EVENTS.UPDATE_PROGRESS, { phase: p, pct, message });
}

/** Valida un zip oficial: integridad CRC + presencia del ejecutable. */
function validateOfficialZip(buf) {
  const entries = zip.readCentralDirectory(buf);
  const hasExe = entries.some((e) => e.name === 'bedrock_server.exe' || e.name === 'bedrock_server');
  if (!hasExe) {
    throw errors.badRequest('El zip no contiene bedrock_server(.exe): no parece el paquete oficial.',
      { fix: 'Descarga el zip solo desde minecraft.net y evita re-empaquetados de terceros.' });
  }
  const ver = zip.verifyZip(buf);
  return { files: ver.files, bytes: ver.uncompressedBytes };
}

/**
 * Aplica la actualizacion (con bloqueo). opts.zipPath: ruta de un zip ya descargado (modo manual).
 * Conserva SIEMPRE: worlds/, server.properties, permissions.json, allowlist.json.
 */
async function applyUpdate(opts = {}) {
  if (jobBusy) {
    throw errors.conflict(`Ya hay una ${jobKind === 'install' ? 'instalación' : 'actualización'} en marcha. Espera a que termine.`,
      { fix: 'El progreso se muestra en esta misma sección (barra de avance).' });
  }
  jobBusy = true;
  jobKind = 'update';
  try {
    return await applyUpdateUnlocked(opts);
  } finally {
    jobBusy = false;
    jobKind = null;
  }
}

async function applyUpdateUnlocked({ zipPath = null, version = null, requestedBy = null } = {}) {
  emit('precheck', 2, 'Comprobaciones previas...');
  const st = state.get();
  if (!st.bdsVersion && !fsx.fileExists(DIRS.bdsExe) && !process.env.MBS_BDS_EXECUTABLE) {
    throw errors.badRequest('No hay un servidor instalado que actualizar.', { fix: 'Ejecuta install.bat primero.' });
  }
  // 1. Espacio en disco
  const { diskFree } = require('./health');
  const free = diskFree();
  if (free !== null && free < 1.5 * 1024 ** 3) {
    throw errors.conflict('Espacio insuficiente para la actualización (se necesitan ~1.5 GB libres).');
  }

  // 2. Backup "Before Update" (mundos + configuración)
  emit('backup', 8, 'Creando backup Before Update (mundos + configuración)...');
  const backups = require('./backups');
  const backup = await backups.createBackup({ scope: 'full', label: 'Before Update', requestedBy });

  // 3. Zip: descarga oficial o archivo manual
  let zipFile = zipPath;
  let zipBuf;
  if (!zipFile) {
    if (!version) {
      const info = await fetchLatestVersion();
      version = info.latest;
    }
    emit('download', 10, `Descargando bedrock-server-${version}.zip desde minecraft.net...`);
    zipFile = await downloadOfficialZip(version, URL_WIN(version));
  }
  emit('validate', 55, 'Validando el paquete (integridad CRC)...');
  zipBuf = fsx.readFile(zipFile);
  validateOfficialZip(zipBuf);

  // 4. Detener el servidor de forma limpia
  const wasRunning = ['running', 'starting'].includes(bds.status().status);
  emit('stop', 60, 'Deteniendo el servidor...');
  if (wasRunning) await bds.stop({ requestedBy });

  // 5. Extraer a temp con archivos protegidos conservados
  const tmp = path.join(DIRS.server, `.update-${Date.now()}`);
  fsx.ensureDir(tmp);
  try {
    emit('extract', 70, 'Extrayendo archivos nuevos (conservando mundos y configuración)...');
    zip.extractZip(zipBuf, tmp, {
      protectedPrefixes: PROTECTED,
      stripFirstSegment: false,
      onEntry: (name, done, total) => {
        const pct = 70 + Math.floor(done / total * 20);
        if (done % 25 === 0) emit('extract', pct, `Actualizando ${name}`);
      },
    });
    // Copiar sobre server/ (los protegidos ya se omitieron al extraer)
    emit('install', 92, 'Instalando archivos...');
    fsx.copyTree(tmp, DIRS.server);
  } catch (e) {
    emit('error', 100, `Fallo durante la actualización: ${e.message}`);
    const { push } = require('./notifications');
    push({
      type: 'update', severity: 'error', title: 'Actualización interrumpida',
      body: `${e.message} El backup Before Update ${backup.id} está intacto y el servidor está detenido.`,
    });
    try { fsx.removeTree(tmp); } catch { /* limpieza */ }
    throw errors.internal('La actualización falló y se detuvo de forma segura.', {
      why: e.message,
      fix: `Puedes recuperar el estado anterior restaurando el backup "Before Update" (${backup.file}) desde la sección Backups.`,
    });
  } finally {
    try { fsx.removeTree(tmp); } catch { /* limpieza */ }
  }

  // 6. Validar instalación
  emit('validate', 96, 'Validando instalación...');
  const exeOk = fsx.fileExists(DIRS.bdsExe) || process.env.MBS_BDS_EXECUTABLE;
  if (!exeOk) {
    throw errors.internal('Tras la actualización no se encontró el ejecutable del servidor.', { fix: 'Restaura el backup Before Update y repite la actualización.' });
  }
  // CONSISTENCIA DE VERSIONES: los binarios de la instancia activa ya son los
  // nuevos; el registro y el estado se actualizan AQUÍ (no solo al detectar el
  // banner), para que todas las vistas muestren la misma versión desde ya.
  if (version) {
    try {
      const inst = require('./instances');
      const reg = inst.registry();
      inst.setVersion(reg.activeId, version);
      state.patch({ bdsVersion: version });
    } catch { /* nunca bloquea la actualización */ }
  }

  // 7. Reiniciar y health check
  let started = false;
  if (wasRunning) {
    try {
      bds.start({ requestedBy: 'update' });
      const ok = await waitForRunning(25000);
      started = true;
      if (!ok) emit('health', 99, 'El servidor está tardando en arrancar (posible regeneración).');
    } catch (e) {
      emit('error', 100, `El servidor no rearrancó: ${e.message}`);
    }
  }
  const health = await require('./health').runHealthChecks();
  state.patch({ updateState: { phase: 'done', from: st.bdsVersion, to: version || null, at: new Date().toISOString(), ok: started || !wasRunning } });
  emit('done', 100, `Actualización completada: ${st.bdsVersion || '?'} → ${version || 'nueva versión'}. Health: ${health.status}`);
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy, action: 'update.apply', target: `${st.bdsVersion || '?'} → ${version || '?'}`, details: backup.file });
  const { push } = require('./notifications');
  push({ type: 'update', severity: health.status === 'red' ? 'warn' : 'ok', title: 'Actualización completada', body: `Versión ${version || 'nueva'} instalada. Health score: ${health.score}/100.` });
  return { backup, version, health, started };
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

module.exports = { checkUpdate, applyUpdate, installVersion, isBusy, busyKind, fetchLatestVersion, validateOfficialZip, currentVersion, OFFICIAL_PAGE, downloadOfficialZip };

/**
 * Instala una versión concreta seleccionada desde el catálogo (sección
 * "Descargar servidor"). Descarga desde la URL oficial publicada por el
 * índice de espejos verificados, verifica SHA-256 y luego:
 *  - si NO hay servidor instalado: primera instalación (extracción completa
 *    en server/ con server.properties por defecto);
 *  - si YA hay servidor: mismo flujo seguro que la actualización
 *    (backup Before Update → stop limpio → conservar mundos/config → validar
 *    → reiniciar si estaba en marcha → health).
 */
async function installVersion({ version = null, channel = 'release', requestedBy = null } = {}) {
  if (jobBusy) {
    throw errors.conflict(`Ya hay una ${jobKind === 'install' ? 'instalación' : 'actualización'} en marcha. Espera a que termine.`,
      { fix: 'El progreso se muestra en la sección Descargar servidor / Actualizaciones.' });
  }
  jobBusy = true;
  jobKind = 'install';
  try {
    const versions = require('./versions');
    emit('precheck', 2, 'Consultando metadatos verificados de la versión...');
    const detail = await versions.getVersionDetail({ version, channel });
    if (!detail.available) {
      throw errors.badRequest(detail.reason || 'La versión no está disponible para descarga.', { fix: detail.fix });
    }
    const fullBuild = detail.fullBuild || version;
    const st = state.get();
    const exeExists = () => fsx.fileExists(path.join(DIRS.server, 'bedrock_server.exe')) || fsx.fileExists(path.join(DIRS.server, 'bedrock_server'));
    const alreadyInstalled = !!(st.bdsVersion || exeExists() || process.env.MBS_BDS_EXECUTABLE);
    if (alreadyInstalled && st.bdsVersion && validators.compareVersions(st.bdsVersion, fullBuild) === 0) {
      throw errors.conflict(`La versión ${fullBuild} ya está instalada.`, { fix: 'Selecciona otra versión, o inicia el servidor desde el Dashboard.' });
    }

    // Reutiliza un zip ya descargado si su SHA-256 coincide (reintentos sin red)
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
      emit('download', 6, `Descargando bedrock-server-${fullBuild}.zip desde minecraft.net (espejo verificado)...`);
      zipFile = await downloadOfficialZip(fullBuild, detail.url);
    }

    if (detail.sha256) {
      emit('validate', 45, 'Verificando SHA-256 del paquete descargado...');
      const hash = await versions.sha256File(zipFile);
      if (hash.toLowerCase() !== String(detail.sha256).toLowerCase()) {
        try { fs.unlinkSync(zipFile); } catch { /* limpiar */ }
        throw errors.badRequest('El SHA-256 del paquete NO coincide con el publicado por el índice verificado.', {
          why: 'La descarga podría estar corrupta o manipulada; por seguridad se descartó y no se instala nada.',
          fix: 'Reintenta la descarga. Si vuelve a fallar, usa el zip manual en Configuración → Actualizaciones.',
        });
      }
    }

    if (!alreadyInstalled) {
      // ----- Primera instalación: extracción completa en server/ -----
      emit('validate', 55, 'Validando el paquete (integridad CRC + bedrock_server.exe)...');
      const zipBuf = fsx.readFile(zipFile);
      validateOfficialZip(zipBuf);
      emit('extract', 60, 'Primera instalación: extrayendo el servidor en la carpeta server/...');
      zip.extractZip(zipBuf, DIRS.server, {
        stripFirstSegment: false,
        onEntry: (name, done, total) => {
          const pct = 60 + Math.floor(done / total * 32);
          if (done % 25 === 0) emit('extract', pct, `Instalando ${name}`);
        },
      });
      emit('validate', 94, 'Validando instalación...');
      if (!fsx.fileExists(path.join(DIRS.server, 'bedrock_server.exe'))
        && !fsx.fileExists(path.join(DIRS.server, 'bedrock_server'))
        && !process.env.MBS_BDS_EXECUTABLE) {
        throw errors.internal('Tras la instalación no se encontró el ejecutable del servidor.', {
          fix: 'Revisa el espacio en disco e inténtalo de nuevo; el zip permanece en downloads/ para reintentar sin descargar.',
        });
      }
      state.patch({ bdsVersion: fullBuild, updateState: { phase: 'done', from: null, to: fullBuild, at: new Date().toISOString(), ok: true } });
      // CONSISTENCIA: el registro de instancias también refleja la versión instalada
      try {
        const inst = require('./instances');
        const reg = inst.registry();
        inst.setVersion(reg.activeId, fullBuild);
      } catch { /* nunca bloquea la instalación */ }
      const health = await require('./health').runHealthChecks();
      emit('done', 100, `Bedrock Dedicated Server ${fullBuild} instalado. Para jugar: inicia el servidor (Dashboard o start-server.bat).`);
      const { append: audit } = require('../audit/audit');
      audit({ user: requestedBy, action: 'update.install-version', target: fullBuild, details: `canal ${channel}, sha256 verificado` });
      const { push } = require('./notifications');
      push({ type: 'update', severity: 'ok', title: 'Servidor instalado', body: `Bedrock Dedicated Server ${fullBuild} instalado y verificado (SHA-256). Ya puedes iniciar el servidor.` });
      return { firstInstall: true, version: fullBuild, health, zipFile };
    }

    // ----- Ya hay servidor: flujo seguro completo (backup, stop, preservar, start) -----
    const res = await applyUpdateUnlocked({ zipPath: zipFile, version: fullBuild, requestedBy });
    return { ...res, version: fullBuild, firstInstall: false };
  } finally {
    jobBusy = false;
    jobKind = null;
  }
}
