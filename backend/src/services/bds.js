/**
 * bds.js — Gestor del proceso de Bedrock Dedicated Server (BDS).
 * Responsabilidades:
 *  - Ciclo de vida: start / stop / restart con estados explícitos.
 *  - Captura de consola línea a línea (buffer circular + archivo diario).
 *  - Parseo de eventos reales de BDS: banner de versión, "Server started.",
 *    conexiones/desconexiones de jugadores, salida de "list".
 *  - Detección de crash + auto-recovery con límite de intentos (nunca bucle infinito).
 *  - Métricas reales por PID (CPU/RAM) cuando el SO las expone.
 * Los comandos van SOLO al stdin del proceso BDS; jamás se ejecuta nada en el SO.
 */
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { DIRS, loadPanelConfig } = require('../config');
const fsx = require('../util/fsx');
const log = require('../util/log');
const state = require('../core/state');
const { bus, EVENTS } = require('../core/events');
const errors = require('../core/errors');
const validators = require('../util/validators');

const RING_MAX = 2000;
const STATUS = {
  STOPPED: 'stopped', STARTING: 'starting', RUNNING: 'running',
  STOPPING: 'stopping', CRASHED: 'crashed', RECOVERING: 'recovering', CRASH_LOOP: 'crash_loop',
};

const proc = {
  child: null,
  status: STATUS.STOPPED,
  pid: null,
  startedAt: null,
  stopRequested: false,
  version: null,
  restartPending: null, // timer de auto-recovery
};

const ring = [];              // líneas recientes [{ts, level, text}]
const playersOnline = new Map(); // name → {xuid, joinedAt}
let stdoutRest = '';
let lastMetrics = null;
let metricsTimer = null;
let startedWatchdog = null;

function bdsExecutable() {
  // Override para pruebas (emulador determinista en CI/E2E)
  if (process.env.MBS_BDS_EXECUTABLE) return process.env.MBS_BDS_EXECUTABLE;
  return DIRS.bdsExe;
}

function isInstalled() {
  const exe = bdsExecutable();
  return fsx.fileExists(exe);
}

/* ------------------ Proceso externo / huérfano (multi-sesión) ------------------ */

function pidAlive(pid) {
  const p = parseInt(pid, 10);
  if (!p || p <= 0 || p === process.pid) return false;
  try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readPidValue(file) {
  try {
    const v = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}

function syncSleep(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* fallback: sin espera */ }
}

/**
 * PID de un Bedrock en marcha pero NO controlado por este panel (huérfano):
 * ocurre si el panel se cerró a la fuerza con el servidor detrás, o si el
 * servidor se arrancó a mano. Se detecta con data/bds.pid.
 */
function externalPid() {
  const pid = readPidValue(DIRS.bdsPidFile);
  return pid && pidAlive(pid) ? pid : null;
}

/** Cierra un BDS huérfano. No se puede enviar "stop" limpio (no hay stdin): aviso claro. */
function killExternalSync(pid) {
  log.warn(`Detectado Bedrock en marcha fuera del panel (pid ${pid}); se cerrará para poder gestionarlo.`);
  try {
    if (process.platform === 'win32') {
      require('child_process').spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch { /* ya murió */ }
      syncSleep(1200);
      if (pidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* ya murió */ } }
    }
  } catch { /* ya murió */ }
  for (let i = 0; i < 20 && pidAlive(pid); i++) syncSleep(150); // espera acotada a que libere el puerto
  if (readPidValue(DIRS.bdsPidFile) === pid) { try { fs.unlinkSync(DIRS.bdsPidFile); } catch { /* nada */ } }
  notify('warn', 'Servidor reiniciado por el panel', 'Había un Bedrock iniciado fuera del panel; se cerró y se relanzará para controlarlo desde aquí.');
}

function getRing(lastN = 200) {
  return ring.slice(-lastN);
}

/**
 * Limpia el estado de runtime asociado a UNA instancia (versión detectada,
 * anillo de consola, jugadores). Se llama al cambiar de instancia activa para
 * que el panel no muestre datos de la instancia anterior.
 */
function resetRuntimeInfo() {
  cancelRecovery();
  recovery.attempts = 0;
  proc.child = null;
  proc.pid = null;
  proc.startedAt = null;
  proc.stopRequested = false;
  proc.version = null;
  if (proc.status !== STATUS.STOPPED) proc.status = STATUS.STOPPED;
  playersOnline.clear();
  ring.length = 0;
  stdoutRest = '';
  lastMetrics = null;
  lastSample = null;
}

