/**
 * cli.js — Interfaz de línea de comandos del panel (usada por todos los .bat).
 * Una única implementación para scripts y panel: sin lógica duplicada.
 * Comandos: server start|stop|restart|status, backup, restore, health, update,
 *           user (create-admin|add|password|list)
 * Uso: node backend/src/cli.js <comando> [opciones]
 */
'use strict';

const readline = require('readline');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { ensureRuntimeDirs, DIRS, loadPanelConfig, getLocalToken, PANEL_VERSION } = require('./config');
const log = require('./util/log');
const bds = require('./services/bds');
const backups = require('./services/backups');
const health = require('./services/health');
const updates = require('./services/updates');
const users = require('./auth/users');
const rbac = require('./auth/rbac');
const state = require('./core/state');
const worlds = require('./services/worlds');
const fsx = require('./util/fsx');

ensureRuntimeDirs();
log.init(DIRS.logsPanel);

const C = process.stdout.isTTY ? {
  g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[36m', x: '\x1b[0m', bold: '\x1b[1m',
} : { g: '', r: '', y: '', b: '', x: '', bold: '' };

function out(msg = '') { console.log(msg); }
function ok(msg) { out(`${C.g}OK${C.x}  ${msg}`); }
function fail(msg, fix = '') {
  out(`${C.r}ERROR${C.x}  ${msg}`);
  if (fix) out(`      ${C.y}Solución:${C.x} ${fix}`);
}
function info(msg) { out(`${C.b}»${C.x} ${msg}`); }

/* ------------------- Utilidades de proceso y canal local ------------------- */

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function pidAlive(pid) {
  const p = parseInt(pid, 10);
  if (!p || p <= 0 || p === process.pid) return false;
  try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readPidValue(file) {
  const fs = require('fs');
  try {
    const v = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}

function tailFile(file, lines = 15) {
  const fs = require('fs');
  try {
    const arr = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().length);
    return arr.slice(-lines).join('\n');
  } catch { return ''; }
}

/** Petición al canal de control local del panel (solo loopback + token de data/). */
function localHttp(method, urlPath, { body = null, timeoutMs = 8000 } = {}) {
  const cfg = loadPanelConfig();
  const payload = body === null ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
    const req = http.request({
      host: '127.0.0.1',
      port: cfg.panel.port,
      path: urlPath,
      method,
      headers: {
        'x-local-token': getLocalToken(),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* respuesta no JSON */ }
        finish(resolve, { status: res.statusCode, json });
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch { /* nada */ } finish(reject, new Error('El panel no respondió a tiempo.')); });
    req.on('error', (e) => finish(reject, e));
    if (payload) req.write(payload);
    req.end();
  });
}

async function panelReachable(timeoutMs = 2000) {
  try {
    const r = await localHttp('GET', '/api/local/ping', { timeoutMs });
    return r.status === 200 ? r.json : null;
  } catch { return null; }
}

/** Lanza el panel como proceso INDEPENDIENTE de esta ventana (sigue vivo al cerrarla). */
function spawnPanelBg() {
  const fs = require('fs');
  const fsx = require('./util/fsx');
  fsx.ensureDir(DIRS.logsPanel);
  try {
    const st = fs.statSync(DIRS.panelRunLog);
    if (st.size > 5 * 1024 * 1024) fs.renameSync(DIRS.panelRunLog, DIRS.panelRunLog + '.old');
  } catch { /* primera vez */ }
  const outFd = fs.openSync(DIRS.panelRunLog, 'a');
  const errFd = fs.openSync(DIRS.panelRunErrLog, 'a');
  fs.writeSync(outFd, `\n=== ${new Date().toISOString()} arranque del panel en segundo plano ===\n`);
  const child = spawn(process.execPath, [path.join(DIRS.backend, 'src', 'index.js')], {
    cwd: DIRS.root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
  });
  child.unref();
  return child.pid;
}

async function waitPanelHttp(maxMs = 45000) {
  const t0 = Date.now();
  let lastDot = 0;
  while (Date.now() - t0 < maxMs) {
    if (await panelReachable(1500)) return true;
    if (Date.now() - lastDot > 2500) { process.stdout.write('.'); lastDot = Date.now(); }
    await sleepMs(600);
  }
  return false;
}

async function ask(question, { hidden = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (!hidden) {
    const answer = await new Promise((res) => rl.question(`${question} `, res));
    rl.close();
    return answer;
  }
  // Entrada oculta (contraseñas): silencia la salida
  const promise = new Promise((res) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeListener('data', onData);
        out('');
        rl.close();
        res(value);
      } else if (ch === '\u0003') { process.exit(1); }
      else if (ch === '\u007f' || ch === '\b') { value = value.slice(0, -1); }
      else { value += ch; }
    };
    process.stdout.write(question);
    process.stdin.on('data', onData);
  });
  return promise;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      args[k] = v === undefined ? true : v;
    } else args._.push(a);
  }
  return args;
}

