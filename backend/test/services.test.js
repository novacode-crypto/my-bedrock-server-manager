/**
 * services.test.js — World Manager, Backup Manager (create/verify/restore/retención),
 * Content Manager (importación real de .mcpack/.mcaddon) y motor de salud.
 */
'use strict';

process.env.MBS_ROOT = require('./helpers').makeTestRoot();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { craftWorld } = require('./helpers');
const zip = require('../src/util/zip');
const worlds = require('../src/services/worlds');
const backups = require('../src/services/backups');
const content = require('../src/services/content');
const health = require('../src/services/health');
const state = require('../src/core/state');
const errors = require('../src/core/errors');

const ROOT = process.env.MBS_ROOT;

/* ------------------------------ Worlds ------------------------------ */

test('worlds: crea borrador con validaciones', async () => {
  const { meta } = worlds.createWorld({ name: 'Mundo Familiar', description: 'El mundo de la familia', gamemode: 'survival', difficulty: 'normal', seed: '' });
  assert.strictEqual(meta.id, 'mundo-familiar');
  assert.strictEqual(meta.generated, false);
  assert.throws(() => worlds.createWorld({ name: 'Mundo Familiar' }), /Ya existe/i);
  assert.throws(() => worlds.createWorld({ name: '../etc' }), /inválido/i);
});

test('worlds: inventario adopta mundos con level.dat y lee level.dat real', () => {
  craftWorld(ROOT, 'mundo-creativo');
  const inv = worlds.inventory();
  const creativo = inv.find((w) => w.id === 'mundo-creativo');
  assert.ok(creativo.generated);
  assert.strictEqual(creativo.levelName, 'mundo-creativo');
  assert.ok(creativo.sizeBytes > 0);
  const borrador = inv.find((w) => w.id === 'mundo-familiar');
  assert.ok(borrador && !borrador.generated);
});

test('worlds: junction server/worlds se crea (symlink en pruebas)', () => {
  const link = worlds.ensureJunction('mundo-creativo');
  assert.ok(fs.existsSync(link));
  assert.ok(fs.existsSync(path.join(link, 'level.dat')));
  // removeLink no toca el mundo real
  worlds.removeLink(link);
  assert.ok(fs.existsSync(path.join(ROOT, 'worlds', 'mundo-creativo', 'level.dat')));
  worlds.ensureJunction('mundo-creativo'); // restaurar para siguientes tests
});

test('worlds: thumbnails SVG determinista + registro de imagen custom', () => {
  const svg1 = worlds.generateThumbSvg('mundo-familiar', 'Mundo Familiar');
  const svg2 = worlds.generateThumbSvg('mundo-familiar', 'Mundo Familiar');
  assert.strictEqual(svg1.toString(), svg2.toString());
  assert.ok(svg1.toString().includes('<svg'));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(20)]);
  const res = worlds.setThumbnail('mundo-familiar', png);
  assert.strictEqual(res.ext, 'png');
  const info = worlds.thumbnailInfo('mundo-familiar');
  assert.ok(info.hasCustom);
  worlds.removeThumbnail('mundo-familiar');
  assert.ok(!worlds.thumbnailInfo('mundo-familiar').hasCustom);
  assert.throws(() => worlds.setThumbnail('mundo-familiar', Buffer.from('no es imagen')), /Formato/);
});

test('worlds: capability check honesto sobre capturas de pantalla', () => {
  const cap = worlds.captureCapability();
  assert.strictEqual(cap.supported, false);
  assert.ok(cap.reason.includes('no ofrece ninguna API oficial'));
  assert.ok(cap.alternatives.length >= 2);
});

test('worlds: clona mundo con copia física completa', async () => {
  const res = await worlds.cloneWorld('mundo-creativo', { newName: 'Mundo Pruebas', copyThumbnail: true, keepSeed: true }, { username: 'admin' });
  assert.strictEqual(res.id, 'mundo-pruebas');
  assert.ok(res.filesCopied > 0);
  assert.ok(fs.existsSync(path.join(ROOT, 'worlds', 'mundo-pruebas', 'level.dat')));
  const meta = worlds.loadMeta('mundo-pruebas');
  assert.strictEqual(meta.clonedFrom, 'mundo-creativo');
  assert.strictEqual(meta.displayName, 'Mundo Pruebas');
});