/**
 * FUENTE ÚNICA DE VERSIÓN: proceso vivo (banner) → registro de la instancia
 * activa → estado persistido. Así TODAS las vistas muestran la versión de la
 * instancia activa aunque el servidor nunca se haya iniciado con el panel.
 */
function activeInstanceVersion() {
  try {
    const reg = require('./instances').registry();
    const entry = reg.instances.find((i) => i.id === reg.activeId);
    return entry && entry.version ? entry.version : null;
  } catch { return null; }
}

function status() {
  const base = {
    status: proc.status,
    pid: proc.pid,
    startedAt: proc.startedAt,
    uptimeSec: proc.startedAt ? Math.floor((Date.now() - new Date(proc.startedAt).getTime()) / 1000) : 0,
    version: proc.version || activeInstanceVersion() || state.get().bdsVersion,
    playersOnline: playersOnline.size,
    players: [...playersOnline.entries()].map(([name, p]) => ({ name, xuid: p.xuid, joinedAt: p.joinedAt })),
    executable: path.basename(bdsExecutable()),
    installed: isInstalled(),
    lastExit: state.get().bdsLastExit || null,
  };
  // Bedrock en marcha pero arrancado fuera del panel (huérfano): visible pero no controlable
  if (proc.status === STATUS.STOPPED && !proc.child) {
    const ext = externalPid();
    if (ext) {
      return { ...base, status: 'running', pid: ext, external: true, playersOnline: 0, players: [], uptimeSec: 0 };
    }
  }
  return base;
}

function setStatus(s, extra = {}) {
  proc.status = s;
  bus.emit(EVENTS.SERVER_STATUS, { status: s, ...status(), ...extra });
}

/** Parsea una línea cruda de consola de BDS. Formato real: [2025-06-07 12:00:00:678 INFO] texto */
function parseLine(raw) {
  const line = raw.replace(/\s+$/, '');
  if (!line) return;
  let ts = new Date().toISOString();
  let level = 'INFO';
  let text = line;
  const m = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}:\d{3})\s+(INFO|WARN|ERROR|DEBUG|TRACE|FATAL)\]\s*(.*)$/i);
  if (m) {
    ts = new Date(m[1].replace(/:(\d{3})$/, '.$1')).toISOString() || ts;
    level = m[2].toUpperCase();
    text = m[3];
  }
  pushRing({ ts, level, text, raw: line });

  // Banner de versión: "Version 1.26.66.1"
  const vm = text.match(/^(?:Version|Server version)\s*:?\s*([\d]+\.[\d]+\.[\d]+\.[\d]+)/i);
  if (vm) {
    proc.version = vm[1];
    state.patch({ bdsVersion: vm[1] });
    // Multi-instancia: la versión detectada queda asociada a la instancia activa
    try { require('./instances').noteVersion(vm[1]); } catch { /* nunca rompe el parseo */ }
  }
  // Arranque completo
  if (/^Server started\.?$/i.test(text.trim())) {
    clearTimeout(startedWatchdog);
    startedWatchdog = null;
    if (proc.status === STATUS.STARTING) setStatus(STATUS.RUNNING);
    notify('ok', 'Servidor iniciado', 'Bedrock Dedicated Server está en línea y acepta conexiones.');
  }
  // Jugadores
  const join = text.match(/Player connected:\s*([^,]+),\s*xuid:\s*(\d+)/i);
  if (join) {
    const name = join[1].trim();
    playersOnline.set(name, { xuid: join[2], joinedAt: new Date().toISOString() });
    bus.emit(EVENTS.PLAYER_JOIN, { name, xuid: join[2] });
    notify('info', 'Jugador conectado', `${name} entró al servidor.`);
  }
  const leave = text.match(/Player disconnected:\s*([^,]+),\s*xuid:\s*(\d+)/i);
  if (leave) {
    const name = leave[1].trim();
    playersOnline.delete(name);
    bus.emit(EVENTS.PLAYER_LEAVE, { name, xuid: leave[2] });
    notify('info', 'Jugador desconectado', `${name} salió del servidor.`);
  }
  const list = text.match(/There are (\d+)\/(\d+) players online(?::\s*(.*))?/i);
  if (list) {
    const names = (list[3] || '').split(',').map((s) => s.trim()).filter(Boolean);
    bus.emit(EVENTS.METRICS, { playersList: names, playersOnline: names.length });
  }
  // Chat de jugadores repetido en la consola: formato real de BDS "Steve: hola".
  // Conservador: lista de exclusión de líneas de sistema para NO inventar chat
  // falso (Version, Level Name, Game mode, Telemetry, ...). Si un día BDS cambia
  // el formato, simplemente no se detecta: el panel nunca muestra algo inventado.
  const SYSTEM_LINE_PREFIXES = [
    'Command executed', 'Version', 'Server started', 'Server stopped', 'Level Name',
    'Game mode', 'Difficulty', 'Session ID', 'IPv4', 'IPv6', 'Starting Server',
    'Stopping server', 'Telemetry', 'NO LOG FILE', 'Player connected',
    'Player disconnected', 'Kicked', 'Unknown command', 'There are',
  ];
  const chat = text.match(/^([^:\[\]]{1,24}):\s+(.+)$/);
  if (chat && !SYSTEM_LINE_PREFIXES.some((p) => text.startsWith(p))) {
    bus.emit(EVENTS.PLAYER_CHAT, { name: chat[1].trim(), text: chat[2].trim() });
  }
  // Mensaje de difusión del operador (/say ...): BDS lo imprime como "[Server] texto"
  const say = text.match(/^\[Server\]\s*(.+)$/i);
  if (say) {
    bus.emit(EVENTS.PLAYER_CHAT, { name: 'Servidor', text: say[1].trim(), broadcast: true });
  }
}

