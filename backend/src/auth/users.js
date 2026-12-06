/**
 * users.js — Usuarios del panel con hashing scrypt, bloqueo por intentos fallidos
 * y roles (superadmin / miniadmin con permisos granulares).
 * Persistencia: data/users.json (sin secretos fuera del hash de contraseña).
 */
'use strict';

const crypto = require('crypto');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const { validatePassword, isUsername } = require('../util/validators');
const errors = require('../core/errors');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

let usersCache = null;

function load() {
  if (usersCache) return usersCache;
  usersCache = fsx.readJson(DIRS.usersFile, []);
  return usersCache;
}

function persist() {
  fsx.writeJsonAtomic(DIRS.usersFile, usersCache);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString('hex');
  return { salt, hash, algo: `scrypt-N${SCRYPT_N}` };
}

function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const candidate = crypto.scryptSync(password, record.salt, 64, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  const stored = Buffer.from(record.hash, 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

function safeUser(u) {
  const { password, failCount, lockedUntil, ...rest } = u;
  return rest;
}

function countSuperadmins() {
  return load().filter((u) => u.role === 'superadmin' && !u.disabled).length;
}

/** Crea el primer SuperAdmin (solo cuando no existen usuarios). */
function createSuperAdmin(username, password) {
  if (!isUsername(username)) throw errors.badRequest('Nombre de usuario inválido (3-24 caracteres: letras, números, . _ -).');
  const pwErrors = validatePassword(password, username);
  if (pwErrors.length) throw errors.badRequest(`Contraseña insegura: ${pwErrors.join(' ')}`, { fix: 'Usa al menos 10 caracteres con letras y números.' });
  const users = load();
  if (users.length) throw errors.conflict('Ya existen usuarios registrados.', { fix: 'Inicia sesión con una cuenta existente o usa Gestión de usuarios.' });
  const now = new Date().toISOString();
  const user = {
    username: username.toLowerCase(),
    displayName: username,
    role: 'superadmin',
    perms: {},
    disabled: false,
    createdAt: now,
    updatedAt: now,
    password: hashPassword(password),
    failCount: 0,
    lockedUntil: null,
  };
  users.push(user);
  persist();
  return safeUser(user);
}

function createUser({ username, password, role = 'miniadmin', displayName = '', perms = {} }) {
  if (!isUsername(username)) throw errors.badRequest('Nombre de usuario inválido (3-24 caracteres: letras, números, . _ -).');
  if (!['superadmin', 'miniadmin'].includes(role)) throw errors.badRequest('Rol inválido.');
  const pwErrors = validatePassword(password, username);
  if (pwErrors.length) throw errors.badRequest(`Contraseña insegura: ${pwErrors.join(' ')}`);
  const users = load();
  const uname = username.toLowerCase();
  if (users.some((u) => u.username === uname)) throw errors.conflict('Ese nombre de usuario ya existe.');
  const now = new Date().toISOString();
  const user = {
    username: uname,
    displayName: displayName || username,
    role,
    perms,
    disabled: false,
    createdAt: now,
    updatedAt: now,
    password: hashPassword(password),
    failCount: 0,
    lockedUntil: null,
  };
  users.push(user);
  persist();
  return safeUser(user);
}

/** Verifica credenciales. Aplica bloqueo temporal tras N fallos. */
function verifyLogin(username, password, { maxFails = 5, lockMinutes = 15 } = {}) {
  const users = load();
  const uname = String(username || '').toLowerCase();
  const user = users.find((u) => u.username === uname);
  const now = Date.now();
  if (!user) return null;
  if (user.disabled) throw errors.forbidden('Esta cuenta está deshabilitada.', { fix: 'Pide a un SuperAdmin que la reactive.' });
  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > now) {
    const mins = Math.ceil((new Date(user.lockedUntil).getTime() - now) / 60000);
    throw errors.tooMany(`Cuenta bloqueada temporalmente por intentos fallidos (${mins} min restantes).`);
  }
  if (verifyPassword(password, user.password)) {
    user.failCount = 0;
    user.lockedUntil = null;
    user.lastLoginAt = new Date().toISOString();
    persist();
    return safeUser(user);
  }
  user.failCount = (user.failCount || 0) + 1;
  if (user.failCount >= maxFails) {
    user.lockedUntil = new Date(now + lockMinutes * 60000).toISOString();
    user.failCount = 0;
  }
  persist();
  return null;
}

function getUser(username) {
  const u = load().find((x) => x.username === String(username).toLowerCase());
  return u ? safeUser(u) : null;
}

function getUsers() {
  return load().map(safeUser);
}

function updatePerms(username, perms) {
  const u = load().find((x) => x.username === String(username).toLowerCase());
  if (!u) throw errors.notFound('Usuario no encontrado.');
  if (u.role === 'superadmin' && !perms) throw errors.badRequest('El SuperAdmin no tiene permisos limitados.');
  u.perms = perms || {};
  u.updatedAt = new Date().toISOString();
  persist();
  return safeUser(u);
}

function setDisabled(username, disabled) {
  const users = load();
  const u = users.find((x) => x.username === String(username).toLowerCase());
  if (!u) throw errors.notFound('Usuario no encontrado.');
  if (u.role === 'superadmin' && disabled && countSuperadmins() <= 1) {
    throw errors.conflict('No puedes deshabilitar al último SuperAdmin activo.');
  }
  u.disabled = !!disabled;
  u.updatedAt = new Date().toISOString();
  persist();
  return safeUser(u);
}

function deleteUser(username, actingUser) {
  const users = load();
  const uname = String(username).toLowerCase();
  const idx = users.findIndex((x) => x.username === uname);
  if (idx === -1) throw errors.notFound('Usuario no encontrado.');
  const target = users[idx];
  if (target.role === 'superadmin' && countSuperadmins() <= 1) {
    throw errors.conflict('No puedes eliminar al último SuperAdmin.');
  }
  if (actingUser && actingUser.username === target.username) {
    throw errors.badRequest('No puedes eliminar tu propia cuenta mientras iniciaste sesión con ella.');
  }
  users.splice(idx, 1);
  persist();
}

function setPassword(username, newPassword) {
  const u = load().find((x) => x.username === String(username).toLowerCase());
  if (!u) throw errors.notFound('Usuario no encontrado.');
  const pwErrors = validatePassword(newPassword, username);
  if (pwErrors.length) throw errors.badRequest(`Contraseña insegura: ${pwErrors.join(' ')}`);
  u.password = hashPassword(newPassword);
  u.failCount = 0;
  u.lockedUntil = null;
  u.updatedAt = new Date().toISOString();
  persist();
}

function needsSetup() {
  return load().length === 0;
}

module.exports = {
  createSuperAdmin,
  createUser,
  verifyLogin,
  getUser,
  getUsers,
  updatePerms,
  setDisabled,
  deleteUser,
  setPassword,
  needsSetup,
  hashPassword,
  verifyPassword,
};
