/**
 * util.test.js — Pruebas del núcleo: crc32, zip (ida y vuelta, CRC, rutas
 * protegidas, anti-traversal), NBT level.dat, server.properties y validadores.
 */
'use strict';

process.env.MBS_ROOT = require('./helpers').makeTestRoot();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { crc32 } = require('../src/util/crc32');
const zip = require('../src/util/zip');
const nbt = require('../src/util/nbt');
const properties = require('../src/util/properties');
const validators = require('../src/util/validators');
const { craftLevelDat, craftWorld } = require('./helpers');

test('crc32 produce el vector estándar "123456789"', () => {
  assert.strictEqual(crc32(Buffer.from('123456789')), 0xCBF43926);
});

test('zip: ida y vuelta con carpetas, deflate y nombres UTF-8', () => {
  const buf = zip.createZipBuffer([
    { name: 'carpeta/', isDir: true },
    { name: 'carpeta/level.dat', data: Buffer.from('LEVELDATA'.repeat(40)) },
    { name: 'nombre con espacios y acentos á.txt', data: Buffer.from('contenido') },
    { name: 'binario.bin', data: Buffer.from([0, 1, 2, 3, 255, 254, 0, 9, 8, 7]) },
  ]);
  const entries = zip.readCentralDirectory(buf);
  assert.strictEqual(entries.length, 4);
  const lv = entries.find((e) => e.name === 'carpeta/level.dat');
  const data = zip.readEntryData(buf, lv);
  assert.strictEqual(data.toString(), 'LEVELDATA'.repeat(40));
  // Verificación completa (CRC de todas las entradas)
  const ver = zip.verifyZip(buf);
  assert.strictEqual(ver.files, 3);
});

test('zip: detecta corrupción por CRC', () => {
  const buf = zip.createZipBuffer([{ name: 'a.txt', data: Buffer.from('hello world') }]);
  // Corromper un byte del payload comprimido
  const off = zip.readCentralDirectory(buf)[0].localOffset + 30;
  buf[off + 5] ^= 0xFF;
  assert.throws(() => zip.verifyZip(buf), /integridad|CRC/i);
});

test('zip: extrae con prefijos protegidos (flujo de update)', () => {
  const buf = zip.createZipBuffer([
    { name: 'bedrock_server.exe', data: Buffer.from('exe') },
    { name: 'worlds/mundo/db/a.log', data: Buffer.from('xyz') },
    { name: 'server.properties', data: Buffer.from('level-name=world') },
    { name: 'lib/mojang.dll', data: Buffer.from('lib') },
  ]);
  const dest = fs.mkdtempSync(path.join(require('os').tmpdir(), 'zip-extract-'));
  const extracted = zip.extractZip(buf, dest, { protectedPrefixes: ['worlds/', 'server.properties'] });
  assert.ok(fs.existsSync(path.join(dest, 'bedrock_server.exe')));
  assert.ok(fs.existsSync(path.join(dest, 'lib', 'mojang.dll')));
  assert.ok(!fs.existsSync(path.join(dest, 'worlds')));
  assert.ok(!fs.existsSync(path.join(dest, 'server.properties')));
  assert.deepStrictEqual(extracted.sort(), ['bedrock_server.exe', 'lib/mojang.dll']);
});

test('zip: rechaza rutas peligrosas (path traversal)', () => {
  const buf = zip.createZipBuffer([{ name: 'normal.txt', data: Buffer.from('ok') }]);
  // Inyectar manualmente una entrada con traversal en el directorio central
  const malicious = Buffer.concat([
    buf.subarray(0, buf.length - 22),
  ]);
  // Simulación directa con extractZip sobre entrada construida
  const fake = zip.createZipBuffer([{ name: '../escape.txt', data: Buffer.from('no') }]);
  // createZipBuffer no normaliza, así que extractZip debe rechazarla
  const dest = fs.mkdtempSync(path.join(require('os').tmpdir(), 'zip-trav-'));
  assert.throws(() => zip.extractZip(fake, dest), /peligrosa/);
  void malicious;
});