function pushRing(entry) {
  ring.push(entry);
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  bus.emit(EVENTS.LOG_LINE, entry);
  // Archivo diario de consola BDS
  try {
    fsx.appendLine(path.join(DIRS.logsBds, `bds-${new Date().toISOString().slice(0, 10)}.log`), entry.raw);
  } catch { /* logging no crítico */ }
}

function notify(severity, title, body) {
  const { push } = require('./notifications');
  push({ type: 'server', severity, title, body });
}

/** Inicia el proceso BDS. */
function start({ requestedBy = null } = {}) {
  if (!isInstalled()) {
    const where = path.relative(DIRS.root, path.dirname(bdsExecutable())) || 'server';
    throw errors.notFound(
      `Bedrock Dedicated Server no está instalado en la instancia activa (${where}/).`,
      { why: 'No se encontró el ejecutable del servidor oficial en la carpeta de la instancia activa.', fix: 'Descarga e instala la versión desde "Descargar servidor", o activa otra instancia que ya tenga binarios.' },
    );
  }
  // Un Bedrock huérfano (arrancado fuera del panel) no se puede controlar: se cierra primero.
  const orphan = externalPid();
  if (orphan) killExternalSync(orphan);
  if (proc.status === STATUS.RUNNING || proc.status === STATUS.STARTING || proc.status === STATUS.STOPPING) {
    throw errors.conflict('El servidor ya está en marcha o en transición.', { details: { status: proc.status } });
  }
  cancelRecovery();
  // Consistencia: la versión del proceso anterior NO puede colarse en esta
  // ejecución. Mientras no llegue el banner, todas las vistas muestran la
  // versión de la instancia activa (registro), nunca una antigua.
  proc.version = null;

  const exe = path.resolve(bdsExecutable());
  const cwd = path.dirname(exe);
  const isWin = process.platform === 'win32';
  const usingEmulator = !!process.env.MBS_BDS_EXECUTABLE;
  try {
    if (!isWin && !usingEmulator) {
      try { fs.chmodSync(exe, 0o755); } catch { /* en Windows no aplica */ }
    }
    // El emulador de pruebas se ejecuta con el propio runtime de Node
    proc.child = usingEmulator
      ? spawn(process.execPath, [exe], {
        cwd,
        detached: true, // sobrevive al cierre de la ventana/consola que lo lanzó
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      })
      : spawn(exe, [], {
        cwd,
        detached: true, // sobrevive al cierre de la ventana/consola que lo lanzó
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: isWin ? { ...process.env } : { ...process.env, LD_LIBRARY_PATH: '.' },
      });
  } catch (e) {
    setStatus(STATUS.CRASHED, { error: e.message });
    throw errors.internal('No se pudo iniciar el proceso del servidor.', { why: e.message, fix: 'Revisa el Health Check y los logs del panel.' });
  }

  proc.pid = proc.child.pid;
  proc.startedAt = new Date().toISOString();
  proc.stopRequested = false;
  fsx.writeFileAtomic(DIRS.bdsPidFile, String(proc.pid)); // detección de huérfanos y stop-all de emergencia
  setStatus(STATUS.STARTING);

  proc.child.stdout.setEncoding('utf8');
  proc.child.stdout.on('data', (chunk) => {
    stdoutRest += chunk;
    let idx;
    while ((idx = stdoutRest.indexOf('\n')) !== -1) {
      const line = stdoutRest.slice(0, idx);
      stdoutRest = stdoutRest.slice(idx + 1);
      parseLine(line);
    }
    if (stdoutRest.length > 8192) { parseLine(stdoutRest); stdoutRest = ''; }
  });
  proc.child.stderr.setEncoding('utf8');
  proc.child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) parseLine(line);
  });

  proc.child.on('exit', (code, signal) => onExit(code, signal));
  proc.child.on('error', (e) => {
    log.error('Error en el proceso BDS:', e.message);
  });
  proc.child.unref(); // el panel (o el CLI) no necesita mantenerlo referenciado: vive independiente

  // Watchdog: si en 90 s no hay "Server started", sigue esperando pero avisa (puede estar generando mundo)
  clearTimeout(startedWatchdog);
  startedWatchdog = setTimeout(() => {
    if (proc.status === STATUS.STARTING) {
      log.warn('El servidor lleva 90 s iniciando (posible generación de mundo o inicio lento).');
    }
  }, 90000);

  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy || 'sistema', action: 'server.start', target: 'BDS', ip: '' });
  const actor = requestedBy && typeof requestedBy === 'object' && requestedBy.username ? requestedBy.username : (requestedBy || 'sistema');
  log.info(`BDS iniciado (pid ${proc.pid}) por ${actor}`);
  return status();
}

