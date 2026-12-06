/**
 * zip.js — Lectura y escritura de archivos ZIP nativa (sin dependencias).
 * Soporta: deflate (método 8) y store (método 0), UTF-8 en nombres, verificación
 * CRC32 al extraer, rutas protegidas al actualizar, y rechazo explícito de ZIP64.
 * Usado por: backups, importador .mcaddon/.mcpack, actualizador, instalador.
 */
'use strict';

const zlib = require('zlib');
const path = require('path');
const fs = require('fs');
const { crc32 } = require('./crc32');

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_U32 = 0xFFFFFFFF;

function dosTime(date) {
  const d = date instanceof Date ? date : new Date();
  const time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1F);
  const day = (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0x0F) << 5) | (d.getDate() & 0x1F);
  return { time, date: day };
}

/**
 * Lee el directorio central de un buffer ZIP.
 * Devuelve lista de entradas: {name, isDir, method, crc, compressedSize, size, localOffset}
 * Lanza Error si el zip está corrupto o usa ZIP64.
 */
function readCentralDirectory(buf) {
  // Buscar EOCD desde el final (comentario máximo 65535)
  const minEocd = Math.max(0, buf.length - 22 - 65535);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP inválido: no se encontró el final del directorio central');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === MAX_U32 || cdSize === MAX_U32 || totalEntries === 0xFFFF) {
    throw new Error('ZIP64 no soportado: el archivo excede los límites de 4 GB');
  }
  if (cdOffset + cdSize > buf.length) throw new Error('ZIP corrupto: directorio central fuera de rango');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CDH_SIG) {
      throw new Error('ZIP corrupto: entrada del directorio central inválida');
    }
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const flags = buf.readUInt16LE(p + 8);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (size === MAX_U32 || compressedSize === MAX_U32 || localOffset === MAX_U32) {
      throw new Error('ZIP64 no soportado: entrada excede los límites de 4 GB');
    }
    entries.push({ name, isDir: name.endsWith('/') || (flags & 0x10) !== 0, method, crc, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Lee y descomprime una entrada concreta; verifica CRC32. */
function readEntryData(buf, entry) {
  const off = entry.localOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== LFH_SIG) {
    throw new Error(`ZIP corrupto: cabecera local inválida en "${entry.name}"`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new Error(`ZIP corrupto: datos truncados en "${entry.name}"`);
  const compressed = buf.subarray(dataStart, dataEnd);
  let data;
  if (entry.method === 0) data = Buffer.from(compressed);
  else if (entry.method === 8) data = zlib.inflateRawSync(compressed);
  else throw new Error(`ZIP: método de compresión ${entry.method} no soportado en "${entry.name}"`);
  if (data.length !== entry.size) {
    throw new Error(`ZIP: tamaño inesperado en "${entry.name}" (${data.length} != ${entry.size})`);
  }
  const actualCrc = crc32(data);
  if (actualCrc !== entry.crc) {
    throw new Error(`ZIP: integridad fallida (CRC) en "${entry.name}"`);
  }
  return data;
}

/**
 * Extrae un ZIP a una carpeta destino.
 * opts.protectedPrefixes: array de prefijos relativos (ej. ['worlds/', 'server.properties']) a omitir.
 * opts.onEntry(name, total): progreso.
 * opts.stripFirstSegment: elimina el primer segmento de ruta si todas las entradas lo comparten.
 * Devuelve lista de rutas relativas extraídas (post-strip).
 */
function extractZip(buf, destDir, opts = {}) {
  const entries = readCentralDirectory(buf);
  const protectedPrefixes = (opts.protectedPrefixes || []).map((p) => p.toLowerCase());
  const extracted = [];
  // Detectar carpeta raíz común
  let strip = opts.stripFirstSegment === true;
  if (strip) {
    const roots = new Set(entries.filter((e) => !e.isDir).map((e) => e.name.split('/')[0]));
    if (roots.size === 1 && entries.length > 1) strip = true;
    else strip = false;
  }
  let done = 0;
  for (const entry of entries) {
    done++;
    let rel = entry.name.replace(/\\/g, '/');
    if (strip) rel = rel.split('/').slice(1).join('/');
    if (!rel) continue;
    if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.includes('..') || rel.includes('\0')) {
      throw new Error(`ZIP: ruta peligrosa rechazada "${entry.name}"`);
    }
    const lower = rel.toLowerCase();
    if (protectedPrefixes.some((pre) => lower === pre || lower.startsWith(pre))) continue;
    const target = path.resolve(destDir, rel);
    if (!target.startsWith(path.resolve(destDir) + path.sep) && target !== path.resolve(destDir)) {
      throw new Error(`ZIP: ruta fuera del destino "${entry.name}"`);
    }
    if (opts.onEntry) opts.onEntry(rel, done, entries.length);
    if (entry.isDir) {
      fs.mkdirSync(target, { recursive: true });
      extracted.push(rel + '/');
    } else {
      const data = readEntryData(buf, entry);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      extracted.push(rel);
    }
  }
  return extracted;
}

/** Empaqueta una carpeta completa en un buffer ZIP (deflate). */
function zipDirToBuffer(srcDir, opts = {}) {
  const entries = [];
  const root = path.resolve(srcDir);
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const abs = path.join(cur, e.name);
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (e.isDirectory()) {
        entries.push({ name: rel + '/', isDir: true });
        stack.push(abs);
      } else if (e.isFile()) {
        if (opts.filter && !opts.filter(rel)) continue;
        entries.push({ name: rel, isDir: false, data: fs.readFileSync(abs) });
      }
    }
  }
  // Ordenar: carpetas primero para creación limpia
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  return createZipBuffer(entries);
}

