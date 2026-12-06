/**
 * bds.test.js — Ciclo de vida del proceso BDS contra el emulador determinista:
 * arranque, banner de versión, "Server started", eventos de jugadores,
 * envío de comandos por stdin y parada limpia.
 */
'use strict';

const { makeTestRoot } = require('./helpers');
process.env.MBS_ROOT = makeTestRoot();
process.env.MBS_BDS_EXECUTABLE = require('path').join(__dirname, 'fixtures', 'emulator-bds.js');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const bds = require('../src/services/bds');
const state = require('../src/core/state');
const players = require('../src/services/players');
const { bus, EVENTS } = require('../src/core/events');

const ROOT = process.env.MBS_ROOT;

function waitFor(predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      try {
        if (predicate()) { clearInterval(timer); resolve(true); }
      } catch (e) { clearInterval(timer); reject(e); }
      if (Date.now() - t0 > timeoutMs) { clearInterval(timer); reject(new Error('Tiempo de espera agotado')); }
    }, 100);
  });
}

test('bds: rechaza arrancar sin instalación', () => {
  // El emulador cuenta como instalación; sin él debe rechazarse con explicación
  const saved = process.env.MBS_BDS_EXECUTABLE;
  delete process.env.MBS_BDS_EXECUTABLE;
  try {
    assert.throws(() => bds.start({}), (e) => e.message.includes('no está instalado'));
    assert.strictEqual(bds.status().installed, false);
  } finally {
    process.env.MBS_BDS_EXECUTABLE = saved;
  }
});

test('bds: ciclo completo contra emulador (banner, jugadores, comandos, stop)', async () => {
  // Instalación mínima con el emulador como "ejecutable"
  fs.mkdirSync(path.join(ROOT, 'server'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'server', 'server.properties'), 'level-name=mundo-pruebas\nallow-list=true\n');
  fs.writeFileSync(path.join(ROOT, 'server', 'permissions.json'), '[]');
  fs.writeFileSync(path.join(ROOT, 'server', 'allowlist.json'), '[]');

  const joined = new Promise((resolve) => bus.once(EVENTS.PLAYER_JOIN, resolve));
  const started = bds.start({ requestedBy: { username: 'admin' } });
  assert.ok(started.pid);
  assert.strictEqual(started.status, 'starting');

  await waitFor(() => bds.status().status === 'running', 8000);
  assert.strictEqual(bds.status().status, 'running');
  assert.strictEqual(bds.status().version, '1.26.66.1');
  assert.strictEqual(state.get().bdsVersion, '1.26.66.1');

  // Jugadores simulados (el emulador conecta a Steve y Alex tras arrancar)
  const joinEv = await joined;
  assert.strictEqual(joinEv.name, 'Steve');
  await waitFor(() => bds.status().playersOnline === 2, 6000);
  assert.strictEqual(players.online().length, 2);

  // Historial de consola con timestamps y niveles
  const ring = bds.getRing(500);
  assert.ok(ring.some((l) => l.text.includes('Server started')));
  assert.ok(ring.every((l) => l.ts && l.level));

  // Historial de jugadores persistido
  await waitFor(() => Object.keys(fs.existsSync(path.join(ROOT, 'data', 'players', 'known.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players', 'known.json'), 'utf8')) : {}).length >= 2, 5000);
  const known = players.knownPlayers({});
  assert.ok(known.some((p) => p.name === 'Steve' && p.xuid === '12345678901234567'));

  // Parada limpia
  const stopRes = await bds.stop({ requestedBy: { username: 'admin' } });
  assert.strictEqual(stopRes.ok, true);
  await waitFor(() => bds.status().status === 'stopped', 6000);
  assert.strictEqual(bds.status().playersOnline, 0);
});

test('bds: detecta crash y arranca auto-recovery con límite', async () => {
  // Configuración agresiva para acelerar la prueba
  const { savePanelConfig } = require('../src/config');
  savePanelConfig({ autoRecovery: { enabled: true, maxAttempts: 2, backoffSeconds: 1 } });

  bds.start({ requestedBy: { username: 'admin' } });
  await waitFor(() => bds.status().status === 'running', 8000);

  // Provocar crash #1 → recovering → running
  bds.sendCommand('#test:crash');
  await waitFor(() => ['recovering', 'running', 'crashed'].includes(bds.status().status), 8000);
  await waitFor(() => bds.status().status === 'running', 15000);

  // Crash #2 → recovering → running; crash #3 → crash_loop (límite alcanzado)
  bds.sendCommand('#test:crash');
  await waitFor(() => bds.status().status === 'running', 20000);
  bds.sendCommand('#test:crash');
  await waitFor(() => bds.status().status === 'crash_loop', 20000);
  assert.strictEqual(bds.status().status, 'crash_loop');

  // Paquete de crash guardado con diagnóstico
  const crashDir = path.join(ROOT, 'logs', 'crashes');
  assert.ok(fs.existsSync(crashDir));
  const crashes = fs.readdirSync(crashDir);
  assert.ok(crashes.length >= 1);
  const meta = JSON.parse(fs.readFileSync(path.join(crashDir, crashes[0], 'crash.json'), 'utf8'));
  assert.strictEqual(meta.exitCode, 1);
  assert.ok(meta.lastLines.length > 0);
});

test('players: kick y ban del panel con registro', async () => {
  const { savePanelConfig } = require('../src/config');
  savePanelConfig({ autoRecovery: { enabled: false, maxAttempts: 1, backoffSeconds: 30 } });

  bds.start({ requestedBy: { username: 'admin' } });
  await waitFor(() => bds.status().status === 'running', 8000);
  await waitFor(() => bds.status().playersOnline === 2, 8000); // Steve y Alex auto-conectados
  bds.sendCommand('#test:join Notch 99999999999999999');
  await waitFor(() => bds.status().playersOnline === 3, 5000);

  const res = players.kick('Notch', 'Comportamiento inapropiado', { username: 'admin' });
  assert.strictEqual(res.sent, true);
  await waitFor(() => bds.status().playersOnline === 2, 5000);

  const ban = players.ban({ xuid: '99999999999999999', name: 'Notch', reason: 'Griefer' }, { username: 'admin' });
  assert.strictEqual(ban.xuid, '99999999999999999');
  assert.throws(() => players.ban({ xuid: '99999999999999999' }, { username: 'admin' }), /ya está bloqueado/);
  players.unban('99999999999999999', { username: 'admin' });
  assert.strictEqual(players.bans().filter((b) => b.active).length, 0);

  await bds.stop({});
});