async function cmdServerStatus() {
  const active = state.get().activeWorld;
  // Si el panel está en marcha, el estado verdadero del BDS vive en el panel
  const ping = await panelReachable(1500);
  let st = bds.status();
  if (ping && ping.bds) st = ping.bds;
  out('');
  out(`${C.bold}Estado del servidor${C.x}`);
  out(`  Proceso: ${st.status === 'running' ? C.g + 'EN LÍNEA' + C.x + (st.external ? ' (arrancado fuera del panel)' : '') : st.status === 'starting' ? C.y + 'INICIANDO' + C.x : C.r + st.status.toUpperCase() + C.x}`);
  if (st.pid) out(`  PID: ${st.pid}`);
  if (st.uptimeSec) out(`  Uptime: ${Math.floor(st.uptimeSec / 60)} min ${st.uptimeSec % 60} s`);
  out(`  Versión BDS: ${st.version || state.get().bdsVersion || 'no detectada'}`);
  out(`  Mundo activo: ${active || st.activeWorld || '(ninguno)'}`);
  out(`  Jugadores: ${st.playersOnline}`);
  out(`  Instalado: ${st.installed ? 'sí' : C.r + 'NO (ejecuta install.bat)' + C.x}`);
  const cfg = loadPanelConfig();
  const panelPid = readPidValue(DIRS.panelPidFile);
  out(`  Panel: http://localhost:${cfg.panel.port} ${ping ? `${C.g}(en marcha${panelPid ? `, pid ${panelPid}` : ''})${C.x}` : `${C.r}(detenido)${C.x}`}`);
  out('');
  return st.installed ? 0 : 2;
}

async function startViaPanel() {
  // Idempotencia: si el panel ya tiene el servidor en línea, no tocarlo
  try {
    const s = await localHttp('GET', '/api/local/status', { timeoutMs: 4000 });
    if (s.status === 200 && s.json && s.json.status === 'running' && !s.json.external) {
      ok('El servidor ya está en línea (lo gestiona el panel).');
      await printLanHint();
      return 0;
    }
  } catch { /* sigue con el arranque normal */ }
  try {
    const r = await localHttp('POST', '/api/local/server/start', { body: {} });
    if (r.status !== 200) {
      const msg = r.json && r.json.error ? r.json.error.message : `HTTP ${r.status}`;
      fail('El panel no pudo iniciar Bedrock.', msg);
      return 1;
    }
    ok('Servidor iniciando.');
  } catch (e) {
    fail('No se pudo comunicar con el panel.', e.message);
    return 1;
  }
  return await waitServerStarted();
}

