/**
 * instances.test.js — Servidores múltiples (nivel mínimo): registro semilla,
 * versión de cliente derivada, creación de instancia desde un zip verificado,
 * activación con servidor detenido/en marcha, puertos únicos y eliminación.
 * Contra el emulador determinista de BDS (igual que bds.test.js).
 */
'use strict';

const { makeTestRoot } = require('./helpers');
process.env.MBS_ROOT = makeTestRoot();
process.env.MBS_BDS_EXECUTABLE = require('path').join(__dirname, 'fixtures', 'emulator-bds.js');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = process.env.MBS_ROOT;
const { DIRS } = require('../src/config');
const zip = require('../src/util/zip');
const instances = require('../src/services/instances');
const state = require('../src/core/state');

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

function fakeOfficialZip(version) {
  return zip.createZipBuffer([
    { name: 'bedrock_server', data: Buffer.from('#!/bin/sh\necho emulador\n') },
    { name: 'bedrock_server.exe', data: Buffer.from('MZ-fake-exe') },
    { name: 'server.properties', data: Buffer.from(`server-name=Fake\nserver-port=19132\nserver-portv6=19133\nlevel-name=world\n`) },
    { name: 'release-notes.txt', data: Buffer.from(`Bedrock Dedicated Server ${version}`) },
  ]);
}

/** Sustituye la red por un "espejo" local determinista. */
function stubNetwork(version) {
  const versions = require('../src/services/versions');
  const updates = require('../src/services/updates');
  fs.mkdirSync(DIRS.downloads, { recursive: true });
  const origDetail = versions.getVersionDetail;
  const origDownload = updates.downloadOfficialZip;
  versions.getVersionDetail = async () => ({
    version, channel: 'release', fullBuild: `${version}.1`,
    clientVersion: instances.clientVersionFor(`${version}.1`),
    url: 'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-x.zip',
    sha256: null, sizeBytes: 10, available: true, source: 'stub',
  });
  updates.downloadOfficialZip = async (v) => {
    const dest = path.join(DIRS.downloads, `bedrock-server-${v}.zip`);
    fs.writeFileSync(dest, fakeOfficialZip(v));
    return dest;
  };
  return () => { versions.getVersionDetail = origDetail; updates.downloadOfficialZip = origDownload; };
}

test('instancias: registro semilla con la Principal y versión de cliente derivada', () => {
  const list = instances.list();
  assert.strictEqual(list.activeId, 'principal');
  assert.strictEqual(list.instances.length, 1);
  assert.strictEqual(list.instances[0].name, 'Principal');
  assert.strictEqual(list.instances[0].port, 19132);
  assert.strictEqual(instances.clientVersionFor('1.26.66.1'), '1.26.66');
  assert.strictEqual(instances.clientVersionFor('1.21.62.01'), '1.21.62');
  assert.strictEqual(instances.clientVersionFor('1.27.0-preview.20'), '1.27.0-preview.20');
});

test('instancias: crea una instancia nueva con puertos propios y mundo nuevo', async () => {
  // La Principal ya tiene servidor instalado (como en producción tras instalar BDS)
  fs.writeFileSync(path.join(ROOT, 'server', 'bedrock_server'), 'MZ-fake-exe');
  const restore = stubNetwork('1.21.62');
  try {
    const res = await instances.create({ name: 'Amigos Celulares Viejos', version: '1.21.62', requestedBy: 'test' });
    assert.strictEqual(res.instances.length, 2);
    const inst = res.instances.find((i) => i.id === 'amigos-celulares-viejos');
    assert.ok(inst, 'la instancia quedó registrada');
    assert.strictEqual(inst.version, '1.21.62.1');
    assert.strictEqual(inst.clientVersion, '1.21.62');
    assert.strictEqual(inst.port, 19134, 'primer par libre tras 19132/19133');
    assert.strictEqual(inst.portv6, 19135);
    assert.strictEqual(inst.active, false);
    // Carpeta con ejecutable y propiedades parchadas
    const dir = path.join(ROOT, 'servers', 'amigos-celulares-viejos');
    assert.ok(fs.existsSync(path.join(dir, 'bedrock_server')));
    const props = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
    assert.match(props, /^server-port=19134$/m);
    assert.match(props, /^server-portv6=19135$/m);
    // La activa sigue siendo la Principal
    assert.strictEqual(res.activeId, 'principal');
  } finally { restore(); }
});

test('instancias: no permite crear dos con el mismo nombre', async () => {
  const restore = stubNetwork('1.21.62');
  try {
    await assert.rejects(
      () => instances.create({ name: 'Amigos Celulares Viejos', version: '1.21.62' }),
      (e) => /Ya existe una instancia/i.test(e.message),
    );
  } finally { restore(); }
});

test('instancias: no activa con el servidor en marcha; al detener, sí cambia', async () => {
  const bds = require('../src/services/bds');
  try {
    // Arranca el emulador en la Principal
    bds.start({ requestedBy: 'test' });
    await waitFor(() => bds.status().status === 'running', 8000);
    assert.strictEqual(bds.status().version, '1.26.66.1');
    assert.strictEqual(state.get().bdsVersion, '1.26.66.1');

    await assert.rejects(
      async () => instances.activate('amigos-celulares-viejos', { requestedBy: 'test' }),
      (e) => /No se puede cambiar de instancia/i.test(e.message),
    );

    // Detener y activar la otra instancia
    await bds.stop({ requestedBy: 'test' });
    await waitFor(() => bds.status().status === 'stopped', 8000);
    const res = instances.activate('amigos-celulares-viejos', { requestedBy: 'test' });
    assert.strictEqual(res.activeId, 'amigos-celulares-viejos');
    // El panel completo apunta a la carpeta de la instancia
    assert.strictEqual(DIRS.server, path.join(ROOT, 'servers', 'amigos-celulares-viejos'));
    assert.strictEqual(bds.isInstalled(), true);
    // La versión mostrada pasa a la de la instancia recién activada
    assert.strictEqual(state.get().bdsVersion, '1.21.62.1');

    // El banner del emulador (1.26.66.1) queda asociado a la instancia ACTIVA
    bds.start({ requestedBy: 'test' });
    await waitFor(() => bds.status().status === 'running', 8000);
    assert.strictEqual(state.get().bdsVersion, '1.26.66.1');
    const list = instances.list();
    const inst = list.instances.find((i) => i.id === 'amigos-celulares-viejos');
    assert.strictEqual(inst.version, '1.26.66.1');
    assert.strictEqual(inst.clientVersion, '1.26.66');
  } finally {
    try { await bds.stop({ requestedBy: 'test' }); } catch { /* ya detenido */ }
    await waitFor(() => bds.status().status === 'stopped', 8000);
  }
});

test('instancias: la Principal no se borra, la activa se cambia sola y las demás sí', async () => {
  assert.throws(() => instances.remove('principal'), (e) => /no se puede eliminar/i.test(e.message));
  // La ACTIVA ahora SÍ se puede borrar: el panel cambia solo a otra instancia
  // con servidor instalado antes de eliminar su carpeta.
  const res = instances.remove('amigos-celulares-viejos', { requestedBy: 'test' });
  assert.strictEqual(res.activeId, 'principal'); // cayó a la Principal (la otra disponible)
  assert.strictEqual(res.instances.length, 1);
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'servers', 'amigos-celulares-viejos')), false);
  // Y el Directorio del panel apunta a la carpeta de la instancia que quedó activa
  assert.strictEqual(DIRS.server, path.join(ROOT, 'server'));
});