/** Detiene con "stop" limpio; fuerza el kill si no responde. */
function stop({ requestedBy = null, timeoutMs = 20000 } = {}) {
  if (proc.status === STATUS.STOPPED || !proc.child) {
    proc.status = STATUS.STOPPED;
    const ext = externalPid();
    if (ext) {
      killExternalSync(ext);
      return { ok: true, external: true };
    }
    return { ok: true, already: true };
  }
  const target = proc.child;
  setStatus(STATUS.STOPPING);
  proc.stopRequested = true;
  try {
    sendRaw('stop');
  } catch { /* proceso quizá ya muerto */ }

  return new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(target.pid), '/T', '/F'], { windowsHide: true });
        } else {
          target.kill('SIGKILL');
        }
      } catch { /* ya murió */ }
    }, timeoutMs);
    target.once('exit', () => {
      clearTimeout(killTimer);
      resolve({ ok: true });
    });
  });
}

async function restart({ requestedBy = null } = {}) {
  await stop({ requestedBy });
  await new Promise((r) => setTimeout(r, 1200));
  return start({ requestedBy });
}

function sendRaw(text) {
  if (!proc.child || !proc.child.stdin || proc.child.stdin.destroyed) {
    throw errors.conflict('El servidor no está en marcha.', { fix: 'Inicia el servidor antes de enviar comandos.' });
  }
  proc.child.stdin.write(text + '\n');
}

/**
 * Envía un comando Bedrock al stdin del proceso. El texto ya viene saneado
 * y validado por la capa de rutas (allowlist/RBAC).
 */
function sendCommand(cmd) {
  // "stop" escrito en la Consola del panel ES una parada solicitada: sin esta
  // marca, el cierre del proceso se diagnosticaba como CRASH y el auto-recovery
  // volvía a arrancarlo, mostrando "El servidor se cerró inesperadamente".
  if (String(cmd).trim().toLowerCase() === 'stop') proc.stopRequested = true;
  sendRaw(cmd);
  const { append: audit } = require('../audit/audit');
  audit({ user: 'consola', action: 'console.command', target: cmd.slice(0, 120) });
  return { sent: true, command: cmd };
}

/**
 * Traduce códigos de salida (Windows/Unix) y las últimas líneas de consola a
 * UNA razón comprensible de "por qué no arranca". Así el panel responde a
 * "inicié el servidor y se cayó" con la causa real (VC++ faltante, antivirus,
 * puerto ocupado...) en vez de un genérico.
 */