/**
 * Crea un buffer ZIP a partir de entradas [{name, data?, isDir}].
 * Rechaza ZIP64: si algún offset/superación de 4 GB aparece, lanza error claro.
 */
function createZipBuffer(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());

  const push = (b) => { chunks.push(b); offset += b.length; };

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
    const dataStart = offset; // posición del encabezado local ANTES de escribirlo
    let method = 0;
    let crc = 0;
    let size = 0;
    let compressedSize = 0;
    let data = Buffer.alloc(0);
    if (!e.isDir) {
      data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
      crc = crc32(data);
      size = data.length;
      const deflated = zlib.deflateRawSync(data, { level: opts_level(e.name) });
      if (deflated.length < size) {
        method = 8;
        compressedSize = deflated.length;
        data = deflated;
      } else {
        method = 0;
        compressedSize = size;
      }
    }
    if (dataStart + 30 + nameBuf.length + compressedSize > MAX_U32) {
      throw new Error('Límite ZIP de 4 GB alcanzado: usa una carpeta más pequeña o divide el backup');
    }
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(LFH_SIG, 0);
    lfh.writeUInt16LE(20, 4);          // versión necesaria
    lfh.writeUInt16LE(0x0800, 6);      // flags: UTF-8
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(time, 10);
    lfh.writeUInt16LE(date, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressedSize, 18);
    lfh.writeUInt32LE(size, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);          // extra
    push(lfh);
    push(nameBuf);
    push(data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(CDH_SIG, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(time, 12);
    cdh.writeUInt16LE(date, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressedSize, 20);
    cdh.writeUInt32LE(size, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(e.isDir ? 0x10 : 0, 36); // atributos externos (bit dir)
    cdh.writeUInt32LE(dataStart, 42);
    central.push({ header: cdh, nameBuf });
  }

  const cdStart = offset;
  for (const c of central) { push(c.header); push(c.nameBuf); }
  const cdSize = offset - cdStart;
  if (cdStart > MAX_U32 || cdSize > MAX_U32) throw new Error('Límite ZIP de 4 GB alcanzado');

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  push(eocd);
  return Buffer.concat(chunks);
}

function opts_level() { return 6; } // nivel de deflate moderado: rápido y compacto

/** Verifica un zip sin extraer: cabeceras + CRC de todas las entradas. */
function verifyZip(buf, opts = {}) {
  const entries = readCentralDirectory(buf);
  let files = 0;
  let bytes = 0;
  for (const e of entries) {
    if (e.isDir) continue;
    files++;
    bytes += e.size;
    if (opts.checkCrc !== false) readEntryData(buf, e); // lanza si CRC falla
  }
  return { entries: entries.length, files, uncompressedBytes: bytes };
}

module.exports = {
  readCentralDirectory,
  readEntryData,
  extractZip,
  zipDirToBuffer,
  createZipBuffer,
  verifyZip,
};