async function waitServerStarted() {
  info('Esperando "Server started"... (generar un mundo nuevo puede tardar)');
  const t0 = Date.now();
  for (;;) {
    await sleepMs(1000);
    let st = null;
    try {
      const r = await localHttp('GET', '/api/local/status', { timeoutMs: 3000 });
      st = r.json;
    } catch { /* reintenta */ }
    if (st) {
      if (st.status === 'running') {
        ok('Servidor en línea.');
        await printLanHint();
        return 0;
      }
      if (st.status === 'crashed' || st.status === 'crash_loop') {
        fail('El servidor se detuvo inesperadamente.', 'Ejecuta status.bat para el diagnóstico y revisa logs/bds en el panel.');
        return 1;
      }
    }
    if (Date.now() - t0 > 180000) {
      fail('Tiempo de espera agotado sin "Server started".', 'Puede estar generando el mundo; comprueba la consola del panel.');
      return 1;
    }
  }
}

async function printLanHint() {
  try {
    const r = await localHttp('GET', '/api/local/lan', { timeoutMs: 4000 });
    const lan = r.json;
    if (lan && lan.serverAddress) {
      info(`Los jugadores conectan en Minecraft: Jugar → Servidores → Añadir servidor → Dirección ${lan.serverAddress} puerto ${lan.bdsPort}.`);
    }
  } catch { /* no crítico */ }
}

async function cmdServerStart(args) {
  const wait = !!args.wait;
  // Ruta preferente: el panel es el dueño del proceso de Bedrock (consola, métricas, comandos)
  if (await panelReachable(2000)) return await startViaPanel();
  info('El panel no está en marcha; iniciándolo primero...');
  const panelCode = await cmdPanelStart({ bg: true });
  if (panelCode === 0) return await startViaPanel();
  // Último recurso sin panel: Bedrock directo (detached: sobrevive al cierre de la ventana)
  info('El panel no arrancó; se intenta arrancar Bedrock directamente (sin consola ni métricas del panel).');
  let st;
  try {
    st = bds.start({ requestedBy: 'cli' });
  } catch (e) {
    fail(e.message || String(e), e.fix || 'Ejecuta status.bat y revisa docs/TROUBLESHOOTING.md.');
    return 1;
  }
  ok(`Servidor iniciando (pid ${st.pid}).`);
  if (!wait) return 0;
  info('Esperando "Server started"...');
  const t0 = Date.now();
  for (;;) {
    await sleepMs(1000);
    const s = bds.status();
    if (s.status === 'running') { ok('Servidor en línea (fuera del panel). Reinícialo desde el panel cuando puedas para controlarlo.'); return 0; }
    if (s.status === 'crashed' || s.status === 'crash_loop') { fail('El servidor se detuvo inesperadamente.', 'Ejecuta status.bat para el diagnóstico.'); return 1; }
    if (Date.now() - t0 > 180000) { fail('Tiempo de espera agotado sin "Server started".', 'Comprueba logs/bds y ejecuta status.bat.'); return 1; }
  }
}

async function cmdServerStop() {
  // Con panel en marcha: cierre limpio vía panel ("stop" al stdin de Bedrock)
  if (await panelReachable(2000)) {
    try {
      const r = await localHttp('POST', '/api/local/server/stop', { body: {}, timeoutMs: 35000 });
      if (r.status === 200) {
        ok(r.json && r.json.already ? 'El servidor ya estaba detenido.' : 'Servidor detenido de forma limpia (mundo guardado).');
        return 0;
      }
      fail('El panel no pudo detener el servidor.', r.json && r.json.error ? r.json.error.message : `HTTP ${r.status}`);
      return 1;
    } catch (e) {
      fail('No se pudo comunicar con el panel.', e.message);
      return 1;
    }
  }
  // Sin panel: cierre forzado del Bedrock registrado (aviso claro)
  const pid = readPidValue(DIRS.bdsPidFile);
  if (pid && pidAlive(pid)) {
    out('El panel no está en marcha; no se puede enviar el comando "stop" limpio a Bedrock.');
    out(`Forzando el cierre de Bedrock (pid ${pid})... los cambios no guardados pueden perderse.`);
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, detached: true }).unref();
      } else {
        process.kill(pid, 'SIGTERM');
        await sleepMs(1500);
        if (pidAlive(pid)) process.kill(pid, 'SIGKILL');
      }
    } catch { /* ya murió */ }
    const fs = require('fs');
    try { fs.unlinkSync(DIRS.bdsPidFile); } catch { /* nada */ }
    ok('Servidor detenido (cierre forzado).');
    return 0;
  }
  ok('El servidor ya estaba detenido (y el panel no está en marcha).');
  return 0;
}