function crashReason(code, tailLines) {
  const map = {
    '-1073741515': 'Falta el paquete Microsoft Visual C++ Redistributable (BDS necesita MSVCP140/VCRUNTIME140). Instálalo desde https://aka.ms/vs/17/release/vc_redist.x64.exe (marcar x64) y vuelve a iniciar.',
    '-1073741701': 'Windows no pudo cargar el ejecutable o sus DLL (0xC000007B): puede ser un zip incompleto o bloqueado. Reinstala la versión del servidor desde el panel.',
    '-1073741819': 'El servidor se cerró por un acceso inválido a memoria (0xC0000005): suele ser un mundo o add-on incompatible. Prueba el Modo Seguro del panel.',
  };
  const reason = map[String(code)];
  if (reason) return reason;
  const joined = (tailLines || []).join(' ');
  if (/vcruntime|msvcp|api-ms-win/i.test(joined)) {
    return 'La consola muestra DLL faltantes (VC++ runtime). Instala https://aka.ms/vs/17/release/vc_redist.x64.exe y vuelve a iniciar.';
  }
  if (/access is denied|permission denied|operational system cannot find/i.test(joined)) {
    return 'Windows bloqueó el ejecutable o una DLL (antivirus o permisos). Desbloquea bedrock_server.exe y revisa la carpeta del antivirus.';
  }
  if (/cannot bind|address already in use|port.*in use/i.test(joined)) {
    return 'El puerto UDP ya está en uso por otra aplicación. Cambia server-port en server.properties o cierra la otra app.';
  }
  if (/out of memory|no se pudo asignar|std::bad_alloc/i.test(joined)) {
    return 'El equipo se quedó sin memoria al arrancar el servidor. Cierra otras aplicaciones.';
  }
  return null;
}

/** Procesa la salida del proceso. */
function onExit(code, signal) {
  clearTimeout(startedWatchdog);
  startedWatchdog = null;
  const wasRequested = proc.stopRequested;
  const pidWas = proc.pid;
  proc.child = null;
  proc.pid = null;
  if (pidWas && readPidValue(DIRS.bdsPidFile) === pidWas) {
    try { fs.unlinkSync(DIRS.bdsPidFile); } catch { /* nada */ }
  }
  const ranMs = proc.startedAt ? Date.now() - new Date(proc.startedAt).getTime() : 0;
  playersOnline.clear();
  proc.startedAt = null;
  stdoutRest = '';

  if (wasRequested) {
    setStatus(STATUS.STOPPED);
    state.patch({ bdsLastExit: null }); // salida solicitada: no hay "caída" que diagnosticar
    notify('info', 'Servidor detenido', 'Bedrock se detuvo correctamente.');
    return;
  }
  // Crash inesperado: diagnosticar CON LA INFORMACIÓN REAL (código + consola)
  const tail = ring.slice(-10).map((l) => l.text).filter(Boolean);
  const reason = crashReason(code, tail);
  state.patch({ bdsLastExit: { at: new Date().toISOString(), code, reason: reason || null, lines: tail.slice(-5) } });
  const cfg = loadPanelConfig().autoRecovery;
  writeCrashBundle(code, signal);
  if (cfg && cfg.enabled) {
    // Si estuvo estable >10 min, reinicia el contador de intentos
    if (ranMs > 10 * 60000) recovery.attempts = 0;
    recovery.attempts += 1;
    if (recovery.attempts <= cfg.maxAttempts) {
      setStatus(STATUS.RECOVERING, { attempts: recovery.attempts, maxAttempts: cfg.maxAttempts });
      notify('error', 'Caída inesperada', `${reason || `BDS terminó (código ${code}).`} Auto-recovery: intento ${recovery.attempts} de ${cfg.maxAttempts} en ${cfg.backoffSeconds} s.`);
      proc.restartPending = setTimeout(() => {
        proc.restartPending = null;
        try {
          start({ requestedBy: 'auto-recovery' });
        } catch (e) {
          setStatus(STATUS.CRASHED);
          notify('error', 'No se pudo recuperar', e.message);
        }
      }, Math.max(5, cfg.backoffSeconds) * 1000);
      return;
    }
    setStatus(STATUS.CRASH_LOOP, { attempts: recovery.attempts });
    notify('error', 'El servidor no arranca tras fallos repetidos', `${reason || `BDS terminó (código ${code}) repetidamente.`} Revisa el diagnóstico de Salud.`);
    return;
  }
  setStatus(STATUS.CRASHED, { code, signal });
  notify('error', 'El servidor se detuvo inesperadamente', `${reason || `Código de salida ${code}.`} Últimas líneas en la Consola. Consulta el diagnóstico.`);
}

const recovery = { attempts: 0 };

function cancelRecovery() {
  if (proc.restartPending) {
    clearTimeout(proc.restartPending);
    proc.restartPending = null;
  }
}

