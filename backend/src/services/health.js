/**
 * health.js — Sistema central de diagnóstico, reutilizado por dashboard,
 * instalación, actualización, backups, Safe Mode y troubleshooting.
 * Cada comprobación explica: qué ocurrió, por qué puede ocurrir y cómo solucionarlo.
 * El Health Score es explicable: suma ponderada de comprobaciones concretas.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const dgram = require('dgram');
const os = require('os');
const { DIRS, loadPanelConfig } = require('../config');
const fsx = require('../util/fsx');
const state = require('../core/state');
const bds = require('./bds');
const worlds = require('./worlds');
const system = require('./system');
const { bus, EVENTS } = require('../core/events');

function check(id, title, weight, status, message, extra = {}) {
  return { id, title, weight, status, message, ...extra }; // status: ok | warn | fail | info
}

async function runHealthChecks() {
  const checks = [];
  const cfg = loadPanelConfig();
  const bdsStatus = bds.status();
  const st = state.get();

  // 1. Servidor instalado
  const exe = bds.bdsExecutable();
  if (fsx.fileExists(exe)) {
    checks.push(check('bds-installed', 'Servidor de Bedrock instalado', 30, 'ok', `Encontrado: server/${path.basename(exe)}`));
  } else {
    checks.push(check('bds-installed', 'Servidor de Bedrock instalado', 30, 'fail',
      'No se encontró el ejecutable del servidor en server/.',
      { why: 'El zip oficial de Mojang no se ha extraído o se borró bedrock_server(.exe).', fix: 'Ejecuta install.bat o vuelve a descargar el zip oficial y extráelo en server/.' }));
  }

  // 2. Archivos esenciales
  const missing = [];
  for (const f of ['server.properties', 'permissions.json']) {
    if (!fsx.fileExists(path.join(DIRS.server, f))) missing.push(f);
  }
  if (!fsx.fileExists(path.join(DIRS.server, 'allowlist.json')) && !fsx.fileExists(path.join(DIRS.server, 'whitelist.json'))) {
    missing.push('allowlist.json');
  }
  if (!missing.length) {
    checks.push(check('essential-files', 'Archivos esenciales de BDS', 10, 'ok', 'server.properties, permissions.json y allowlist.json presentes.'));
  } else {
    checks.push(check('essential-files', 'Archivos esenciales de BDS', 10, missing.includes('server.properties') ? 'fail' : 'warn',
      `Faltan: ${missing.join(', ')}.`,
      { why: 'BDS necesita esos archivos; sin server.properties no arranca.', fix: 'El instalador los crea; ejecuta setup.bat para regenerar los que falten sin tocar los mundos.' }));
  }

  // 3. Versión detectada — MISMA FUENTE que el resto del panel (proceso vivo →
  // registro de la instancia activa → estado). Antes leía solo el estado global
  // y al cambiar de instancia mostraba la versión de OTRA instancia.
  const shownVersion = bdsStatus.version;
  if (shownVersion) {
    checks.push(check('version', 'Versión del servidor detectada', 5, 'ok', `Bedrock Dedicated Server ${shownVersion}`));
  } else {
    checks.push(check('version', 'Versión del servidor detectada', 5, 'warn',
      'El panel aún no pudo leer la versión (el servidor no se ha iniciado con el panel).',
      { why: 'La versión se detecta del banner de arranque de BDS o del registro de la instalación.', fix: 'Inicia el servidor una vez desde el panel.' }));
  }

  // 4. Estado del proceso
  if (bdsStatus.status === 'running') {
    checks.push(check('process', 'Proceso del servidor', 10, 'ok', `En ejecución (pid ${bdsStatus.pid}).`));
  } else if (bdsStatus.status === 'crash_loop') {
    checks.push(check('process', 'Proceso del servidor', 10, 'fail',
      'El servidor falló repetidamente y el auto-recovery se detuvo.',
      { why: 'Un contenido incompatible o un mundo dañado puede provocar crashes en cadena.', fix: 'Usa el Modo Seguro: diagnostica, desactiva contenido y restaura el último estado bueno si hace falta.' }));
  } else if (bdsStatus.status === 'crashed' || bdsStatus.status === 'recovering') {
    const reason = (st.bdsLastExit && st.bdsLastExit.reason) || null;
    checks.push(check('process', 'Proceso del servidor', 10, 'warn',
      reason ? `Estado: ${bdsStatus.status}. ${reason}` : `Estado: ${bdsStatus.status}. Revisa los logs y el diagnóstico.`,
      { fix: 'Consulta logs/bds y logs/crashes; la Consola guarda las últimas líneas del intento.' }));
  } else if (bdsStatus.status === 'stopped' && st.bdsLastExit && st.bdsLastExit.reason) {
    checks.push(check('process', 'Proceso del servidor', 10, 'warn',
      `El último intento de arranque falló: ${st.bdsLastExit.reason}`,
      { fix: 'Corrige la causa indicada y vuelve a iniciar el servidor desde el Dashboard.' }));
  } else {
    checks.push(check('process', 'Proceso del servidor', 10, 'info', 'Detenido (esto es normal si no lo estás usando).'));
  }

  // 5. Puerto UDP de BDS disponible/ocupado
  const port = await udpPortFree(19132);
  if (bdsStatus.status === 'running') {
    checks.push(check('port', 'Puerto UDP 19132', 5, 'ok', 'En uso por el servidor (correcto).'));
  } else if (port) {
    checks.push(check('port', 'Puerto UDP 19132', 5, 'ok', 'Libre: el servidor podrá escuchar al arrancar.'));
  } else {
    checks.push(check('port', 'Puerto UDP 19132', 5, 'warn',
      'El puerto parece ocupado y el servidor está detenido.',
      { why: 'Otra instancia de BDS o otra app puede estar usando 19132/UDP.', fix: 'Cierra la otra aplicación o cambia server-port en server.properties.' }));
  }

  // 6. Firewall (solo Windows). Detección robusta: regla por nombre oficial o
  //    cualquier regla entrante que cubra el puerto; aviso específico si está
  //    simplewall en marcha (sus filtros son independientes de Windows Firewall).
  if (process.platform === 'win32') {
    const fw = await system.checkFirewallDetailed();
    if (fw.profiles === 'all-off') {
      // Sin firewall activo no hacen falta reglas: avisarlo sería un falso problema.
      checks.push(check('firewall', 'Reglas de Windows Firewall (LAN)', 5, 'info',
        'El Firewall de Windows está desactivado: no bloquea las conexiones de la LAN, no hacen falta reglas.'));
    } else {
      const ok = fw.bds && fw.panel;
      let msg = ok
        ? `Reglas presentes para BDS (UDP 19132) y panel (TCP ${loadPanelConfig().panel.port}) — solo red local.${fw.bdsBy === 'port' || fw.panelBy === 'port' ? ' Incluye reglas propias detectadas por puerto.' : ''}`
        : `Faltan reglas: ${[!fw.bds && 'BDS UDP', !fw.panel && 'Panel TCP'].filter(Boolean).join(', ')}.`;
      const extra = {};
      if (!ok) {
        extra.why = 'Sin regla de firewall, los jugadores de la LAN pueden no ver o no conectar al servidor.';
        extra.fix = fw.isAdmin
          ? 'Pulsa "Aplicar reglas" en Configuración → Firewall: el panel las crea solo, sin aviso UAC (ya tienes permisos de administrador). También sirve ejecutar install.bat → REPARAR como administrador.'
          : 'Pulsa "Aplicar reglas" en Configuración → Firewall (acepta el aviso de administrador), o ejecuta install.bat → REPARAR como administrador.';
      }
      if (fw.simplewall) {
        msg += ok
          ? ' simplewall detectado: permite bedrock_server.exe y node.exe en su lista, porque sus filtros van aparte de Windows Firewall.'
          : ' Además, simplewall está en marcha: aunque crees las reglas de Windows Firewall, simplewall bloquea todo lo que no esté en su lista de aplicaciones — permite ahí bedrock_server.exe y node.exe.';
        if (ok) extra.fix = 'Abre simplewall y marca bedrock_server.exe y node.exe como permitidas (checkbox verde), luego pulsa su botón Aplicar.';
      }
      checks.push(check('firewall', 'Reglas de Windows Firewall (LAN)', 5, ok ? 'ok' : 'warn', msg, extra));
    }
  } else {
    checks.push(check('firewall', 'Reglas de Windows Firewall (LAN)', 5, 'info', 'No aplica fuera de Windows.'));
  }

  // 7. permissions.json válido
  const perms = fsx.readJson(path.join(DIRS.server, 'permissions.json'), null);
  if (Array.isArray(perms)) {
    checks.push(check('permissions', 'permissions.json válido', 5, 'ok', `${perms.length} entrada(s) de permisos.`));
  } else {
    checks.push(check('permissions', 'permissions.json válido', 5, 'warn',
      'permissions.json no existe o no es una lista JSON válida.',
      { why: 'BDS lo usa para operadores y visitantes; un JSON roto provoca errores al arrancar.', fix: 'Restaura el archivo desde un backup de configuración o déjalo como [] (lista vacía).' }));
  }

  // 8. Mundo activo DE LA INSTANCIA ACTIVA (server.properties primero; el
  // state.json global se usa solo como respaldo). Antes se leía el estado
  // global y al cambiar de instancia mostraba problemas falsos.
  // NUNCA es "fail": si el level-name apunta a algo que no está en el almacén,
  // BDS simplemente genera un mundo nuevo al arrancar — se avisa y se explica.
  let active = null;
  try { active = worlds.getActiveWorldSlug(); } catch { active = st.activeWorld || null; }
  if (active) {
    const known = worlds.loadMeta(active) || fsx.dirExists(worlds.worldDir(active));
    const hasLevel = fsx.fileExists(path.join(DIRS.worlds, active, 'level.dat'));
    const hasFolder = fsx.dirExists(path.join(DIRS.worlds, active));
    if (hasLevel && hasFolder) {
      checks.push(check('world', 'Mundo activo', 10, 'ok', `"${active}" enlazado y con level.dat válido.`));
    } else if (hasFolder) {
      checks.push(check('world', 'Mundo activo', 10, 'warn',
        `El mundo "${active}" aún no está generado (borrador).`,
        { why: 'Se generará la primera vez que lo actives.', fix: 'Activa el mundo desde el World Manager.' }));
    } else if (known) {
      checks.push(check('world', 'Mundo activo', 10, 'warn',
        `El mundo "${active}" está registrado como borrador y todavía no tiene carpeta.`,
        { why: 'Bedrock lo genera al activarlo por primera vez.', fix: 'Actívalo desde Mundos → "Generar y activar".' }));
    } else {
      checks.push(check('world', 'Mundo activo', 10, 'warn',
        `server.properties apunta a "${active}", que ya no existe en el almacén de mundos (se borró fuera del panel o quedó tras borrarlo).`,
        { why: 'Si inicias el servidor así, BDS creará un mundo NUEVO y vacío con ese nombre.', fix: 'Elige/activa otro mundo desde el World Manager.' }));
    }
  } else {
    checks.push(check('world', 'Mundo activo', 10, 'warn',
      'No hay mundo activo definido.',
      { why: 'server.properties usa el valor por defecto.', fix: 'Crea o activa un mundo en el World Manager.' }));
  }

  // 9. Espacio en disco
  const disk = diskFree();
  if (disk === null) {
    checks.push(check('disk', 'Espacio en disco', 10, 'info', 'No disponible en este entorno.'));
  } else if (disk > cfg.lowDiskWarnGB * 1024 ** 3) {
    checks.push(check('disk', 'Espacio en disco', 10, 'ok', `${(disk / 1024 ** 3).toFixed(1)} GB libres.`));
  } else if (disk > 1 * 1024 ** 3) {
    checks.push(check('disk', 'Espacio en disco', 10, 'warn',
      `Solo ${(disk / 1024 ** 3).toFixed(1)} GB libres.`,
      { why: 'Mundos y backups crecen con el tiempo; poco espacio provoca backups fallidos y mundos dañados.', fix: 'Libera espacio o reduce la retención de backups.' }));
  } else {
    checks.push(check('disk', 'Espacio en disco', 10, 'fail',
      `Espacio crítico: ${(disk / 1024 ** 3).toFixed(2)} GB libres.`,
      { why: 'BDS puede corromper el mundo si el disco se llena mientras escribe.', fix: 'Libera espacio antes de seguir jugando o haciendo backups.' }));
  }

  // 10. Backups
  const backups = fsx.readJson(path.join(DIRS.backups, 'index.json'), []);
  if (backups.length) {
    checks.push(check('backups', 'Backups disponibles', 10, 'ok', `${backups.length} backup(s) registrados.`));
  } else {
    checks.push(check('backups', 'Backups disponibles', 10, 'warn',
      'Todavía no hay ningún backup.',
      { why: 'Sin backups, un mundo dañado no tiene punto de retorno.', fix: 'Crea el primer backup desde Backups → Crear backup.' }));
  }

  // 11. Contenido
  const metas = fsx.listFiles(path.join(DIRS.content, 'metadata'), '.json');
  let brokenContent = 0;
  for (const m of metas) {
    const meta = fsx.readJson(path.join(DIRS.content, 'metadata', m), null);
    if (!meta || !meta.uuid) brokenContent++;
  }
  if (!metas.length) {
    checks.push(check('content', 'Biblioteca de contenido', 5, 'info', 'Sin add-ons importados todavía.'));
  } else if (!brokenContent) {
    checks.push(check('content', 'Biblioteca de contenido', 5, 'ok', `${metas.length} pack(s) con manifest válido.`));
  } else {
    checks.push(check('content', 'Biblioteca de contenido', 5, 'warn',
      `${brokenContent} registro(s) de contenido dañados.`,
      { fix: 'Elimina y reimporta los packs afectados desde el Content Manager.' }));
  }

  // 12. Errores recientes en el log de BDS
  const recentErrors = scanRecentBdsErrors();
  if (recentErrors >= 5) {
    checks.push(check('recent-errors', 'Errores recientes de BDS', 5, 'warn',
      `${recentErrors} líneas de error en el log reciente.`,
      { why: 'Puede ser contenido incompatible o comandos fallidos.', fix: 'Abre la Consola y filtra por ERROR para ver el detalle.' }));
  } else {
    checks.push(check('recent-errors', 'Errores recientes de BDS', 5, 'ok', 'Sin errores relevantes en el log reciente.'));
  }

  // 13. Conectividad LAN
  const lanIps = lanIPv4s();
  if (lanIps.length) {
    checks.push(check('lan', 'Conectividad LAN', 10, 'ok', `Interfaces LAN: ${lanIps.join(', ')} · Panel en puerto ${cfg.panel.port}.`));
  } else {
    checks.push(check('lan', 'Conectividad LAN', 10, 'warn',
      'No se detectó ninguna interfaz de red local (solo loopback).',
      { why: 'El equipo puede estar sin Wi-Fi/cable.', fix: 'Conecta el PC servidor a la red doméstica.' }));
  }

  // 14. Junction del mundo activo (con AUTO-REPARACIÓN: si la carpeta del
  // mundo existe pero el enlace no, se recrea al vuelo sin esperar al usuario)
  if (active) {
    const link = path.join(DIRS.server, 'worlds', active);
    if (fsx.dirExists(link)) {
      checks.push(check('junction', 'Enlace server/worlds', 5, 'ok', 'El servidor ve el almacén de mundos del panel.'));
    } else {
      let healed = false;
      try {
        if (fsx.dirExists(path.join(DIRS.worlds, active))) {
          worlds.ensureJunction(active);
          healed = fsx.dirExists(link);
        }
      } catch { /* se queda como aviso */ }
      checks.push(check('junction', 'Enlace server/worlds', 5, healed ? 'ok' : 'warn',
        healed ? `El enlace faltaba y se recreó automáticamente para "${active}".`
          : 'El enlace server/worlds/<mundo> no existe.',
        healed ? null : { why: 'BDS solo lee mundos desde su carpeta server/worlds.', fix: 'Reactiva el mundo desde el World Manager para recrear el enlace.' }));
    }
  }

  // Puntuación explicable
  const totalWeight = checks.reduce((a, c) => a + c.weight, 0);
  const okWeight = checks.filter((c) => c.status === 'ok').reduce((a, c) => a + c.weight, 0);
  const warnWeight = checks.filter((c) => c.status === 'warn').reduce((a, c) => a + c.weight, 0);
  const score = Math.round((okWeight + warnWeight * 0.5) / totalWeight * 100);
  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status = hasFail ? 'red' : hasWarn ? 'yellow' : 'green';
  const result = {
    at: new Date().toISOString(),
    score,
    status,
    checks,
    summary: hasFail
      ? 'Hay problemas críticos que impiden el funcionamiento normal.'
      : hasWarn
        ? 'El sistema funciona, con avisos que conviene revisar.'
        : 'Todo correcto.',
  };
  state.patch({ lastHealth: { at: result.at, score, status } });
  bus.emit(EVENTS.HEALTH, result);
  return result;
}

function udpPortFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.once('error', () => { try { s.close(); } catch { /* ya cerrado */ } resolve(false); });
    s.once('listening', () => { try { s.close(); } catch { /* ya cerrado */ } resolve(true); });
    try { s.bind(port, host); } catch { resolve(false); }
  });
}

function checkFirewallRules() {
  // Mantenido por compatibilidad: delega en el comprobador detallado de system.js
  // (regla por nombre oficial + respaldo por puerto + detección de simplewall).
  return system.checkFirewallDetailed().then((fw) => ({ bds: !!fw.bds, panel: !!fw.panel, simplewall: fw.simplewall, profiles: fw.profiles }));
}

function diskFree() {
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(DIRS.root);
      return st.bavail * st.bsize;
    }
  } catch { /* no disponible */ }
  return null;
}

function lanIPv4s() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`${a.address} (${name})`);
    }
  }
  return out;
}

function scanRecentBdsErrors() {
  try {
    const ring = bds.getRing(300);
    return ring.filter((l) => l.level === 'ERROR' || l.level === 'FATAL').length;
  } catch {
    return 0;
  }
}

module.exports = { runHealthChecks, diskFree, lanIPv4s, udpPortFree, checkFirewallRules };