/* ------------------------------ Backups ------------------------------ */

test('backups: crea, verifica y lista con CRC', async () => {
  const entry = await backups.createBackup({ scope: 'world', worldSlug: 'mundo-creativo', label: 'Manual', requestedBy: { username: 'admin' } });
  assert.ok(entry.file.endsWith('.zip'));
  assert.strictEqual(entry.integrity, 'ok');
  const ver = backups.verifyBackup(entry.id);
  assert.strictEqual(ver.integrity, 'ok');
  assert.ok(ver.files >= 4); // level.dat, levelname.txt, db/*
  const list = backups.listBackups({ world: 'mundo-creativo' });
  assert.ok(list.items.length >= 1);
  assert.ok(list.items[0].exists);
});

test('backups: restauración segura con confirmación y protege estado actual', async () => {
  // Modificar el mundo "actual" y restaurar desde el backup
  const worldDir = path.join(ROOT, 'worlds', 'mundo-creativo');
  fs.writeFileSync(path.join(worldDir, 'db', '000001.log'), Buffer.from('CAMBIADO'));
  const list = backups.listBackups({ world: 'mundo-creativo', label: 'Manual' });
  const target = list.items[0];
  // Rechaza sin confirmación correcta
  await assert.rejects(() => backups.restoreBackup(target.id, { confirmText: 'restaurar' }), /RESTAURAR/);
  const res = await backups.restoreBackup(target.id, { confirmText: 'RESTAURAR', requestedBy: { username: 'admin' } });
  assert.strictEqual(res.restored, 'mundo-creativo');
  assert.strictEqual(fs.readFileSync(path.join(worldDir, 'db', '000001.log')).toString(), 'fake-leveldb-data'.repeat(10));
  // El estado previo quedó protegido con etiqueta Recovery
  const recoveries = backups.listBackups({ world: 'mundo-creativo', label: 'Recovery' });
  assert.ok(recoveries.items.length >= 1);
});

test('backups: retención respeta límite y protege etiquetas críticas', async () => {
  const { savePanelConfig } = require('../src/config');
  savePanelConfig({ backup: { keepPerWorld: 2, protectLabels: ['Before Update', 'Recovery'] } });
  // Crear 3 manuales + 1 Before Update
  for (let i = 0; i < 3; i++) {
    await backups.createBackup({ scope: 'world', worldSlug: 'mundo-pruebas', label: 'Manual' });
  }
  await backups.createBackup({ scope: 'world', worldSlug: 'mundo-pruebas', label: 'Before Update' });
  const { applyRetention } = backups;
  applyRetention();
  const list = backups.listBackups({ world: 'mundo-pruebas' });
  const manuals = list.items.filter((b) => b.label === 'Manual');
  assert.ok(manuals.length <= 2, `esperados ≤2 manuales, hay ${manuals.length}`);
  assert.ok(list.items.filter((b) => b.label === 'Before Update').length === 1);
});

/* ------------------------------ Content ------------------------------ */

function buildMcpack(manifest, extraFiles = {}) {
  const entries = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }];
  for (const [name, data] of Object.entries(extraFiles)) {
    entries.push({ name, data: Buffer.from(data) });
  }
  return zip.createZipBuffer(entries);
}