/* ------------------------------ Panel: ciclo de vida ------------------------------ */

async function cmdPanelStart(args) {
  const cfg = loadPanelConfig();
  const url = `http://localhost:${cfg.panel.port}`;
  if (await panelReachable(2000)) {
    const pid = readPidValue(DIRS.panelPidFile);
    ok(`El panel ya está en marcha${pid ? ` (pid ${pid})` : ''}: ${url}`);
    return 0;
  }
  if (!args.bg) {
    // Primer plano: útil para depurar; la ventana mantiene el panel vivo
    info(`Panel arrancando en ${url} (Ctrl+C para detener)`);
    const child = spawn(process.execPath, [path.join(DIRS.backend, 'src', 'index.js')], { stdio: 'inherit', cwd: DIRS.root });
    const code = await new Promise((resolve) => child.on('exit', (c, sig) => resolve(c || (sig ? 1 : 0))));
    return code;
  }
  // Segundo plano: proceso independiente + registro en logs/panel/panel-run.log
  info('Iniciando el panel en segundo plano...');
  const pid = spawnPanelBg();
  info(`Panel lanzado (pid ${pid}). Esperando a que responda...`);
  const up = await waitPanelHttp(45000);
  process.stdout.write('\n');
  if (!up) {
    fail(`El panel no responde en el puerto ${cfg.panel.port}.`, 'Cambia el puerto en config/panel.json o revisa el registro de abajo.');
    const tail = `${tailFile(DIRS.panelRunLog, 8)}\n${tailFile(DIRS.panelRunErrLog, 8)}`.trim();
    if (tail) {
      out('  Últimas líneas del registro del panel (logs\\panel\\panel-run.log):');
      tail.split('\n').forEach((l) => out(`    ${l}`));
    }
    return 1;
  }
  ok(`Panel listo: ${url}`);
  return 0;
}

async function killPanelProcess(pid) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, detached: true }).unref();
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch { /* ya murió */ }
  const t0 = Date.now();
  while (pidAlive(pid) && Date.now() - t0 < 25000) await sleepMs(500);
}

async function cmdPanelStop() {
  // 1) Si el panel responde: detener Bedrock LIMPIO antes de cerrar el panel
  if (await panelReachable(2000)) {
    try {
      await localHttp('POST', '/api/local/server/stop', { body: {}, timeoutMs: 35000 });
      ok('Servidor Bedrock detenido de forma limpia.');
    } catch { info('No había servidor en marcha que detener.'); }
  }
  // 2) Cerrar el panel
  const pid = readPidValue(DIRS.panelPidFile);
  if (pid && pidAlive(pid)) {
    await killPanelProcess(pid);
    ok(`Panel detenido (pid ${pid}).`);
    return 0;
  }
  if (!readPidValue(DIRS.panelPidFile)) { info('El panel no está en marcha.'); return 0; }
  info('El panel ya se había detenido.');
  return 0;
}

async function cmdPanelStatus() {
  const cfg = loadPanelConfig();
  const pid = readPidValue(DIRS.panelPidFile);
  const alive = pid && pidAlive(pid);
  const ping = await panelReachable(2000);
  out('');
  out(`${C.bold}Estado del panel${C.x}`);
  out(`  URL: http://localhost:${cfg.panel.port}`);
  out(`  Proceso: ${ping ? `${C.g}EN MARCHA${C.x}${pid ? ` (pid ${pid})` : ''}` : alive ? `${C.y}pid ${pid} sin responder${C.x}` : `${C.r}DETENIDO${C.x}`}`);
  let st = bds.status();
  if (ping && ping.bds) st = ping.bds;
  out(`  Servidor Bedrock: ${st.status === 'running' ? `${C.g}EN LÍNEA${C.x}` : st.status}${st.external ? ' (fuera del panel)' : ''}${st.installed ? '' : ` ${C.r}(no instalado)${C.x}`}`);
  out('');
  return ping ? 0 : 1;
}

