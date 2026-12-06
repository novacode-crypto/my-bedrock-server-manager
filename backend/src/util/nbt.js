/**
 * nbt.js — Lector NBT little-endian (formato de level.dat de Bedrock).
 * Lee únicamente (no escribe) para extraer metadatos de mundos de forma segura.
 * Estructura level.dat: [int32 LE versión formato][int32 LE longitud][NBT LE]
 */
'use strict';

const TAG = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12,
};

function readNbt(buf, pos) {
  const tagId = buf.readUInt8(pos); pos += 1;
  if (tagId === TAG.END) throw new Error('NBT: tag END inesperado como raíz');
  let nameLen = buf.readInt16LE(pos); pos += 2;
  const name = buf.toString('utf8', pos, pos + nameLen); pos += nameLen;
  const { value, pos: next } = readPayload(buf, pos, tagId);
  return { name, tagId, value, pos: next };
}

function readPayload(buf, pos, tagId) {
  switch (tagId) {
    case TAG.BYTE: return { value: buf.readInt8(pos), pos: pos + 1 };
    case TAG.SHORT: return { value: buf.readInt16LE(pos), pos: pos + 2 };
    case TAG.INT: return { value: buf.readInt32LE(pos), pos: pos + 4 };
    case TAG.LONG: {
      const v = buf.readBigInt64LE(pos);
      return { value: v.toString(), pos: pos + 8 };
    }
    case TAG.FLOAT: return { value: buf.readFloatLE(pos), pos: pos + 4 };
    case TAG.DOUBLE: return { value: buf.readDoubleLE(pos), pos: pos + 8 };
    case TAG.BYTE_ARRAY: {
      const len = buf.readInt32LE(pos); pos += 4;
      if (len < 0 || len > buf.length) throw new Error('NBT: ByteArray inválido');
      return { value: buf.subarray(pos, pos + len), pos: pos + len };
    }
    case TAG.STRING: {
      const len = buf.readInt16LE(pos); pos += 2;
      if (len < 0) throw new Error('NBT: String inválido');
      return { value: buf.toString('utf8', pos, pos + len), pos: pos + len };
    }
    case TAG.LIST: {
      const itemType = buf.readUInt8(pos); pos += 1;
      const count = buf.readInt32LE(pos); pos += 4;
      if (count < 0 || count > 10_000_000) throw new Error('NBT: List inválido');
      const items = [];
      let p = pos;
      for (let i = 0; i < count; i++) {
        const r = readPayload(buf, p, itemType);
        items.push(r.value);
        p = r.pos;
      }
      return { value: items, pos: p };
    }
    case TAG.COMPOUND: {
      const obj = {};
      let p = pos;
      for (;;) {
        const t = buf.readUInt8(p);
        if (t === TAG.END) { p += 1; break; }
        const nameLen = buf.readInt16LE(p + 1); p += 3;
        const name = buf.toString('utf8', p, p + nameLen); p += nameLen;
        const r = readPayload(buf, p, t);
        obj[name] = r.value;
        p = r.pos;
      }
      return { value: obj, pos: p };
    }
    case TAG.INT_ARRAY: {
      const len = buf.readInt32LE(pos); pos += 4;
      if (len < 0 || len * 4 > buf.length) throw new Error('NBT: IntArray inválido');
      const out = new Array(len);
      for (let i = 0; i < len; i++) out[i] = buf.readInt32LE(pos + i * 4);
      return { value: out, pos: pos + len * 4 };
    }
    case TAG.LONG_ARRAY: {
      const len = buf.readInt32LE(pos); pos += 4;
      if (len < 0 || len * 8 > buf.length) throw new Error('NBT: LongArray inválido');
      const out = new Array(len);
      for (let i = 0; i < len; i++) out[i] = buf.readBigInt64LE(pos + i * 8).toString();
      return { value: out, pos: pos + len * 8 };
    }
    default:
      throw new Error(`NBT: tipo desconocido ${tagId}`);
  }
}

/** Lee level.dat completo. Devuelve objeto con root y búsqueda plana de claves. */
function readLevelDat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw new Error('level.dat inválido: demasiado pequeño');
  }
  const formatVersion = buffer.readInt32LE(0);
  const length = buffer.readInt32LE(4);
  const end = 8 + length;
  if (length <= 0 || end > buffer.length) throw new Error('level.dat inválido: longitud fuera de rango');
  const { name, value } = readNbt(buffer, 8);
  return { formatVersion, root: { name, value } };
}

/** Busca recursivamente una clave dentro de compounds (primera aparición). */
function findValue(obj, key, maxDepth = 12) {
  if (maxDepth <= 0 || obj === null || typeof obj !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Buffer.isBuffer(v)) {
      const found = findValue(v, key, maxDepth - 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Extrae metadatos útiles de un level.dat de Bedrock. */
function levelInfo(buffer) {
  const parsed = readLevelDat(buffer);
  const v = parsed.root.value;
  return {
    levelName: findValue(v, 'LevelName'),
    lastPlayed: findValue(v, 'LastPlayed'),
    gamemode: findValue(v, 'Gamemode'),
    difficulty: findValue(v, 'Difficulty'),
    seed: findValue(v, 'RandomSeed'),
    spawnX: findValue(v, 'SpawnX'),
    spawnY: findValue(v, 'SpawnY'),
    spawnZ: findValue(v, 'SpawnZ'),
  };
}

module.exports = { readLevelDat, levelInfo, findValue };