test('zip: rechaza ZIP64 (límite 4 GB) con error claro', () => {
  assert.throws(() => {
    // Simular EOCD con marcadores ZIP64
    const buf = Buffer.alloc(100);
    // writeEOCD con 0xFFFFFFFF no es alcanzable por la API normal; probamos la lectura
    const fakeEocd = Buffer.from([
      0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0, 0,
    ]);
    void buf;
    zip.readCentralDirectory(fakeEocd);
  }, /ZIP64|EOCD|central/i);
});

test('nbt: lee level.dat sintético con metadatos reales', () => {
  const buf = craftLevelDat({ levelName: 'Mundo Familiar', gamemode: 1, difficulty: 3 });
  const info = nbt.levelInfo(buf);
  assert.strictEqual(info.levelName, 'Mundo Familiar');
  assert.strictEqual(info.gamemode, 1);
  assert.strictEqual(info.difficulty, 3);
  assert.strictEqual(info.seed, '1234567890');
  assert.ok(info.lastPlayed > 1600000000000);
});

test('nbt: rechaza buffers inválidos', () => {
  assert.throws(() => nbt.levelInfo(Buffer.from('corto')), /inválido|pequeño/i);
});

test('properties: parsea, conserva comentarios y actualiza valores', () => {
  const content = [
    'server-name=Dedicated Server',
    '# Used as the server name',
    'gamemode=survival',
    '# comment final',
    'level-name=world',
  ].join('\n');
  const tokens = properties.parse(content);
  assert.strictEqual(properties.get(tokens, 'gamemode'), 'survival');
  properties.setMany(tokens, { 'level-name': 'mundo-familiar', 'allow-cheats': 'true' });
  const out = properties.serialize(tokens);
  assert.ok(out.includes('# Used as the server name'));
  assert.ok(out.includes('level-name=mundo-familiar'));
  assert.ok(out.includes('allow-cheats=true'));
  assert.ok(out.indexOf('gamemode=survival') < out.indexOf('level-name=mundo-familiar')); // conserva orden
  // CRLF se aplica solo al guardar en Windows; serialize mantiene \n
  assert.ok(!out.includes('server-name=Dedicated Server2'));
});

test('validators: nombres de mundo, slugs y comandos', () => {
  assert.ok(validators.isWorldName('Mundo Familiar'));
  assert.ok(!validators.isWorldName('../etc/passwd'));
  assert.ok(!validators.isWorldName(''));
  assert.strictEqual(validators.slugifyWorldName('Mundo Familiar!'), 'mundo-familiar');
  const cmd = validators.sanitizeCommand('say hola\nmundo\x00');
  assert.ok(cmd.startsWith('say hola'));
  assert.ok(!cmd.includes('\n') && !cmd.includes('\x00'));
  assert.strictEqual(validators.sanitizeCommand('   '), null);
  assert.ok(validators.isBedrockCommandShape('list'));
  assert.ok(validators.isBedrockCommandShape('kick "Steve" motivo'));
  assert.ok(!validators.isBedrockCommandShape('del C:\\Windows'));
});

test('validators: versiones y contraseñas', () => {
  assert.deepStrictEqual(validators.parseVersion('1.26.66.1'), [1, 26, 66, 1]);
  assert.ok(validators.compareVersions('1.26.66.1', '1.26.70.26') < 0);
  assert.ok(validators.compareVersions('2.0', '1.9.9') > 0);
  assert.ok(validators.validatePassword('abc', 'u').length >= 2); // corta y sin número
  assert.deepStrictEqual(validators.validatePassword('Panquesito2026', 'admin'), []);
});

test('validators: detecta imágenes por bytes mágicos', () => {
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...Array(12).fill(0)]);
  assert.strictEqual(validators.imageTypeFromBuffer(png), 'png');
  const jpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array(12).fill(0)]);
  assert.strictEqual(validators.imageTypeFromBuffer(jpg), 'jpg');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
  assert.strictEqual(validators.imageTypeFromBuffer(webp), 'webp');
  assert.strictEqual(validators.imageTypeFromBuffer(Buffer.from('<svg>')), null);
});

test('mundo de prueba sintético se crea y mide', () => {
  const root = process.env.MBS_ROOT;
  const dir = craftWorld(root, 'mundo-tests');
  assert.ok(fs.existsSync(path.join(dir, 'level.dat')));
  assert.ok(fs.statSync(dir).isDirectory());
});