async function cmdPanelUrl() {
  const cfg = loadPanelConfig();
  out(`http://localhost:${cfg.panel.port}`);
  return 0;
}

async function cmdBackup(args) {
  const label = ['Manual', 'Automatic', 'Before Update', 'Before Content Change', 'Recovery'].includes(args.label) ? args.label : 'Manual';
  const scope = args.config ? 'config' : args.full ? 'full' : 'world';
  let worldSlug = args.world || null;
  if (scope === 'world' && !worldSlug) {
    const items = worlds.inventory().filter((w) => w.generated);
    if (!items.length) { fail('No hay mundos generados para hacer backup.'); return 1; }
    out('');
    info('Mundos disponibles:');
    items.forEach((w, i) => out(`  ${i + 1}. ${w.id} ${w.active ? '(activo)' : ''}`));
    const pick = await ask('Número de mundo:');
    const idx = parseInt(pick, 10) - 1;
    if (!items[idx]) { fail('Selección inválida.'); return 1; }
    worldSlug = items[idx].id;
  }
  info(`Creando backup (${label})...`);
  const entry = await backups.createBackup({ scope, worldSlug, label, requestedBy: 'cli', consistent: !!args.consistent });
  ok(`Backup creado: ${entry.file} (${Math.round(entry.size / 1024)} KB, integridad verificada).`);
  return 0;
}

async function cmdRestore() {
  const list = backups.listBackups({}).items.filter((b) => b.scope === 'world' && b.exists);
  if (!list.length) { fail('No hay backups de mundos en backups/.'); return 1; }
  out('');
  info('Backups disponibles (más reciente primero):');
  list.slice(0, 15).forEach((b, i) => {
    out(`  ${i + 1}. ${b.file} · ${b.label} · ${Math.round(b.size / 1024)} KB`);
  });
  const pick = await ask('Número de backup:');
  const idx = parseInt(pick, 10) - 1;
  if (!list[idx]) { fail('Selección inválida.'); return 1; }
  const target = list[idx];
  out(`  Se restaurará el mundo "${target.world}" desde ${target.file}`);
  const confirm = await ask('Escribe RESTAURAR para confirmar:');
  if (confirm.trim() !== 'RESTAURAR') { out('Cancelado.'); return 1; }
  const res = await backups.restoreBackup(target.id, { confirmText: 'RESTAURAR', requestedBy: 'cli' });
  ok(`Mundo restaurado: ${res.restored}.`);
  return 0;
}

async function cmdHealth(asJson) {
  const result = await health.runHealthChecks();
  if (asJson) { out(JSON.stringify(result, null, 2)); return result.status === 'red' ? 1 : 0; }
  const icon = result.status === 'green' ? '[OK]' : result.status === 'yellow' ? '[AVISO]' : '[CRITICO]';
  out('');
  out(`${C.bold}Diagnóstico del sistema${C.x} — ${icon} ${result.score}/100`);
  out(`  ${result.summary}`);
  out('');
  for (const c of result.checks) {
    const tag = c.status === 'ok' ? `${C.g}ok${C.x}` : c.status === 'warn' ? `${C.y}aviso${C.x}` : c.status === 'fail' ? `${C.r}FALLO${C.x}` : `${C.b}info${C.x}`;
    out(`  [${tag}] ${c.title}: ${c.message}`);
    if (c.fix) out(`          → ${c.fix}`);
  }
  out('');
  return result.status === 'red' ? 1 : 0;
}