/** Guarda el paquete de crash (cola del log + metadatos) en logs/crashes/. */
function writeCrashBundle(code, signal) {
  try {
    const dir = path.join(DIRS.logsCrashes, new Date().toISOString().replace(/[:.]/g, '-'));
    fsx.ensureDir(dir);
    fsx.writeJsonAtomic(path.join(dir, 'crash.json'), {
      at: new Date().toISOString(),
      exitCode: code,
      signal: signal || null,
      lastLines: ring.slice(-120),
    });
    log.warn(`Paquete de crash guardado en ${dir}`);
  } catch { /* no crítico */ }
}

/* ------------------------- Métricas reales por PID ------------------------- */

function sampleMetricsLinux(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
    const utime = parseInt(stat[13], 10);
    const stime = parseInt(stat[14], 10);
    const rssPages = parseInt(fs.readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1], 10);
    return { cpuTicks: utime + stime, ramBytes: rssPages * 4096 };
  } catch { return null; }
}

function sampleMetricsWindows(pid) {
  return new Promise((resolve) => {
    const ps = spawn('powershell', ['-NoProfile', '-Command',
      `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){"{0}|{1}" -f [math]::Round($p.CPU,2), $p.WorkingSet64} else {"gone"}`],
      { windowsHide: true });
    let out = '';
    ps.stdout.on('data', (d) => { out += d; });
    ps.on('close', () => {
      const s = out.trim();
      if (!s || s === 'gone') return resolve(null);
      const [cpu, ram] = s.split('|');
      resolve({ cpuSeconds: parseFloat(cpu) || 0, ramBytes: parseInt(ram, 10) || 0 });
    });
    ps.on('error', () => resolve(null));
    setTimeout(() => resolve(null), 3000);
  });
}

let lastSample = null; // {at, raw}

async function sampleMetrics() {
  if (proc.status !== STATUS.RUNNING && proc.status !== STATUS.STARTING) return null;
  const pid = proc.pid;
  if (!pid) return null;
  let raw = null;
  if (process.platform === 'win32') {
    raw = await sampleMetricsWindows(pid);
  } else {
    raw = sampleMetricsLinux(pid);
  }
  if (!raw) { lastMetrics = { cpu: null, ram: null, available: false }; return lastMetrics; }
  let cpu = null;
  if (lastSample && lastSample.raw && raw.cpuTicks !== undefined) {
    const dTicks = raw.cpuTicks - lastSample.raw.cpuTicks;
    const dMs = Date.now() - lastSample.at;
    const hz = 100; // CLK_TCK estándar en Linux
    cpu = dTicks / hz * 1000 / dMs * 100;
    cpu = Math.max(0, Math.min(100 * osCpuCount(), cpu));
  } else if (lastSample && lastSample.raw && raw.cpuSeconds !== undefined) {
    const dSec = raw.cpuSeconds - lastSample.raw.cpuSeconds;
    const dSecWall = (Date.now() - lastSample.at) / 1000;
    cpu = dSecWall > 0 ? (dSec / dSecWall) * 100 : null;
    cpu = cpu === null ? null : Math.max(0, Math.min(100 * osCpuCount(), cpu));
  }
  lastSample = { at: Date.now(), raw };
  lastMetrics = {
    cpu: cpu === null || isNaN(cpu) ? null : Math.round(cpu * 10) / 10,
    ram: raw.ramBytes || null,
    ramHuman: raw.ramBytes ? fsx.humanBytes(raw.ramBytes) : null,
    available: true,
    playersOnline: playersOnline.size,
  };
  bus.emit(EVENTS.METRICS, lastMetrics);
  return lastMetrics;
}

function osCpuCount() { return require('os').cpus().length || 1; }

function startMetricsLoop() {
  if (metricsTimer) return;
  metricsTimer = setInterval(async () => {
    const hasSubscribers = bus.listenerCount(EVENTS.METRICS) > 0;
    if (!hasSubscribers && proc.status !== STATUS.RUNNING) return;
    await sampleMetrics();
  }, 5000);
  metricsTimer.unref();
}

function getMetrics() {
  return lastMetrics || { cpu: null, ram: null, available: false, playersOnline: playersOnline.size };
}

function clearRing() { ring.length = 0; }

module.exports = {
  STATUS,
  start, stop, restart, status, sendCommand, sendRaw,
  getRing, clearRing, playersOnline,
  getMetrics, startMetricsLoop, sampleMetrics,
  isInstalled, bdsExecutable,
  resetRuntimeInfo, externalPid, killExternalSync,
};