test('content: importa .mcpack real, analiza manifest y compatibilidad', () => {
  const manifest = {
    format_version: 2,
    header: { name: 'Mi Pack de Prueba', description: 'Comportamiento de ejemplo', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee1', version: [1, 2, 0], min_engine_version: [1, 20, 0] },
    modules: [{ type: 'data', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee2', version: [1, 2, 0] }],
    dependencies: [],
  };
  const buf = buildMcpack(manifest, { 'items/item.json': '{"x":1}' });
  const [meta] = content.importContent(buf, 'mi-pack.mcpack', { username: 'admin' });
  assert.strictEqual(meta.uuid, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee1');
  assert.strictEqual(meta.category, 'behavior-packs');
  assert.ok(meta.filesCopied >= 2); // manifest.json + item.json
  assert.ok(fs.existsSync(path.join(ROOT, 'content', 'behavior-packs', meta.folder, 'manifest.json')));
  // La versión del servidor es desconocida en pruebas → estado honesto
  assert.strictEqual(meta.compatStatus, 'unknown');
});

test('content: .mcaddon con dos packs y dependencia faltante', () => {
  const mk = (uuidA, uuidB) => ({
    format_version: 2,
    header: { name: 'Pack Recurso', description: '', uuid: uuidA, version: [1, 0, 0], min_engine_version: [1, 16, 0] },
    modules: [{ type: 'resources', uuid: uuidA + '2', version: [1, 0, 0] }],
    dependencies: [{ uuid: uuidB, version: [1, 0, 0] }],
  });
  const packA = mk('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeea1', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeb1');
  const packB = {
    format_version: 2,
    header: { name: 'Pack Comportamiento', description: '', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeb1', version: [1, 0, 0], min_engine_version: [1, 16, 0] },
    modules: [{ type: 'data', uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeb2', version: [1, 0, 0] }],
    dependencies: [],
  };
  const buf = zip.createZipBuffer([
    { name: 'pack-recurso/manifest.json', data: Buffer.from(JSON.stringify(packA)) },
    { name: 'pack-comportamiento/manifest.json', data: Buffer.from(JSON.stringify(packB)) },
  ]);
  const imported = content.importContent(buf, 'combo.mcaddon', { username: 'admin' });
  assert.strictEqual(imported.length, 2);
  // El primero se importa antes de conocer al segundo → dependencia faltante
  const recurso = imported.find((m) => m.category === 'resource-packs');
  assert.ok(['missing-dependency', 'compatible'].includes(recurso.compatStatus));
});

test('content: rechaza .jar de Java con explicación', () => {
  assert.throws(
    () => content.importContent(Buffer.from('PK'), 'mods.jar', { username: 'admin' }),
    (e) => e instanceof errors.ApiError && e.message.includes('NO son compatibles'),
  );
});

test('content: instalar en servidor y asociar a mundo (world_*_packs.json reales)', () => {
  const meta = content.listLibrary({ category: 'behavior-packs' })[0];
  content.installToServer(meta.uuid, { username: 'admin' });
  assert.ok(content.isInstalled(meta.uuid));
  assert.ok(fs.existsSync(path.join(ROOT, 'server', 'behavior_packs', meta.folder, 'manifest.json')));
  content.associateToWorld(meta.uuid, 'mundo-creativo', { username: 'admin' });
  const refs = JSON.parse(fs.readFileSync(path.join(ROOT, 'worlds', 'mundo-creativo', 'world_behavior_packs.json'), 'utf8'));
  assert.ok(refs.some((r) => r.pack_id === meta.uuid));
  // desinstalación bloqueada mientras esté asociado
  assert.throws(() => content.uninstallFromServer(meta.uuid), /asociado/i);
  content.dissociateFromWorld(meta.uuid, 'mundo-creativo', { username: 'admin' });
  content.uninstallFromServer(meta.uuid, { username: 'admin' });
  assert.ok(!content.isInstalled(meta.uuid));
});

/* ------------------------------ Health ------------------------------ */

test('health: corre comprobaciones reales con puntuación explicable', async () => {
  const result = await health.runHealthChecks();
  assert.ok(result.checks.length >= 10);
  assert.ok(result.score >= 0 && result.score <= 100);
  const ids = result.checks.map((c) => c.id);
  assert.ok(ids.includes('bds-installed'));
  assert.ok(ids.includes('world'));
  assert.ok(ids.includes('disk') || ids.includes('lan'));
  // Cada fallo/aviso explica cómo solucionar
  for (const c of result.checks) {
    if (c.status === 'fail' || c.status === 'warn') {
      assert.ok(c.fix, `la comprobación ${c.id} debe explicar la solución`);
    }
  }
});