async function cmdUpdate(args) {
  const cur = updates.currentVersion();
  info(`Versión instalada: ${cur || 'no detectada (arranca el servidor una vez con el panel)'}`);
  const check = await updates.checkUpdate();
  info(`Versión oficial disponible: ${check.latest}`);
  if (check.updateAvailable === false) { ok('Ya tienes la última versión estable.'); return 0; }
  if (!args.yes) {
    const confirm = await ask(`¿Actualizar ${cur || '?'} → ${check.latest}? Escribe ACTUALIZAR:`);
    if (confirm.trim() !== 'ACTUALIZAR') { out('Cancelado.'); return 1; }
  }
  info('Actualizando (backup Before Update automático incluido)...');
  const res = await updates.applyUpdate({ version: check.latest, requestedBy: 'cli' });
  ok(`Actualización completada. Health: ${res.health.score}/100.`);
  return 0;
}

async function cmdUpdateZip(args) {
  if (!args.zip) { fail('Falta --zip <ruta del zip oficial>'); return 1; }
  const confirm = await ask('¿Actualizar desde este archivo? Escribe ACTUALIZAR:');
  if (confirm.trim() !== 'ACTUALIZAR') { out('Cancelado.'); return 1; }
  const res = await updates.applyUpdate({ zipPath: args.zip, requestedBy: 'cli' });
  ok(`Actualización completada. Health: ${res.health.score}/100.`);
  return 0;
}

async function cmdUserAddAdmin() {
  if (!users.needsSetup()) { fail('Ya existen usuarios. Usa "user password" para cambiar contraseñas.'); return 1; }
  out('');
  info('Creación del primer SuperAdmin (se recomienda hacerlo desde el panel en http://localhost:8788).');
  const username = (await ask('Nombre de usuario:')).trim();
  const password = await ask('Contraseña (mínimo 10 caracteres, letras y números):', { hidden: true });
  const u = users.createSuperAdmin(username, password);
  ok(`SuperAdmin creado: ${u.username}. Abre el panel e inicia sesión.`);
  return 0;
}

async function cmdUserAdd(args) {
  if (users.needsSetup()) { fail('Primero crea el SuperAdmin con: user create-admin'); return 1; }
  const username = args._[1];
  const role = args.role === 'superadmin' ? 'superadmin' : 'miniadmin';
  if (!username) { fail('Falta el nombre: user add <nombre> --role miniadmin'); return 1; }
  const password = await ask(`Contraseña para ${username}:`, { hidden: true });
  const perms = role === 'miniadmin' ? rbac.defaultMiniadminPerms() : {};
  const u = users.createUser({ username, password, role, perms });
  ok(`Usuario creado: ${u.username} (${u.role}).`);
  if (u.role === 'miniadmin') info('Permisos por defecto de solo lectura. Ajusta en el panel → Usuarios y permisos.');
  return 0;
}

async function cmdUserPassword(args) {
  const username = args._[1];
  if (!username) { fail('Falta el nombre: user password <nombre>'); return 1; }
  const password = await ask(`Nueva contraseña para ${username}:`, { hidden: true });
  users.setPassword(username, password);
  ok('Contraseña actualizada.');
  return 0;
}

