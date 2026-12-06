/**
 * validators.js — Validación y saneamiento de entradas.
 * Centraliza todas las reglas para evitar inyección, path traversal y datos corruptos.
 */
'use strict';

const RE_WORLD_NAME = /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,47}$/u;
const RE_USERNAME = /^[a-zA-Z0-9_.-]{3,24}$/;
const RE_PLAYER_NAME = /^[A-Za-z0-9_ ]{1,16}$/;
const RE_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const RE_VERSION = /^[0-9]+\.[0-9]+(\.[0-9]+)?(\.[0-9]+)?$/;
const RE_XUID = /^[0-9]{5,20}$/;
const RE_BACKUP_LABEL = /^(Manual|Automatic|Before Update|Before Content Change|Recovery)$/;

function isWorldName(v) {
  return typeof v === 'string' && RE_WORLD_NAME.test(v) && !/^\s|\s$/.test(v);
}

function slugifyWorldName(name) {
  const s = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || 'mundo';
}

function isUsername(v) { return typeof v === 'string' && RE_USERNAME.test(v); }
function isPlayerName(v) { return typeof v === 'string' && RE_PLAYER_NAME.test(v); }
function isUUID(v) { return typeof v === 'string' && RE_UUID.test(v); }
function isXuid(v) { return typeof v === 'string' && RE_XUID.test(v); }
function isBackupLabel(v) { return typeof v === 'string' && RE_BACKUP_LABEL.test(v); }

/** "1.26.66.1" → [1, 26, 66, 1]; null si inválido. */
function parseVersion(v) {
  if (typeof v !== 'string' || !RE_VERSION.test(v)) return null;
  return v.split('.').map((n) => parseInt(n, 10));
}

function compareVersions(a, b) {
  const va = parseVersion(String(a)) || [];
  const vb = parseVersion(String(b)) || [];
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const x = va[i] || 0; const y = vb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Sanea un comando destinado al stdin del proceso Bedrock (NUNCA al sistema operativo).
 * - Elimina caracteres de control y delimitadores de línea.
 * - Limita longitud a 256.
 * Devuelve el comando saneado o null si queda vacío.
 */
function sanitizeCommand(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 256);
  return cleaned.length ? cleaned : null;
}

/**
 * Valida la forma de un comando Bedrock: nombre + argumentos opcionales.
 * Rechaza rutas y estructuras del sistema operativo (barra invertida, «..»),
 * que Bedrock nunca usa en la consola.
 */
function isBedrockCommandShape(cmd) {
  if (!/^\/?[a-zA-Z0-9_]+( .*)?$/.test(cmd)) return false;
  if (cmd.includes('\\') || cmd.includes('..')) return false; // nada del OS
  return true;
}

function validatePassword(pw, username) {
  const errors = [];
  if (typeof pw !== 'string' || pw.length < 10) errors.push('Debe tener al menos 10 caracteres.');
  if (pw && pw.length > 128) errors.push('No puede superar 128 caracteres.');
  if (pw && !/[a-zA-Z]/.test(pw)) errors.push('Debe incluir al menos una letra.');
  if (pw && !/[0-9]/.test(pw)) errors.push('Debe incluir al menos un número.');
  if (pw && /^(.)\1+$/.test(pw)) errors.push('No puede ser un carácter repetido.');
  if (pw && username && pw.toLowerCase() === String(username).toLowerCase()) errors.push('No puede ser igual al nombre de usuario.');
  return errors;
}

/** Detecta tipo de imagen por bytes mágicos: jpeg, png, webp. Devuelve extensión o null. */
function imageTypeFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function clampInt(v, min, max, def) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** Rechaza rutas relativas peligrosas ('..', absolutas, NUL). */
function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel.length) return false;
  if (rel.includes('\0')) return false;
  const norm = rel.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return false;
  return !norm.split('/').some((seg) => seg === '..');
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  isWorldName,
  slugifyWorldName,
  isUsername,
  isPlayerName,
  isUUID,
  isXuid,
  isBackupLabel,
  parseVersion,
  compareVersions,
  sanitizeCommand,
  isBedrockCommandShape,
  validatePassword,
  imageTypeFromBuffer,
  MIME_BY_EXT,
  clampInt,
  isSafeRelativePath,
  escapeRegExp,
};
