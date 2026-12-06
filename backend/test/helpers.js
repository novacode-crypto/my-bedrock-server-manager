/**
 * helpers.js — Utilidades compartidas por las pruebas:
 * entornos aislados (MBS_ROOT temporal), level.dat sintético y backups de prueba.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Crea un entorno de prueba aislado: copia de código + raíz de datos nueva. */
function makeTestRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbs-test-'));
  // Simular instalación mínima
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'worlds'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'server.properties'),
    'server-name=Test Server\ngamemode=survival\ndifficulty=normal\nallow-list=true\nserver-port=19132\nlevel-name=world\n');
  fs.writeFileSync(path.join(dir, 'server', 'permissions.json'), '[]');
  fs.writeFileSync(path.join(dir, 'server', 'allowlist.json'), '[]');
  return dir;
}

/** Construye un level.dat sintético (NBT little-endian válido) para pruebas. */
function craftLevelDat({ levelName = 'Mundo de prueba', gamemode = 0, difficulty = 2 } = {}) {
  const le = (n) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    return b;
  };
  const str = (s) => {
    const b = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(2);
    len.writeInt16LE(b.length);
    return Buffer.concat([len, b]);
  };
  const strTag = (name, value) => Buffer.concat([Buffer.from([8]), str(name), str(value)]);
  const intTag = (name, value) => Buffer.concat([Buffer.from([3]), str(name), le(value)]);
  const longTag = (name, value) => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(value));
    return Buffer.concat([Buffer.from([4]), str(name), b]);
  };
  const compound = Buffer.concat([
    strTag('LevelName', levelName),
    intTag('Gamemode', gamemode),
    intTag('Difficulty', difficulty),
    longTag('RandomSeed', 1234567890),
    longTag('LastPlayed', Date.now()),
    intTag('SpawnX', 0),
    intTag('SpawnY', 64),
    intTag('SpawnZ', 0),
    Buffer.from([0]), // fin del compound
  ]);
  const headerName = Buffer.alloc(2); // nombre raíz vacío
  headerName.writeInt16LE(0);
  const nbt = Buffer.concat([Buffer.from([10]), headerName, compound]);
  return Buffer.concat([le(10), le(nbt.length), nbt]);
}

/** Crea un mundo de prueba "generado" con level.dat + levelname.txt + db. */
function craftWorld(rootDir, slug) {
  const dir = path.join(rootDir, 'worlds', slug);
  fs.mkdirSync(path.join(dir, 'db'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'level.dat'), craftLevelDat({ levelName: slug }));
  fs.writeFileSync(path.join(dir, 'levelname.txt'), slug);
  fs.writeFileSync(path.join(dir, 'db', '000001.log'), Buffer.from('fake-leveldb-data'.repeat(10)));
  fs.writeFileSync(path.join(dir, 'db', 'CURRENT'), Buffer.from('MANIFEST-000001'));
  return dir;
}

module.exports = { makeTestRoot, craftLevelDat, craftWorld };
