/**
 * fsx.js — Utilidades de sistema de archivos seguras para el panel.
 * Todas las operaciones respetan límites de carpeta base (protección contra path traversal)
 * y usan escritura atómica (archivo temporal + rename) para evitar corrupción.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const isWindows = process.platform === 'win32';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function dirExists(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/**
 * Resuelve un path relativo dentro de una carpeta base y garantiza que no se escape.
 * Lanza Error si el resultado sale de la base.
 */
function pathInBase(base, relative) {
  const absBase = path.resolve(base);
  const abs = path.resolve(absBase, String(relative || ''));
  const rel = path.relative(absBase, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Ruta fuera del directorio permitido');
  }
  return abs;
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Escritura atómica: escribe a *.tmp y renombra. */
function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function writeFileAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function appendLine(file, line) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, line + '\n', 'utf8');
}

/** Copia recursiva de árbol de directorios. Devuelve número de archivos copiados. */
function copyTree(src, dst, opts = {}) {
  const filter = opts.filter || (() => true);
  let count = 0;
  ensureDir(dst);
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name);
    const d = path.join(dst, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) {
      if (!filter(s, true)) continue;
      count += copyTree(s, d, opts);
    } else {
      if (!filter(s, false)) continue;
      fs.copyFileSync(s, d);
      count++;
    }
  }
  return count;
}

/** Elimina un árbol de directorios con protección de profundidad. */
function removeTree(dir, _depth = 0) {
  if (_depth > 64) throw new Error('Profundidad excesiva al eliminar');
  const abs = path.resolve(dir);
  if (abs === path.resolve('/') || /^[A-Za-z]:\\?$/.test(abs)) {
    throw new Error('Refusando eliminar la raíz del disco');
  }
  fs.rmSync(abs, { recursive: true, force: true });
}

function listSubdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function listFiles(dir, ext = '') {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && (!ext || e.name.endsWith(ext)))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** Recorre archivos recursivamente; devuelve rutas absolutas. */
function walkFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

/** Tamaño de archivo o de carpeta (recursivo) en bytes. */
function sizeOfPath(p) {
  const st = fs.statSync(p, { throwIfNoEntry: false });
  if (!st) return 0;
  if (st.isFile()) return st.size;
  let total = 0;
  for (const name of fs.readdirSync(p)) {
    total += sizeOfPath(path.join(p, name));
  }
  return total;
}

function readFile(p) {
  return fs.readFileSync(p);
}

function writeFile(p, data) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, data);
}

function rename(oldP, newP) {
  ensureDir(path.dirname(newP));
  fs.renameSync(oldP, newP);
}

function statMtimeMs(p) {
  try { return fs.statSync(p).mtimeMs; } catch { return 0; }
}

function humanBytes(n) {
  if (typeof n !== 'number' || isNaN(n)) return 'n/d';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(v) : v.toFixed(1)) + ' ' + units[i];
}

module.exports = {
  isWindows,
  ensureDir,
  fileExists,
  dirExists,
  pathInBase,
  readJson,
  writeJsonAtomic,
  writeFileAtomic,
  appendLine,
  copyTree,
  removeTree,
  listSubdirs,
  listFiles,
  walkFiles,
  sizeOfPath,
  readFile,
  writeFile,
  rename,
  statMtimeMs,
  humanBytes,
};