async function cmdUserList() {
  const list = users.getUsers();
  out('');
  out(`${C.bold}Usuarios del panel${C.x}`);
  for (const u of list) {
    out(`  ${u.username} — ${u.role}${u.disabled ? ' (deshabilitado)' : ''}`);
  }
  out('');
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  try {
    switch (cmd) {
      case 'server': {
        const sub = args._[1];
        if (sub === 'start') return await cmdServerStart(args);
        if (sub === 'stop') return await cmdServerStop();
        if (sub === 'restart') {
          if (await panelReachable(2000)) {
            try {
              const r = await localHttp('POST', '/api/local/server/restart', { body: {}, timeoutMs: 45000 });
              if (r.status !== 200) {
                fail('El panel no pudo reiniciar el servidor.', r.json && r.json.error ? r.json.error.message : `HTTP ${r.status}`);
                return 1;
              }
              ok('Reinicio enviado.');
              return await waitServerStarted();
            } catch (e) {
              fail('No se pudo reiniciar vía panel.', e.message);
              return 1;
            }
          }
          await cmdServerStop();
          await sleepMs(1200);
          return await cmdServerStart({ wait: true });
        }
        if (sub === 'status' || !sub) return await cmdServerStatus();
        fail(`Subcomando desconocido: ${sub}`);
        return 1;
      }
      case 'backup': return await cmdBackup(args);
      case 'restore': return await cmdRestore();
      case 'health': case 'doctor': return await cmdHealth(!!args.json);
      case 'update': {
        if (args.zip) return await cmdUpdateZip(args);
        return await cmdUpdate(args);
      }
      case 'user': {
        const sub = args._[1];
        if (sub === 'create-admin') return await cmdUserAddAdmin();
        if (sub === 'add') return await cmdUserAdd(args);
        if (sub === 'password') return await cmdUserPassword(args);
        if (sub === 'list' || !sub) return await cmdUserList();
        fail(`Subcomando desconocido: ${sub}`);
        return 1;
      }
      case 'panel': {
        const sub = args._[1];
        if (sub === 'start') return await cmdPanelStart(args);
        if (sub === 'stop') return await cmdPanelStop();
        if (sub === 'status') return await cmdPanelStatus();
        if (sub === 'url') return await cmdPanelUrl();
        fail('Uso: node backend\\src\\cli.js panel start [--bg] | stop | status | url');
        return 1;
      }
      case 'setup-init': {
        // Recrea estructura y configuración base SIN sobrescribir nada existente
        const fs = require('fs');
        const { ensureRuntimeDirs } = require('./config');
        ensureRuntimeDirs();
        const props = require('./util/properties');
        const tokens = props.load(DIRS.serverProperties);
        if (!tokens.length) {
          info('server.properties no existe: se creará al instalar el servidor oficial.');
        }
        if (!fsx.fileExists(DIRS.panelConfigFile) && fsx.fileExists(path.join(DIRS.configDir, 'panel.example.json'))) {
          fs.copyFileSync(path.join(DIRS.configDir, 'panel.example.json'), DIRS.panelConfigFile);
          ok('config/panel.json creado desde la plantilla.');
        } else {
          info('config/panel.json ya existe (no se toca).');
        }
        ok('Estructura de carpetas verificada/creada.');
        return 0;
      }
      case 'version': out(`Minecraft Bedrock Server Manager V2 — panel ${PANEL_VERSION}`); return 0;
      case 'help': case undefined:
        out('');
        out(`${C.bold}Minecraft Bedrock Server Manager V2 — comandos${C.x}`);
        out('  node backend\\src\\cli.js panel start --bg      Inicia el panel en segundo plano');
        out('  node backend\\src\\cli.js panel stop            Detiene Bedrock y el panel');
        out('  node backend\\src\\cli.js panel status          Estado del panel');
        out('  node backend\\src\\cli.js server start [--wait] Inicia Bedrock (via panel)');
        out('  node backend\\src\\cli.js server stop           Detiene Bedrock de forma limpia');
        out('  node backend\\src\\cli.js server restart        Reinicia Bedrock');
        out('  node backend\\src\\cli.js server status         Estado actual');
        out('  node backend\\src\\cli.js backup [--world N] [--label Manual|--consistent]');
        out('  node backend\\src\\cli.js restore               Asistente de restauración');
        out('  node backend\\src\\cli.js health | doctor       Diagnóstico completo');
        out('  node backend\\src\\cli.js update [--yes]        Actualiza BDS (oficial)');
        out('  node backend\\src\\cli.js update --zip RUTA     Actualiza desde zip oficial');
        out('  node backend\\src\\cli.js user create-admin     Primer SuperAdmin');
        out('  node backend\\src\\cli.js user add N --role miniadmin');
        out('  node backend\\src\\cli.js user password N       Cambia contraseña');
        out('');
        return 0;
      default:
        fail(`Comando desconocido: ${cmd}`);
        out('Usa: node backend\\src\\cli.js help');
        return 1;
    }
  } catch (e) {
    fail(e.message || String(e), e.fix || '');
    if (process.env.MBS_DEBUG) out(e.stack);
    return 1;
  }
}

main().then((code) => process.exit(code || 0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
