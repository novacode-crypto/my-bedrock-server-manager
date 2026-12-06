/**
 * sessions.js — Sesiones seguras del panel.
 * Token aleatorio de 256 bits; en disco solo se guarda su SHA-256.
 * Cookie HttpOnly + SameSite=Strict + token CSRF por sesión.
 */
'use strict';

const crypto = require('crypto');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');

const COOKIE_NAME = 'mbs_sid';
let sessionsCache = null;

function load() {
  if (sessionsCache) return sessionsCache;
  sessionsCache = fsx.readJson(DIRS.sessionsFile, {});
  return sessionsCache;
}

function persist() {
  prune();
  fsx.writeJsonAtomic(DIRS.sessionsFile, sessionsCache);
}

function prune() {
  const now = Date.now();
  let changed = false;
  for (const [k, s] of Object.entries(sessionsCache)) {
    if (new Date(s.expiresAt).getTime() <= now) {
      delete sessionsCache[k];
      changed = true;
    }
  }
  return changed;
}

function sha256(v) {
  return crypto.createHash('sha256').update(v).digest('hex');
}

/** Crea sesión para un usuario. Devuelve {token, csrf, cookie}. */
function create(user, ttlMinutes) {
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60000).toISOString();
  load()[sha256(token)] = {
    username: user.username,
    role: user.role,
    csrf,
    createdAt: now.toISOString(),
    expiresAt,
  };
  persist();
  return { token, csrf, cookie: serializeCookie(COOKIE_NAME, token, { maxAge: ttlMinutes * 60 }) };
}

function get(token) {
  if (!token) return null;
  const s = load()[sha256(token)];
  if (!s) return null;
  if (new Date(s.expiresAt).getTime() <= Date.now()) {
    delete load()[sha256(token)];
    persist();
    return null;
  }
  return s;
}

/** Extiende la sesión si queda menos de la mitad de vida (sliding). */
function touch(token, ttlMinutes) {
  const key = sha256(token);
  const s = load()[key];
  if (!s) return;
  const total = ttlMinutes * 60000;
  const remaining = new Date(s.expiresAt).getTime() - Date.now();
  if (remaining < total / 2) {
    s.expiresAt = new Date(Date.now() + total).toISOString();
    persist();
  }
}

function destroy(token) {
  if (!token) return;
  delete load()[sha256(token)];
  persist();
}

function destroyAllFor(username) {
  let changed = false;
  for (const [k, s] of Object.entries(load())) {
    if (s.username === username) { delete load()[k]; changed = true; }
  }
  if (changed) persist();
}

function serializeCookie(name, value, { maxAge, httpOnly = true, sameSite = 'Strict', path: p = '/' } = {}) {
  const parts = [`${name}=${value}`, `Path=${p}`, `SameSite=${sameSite}`];
  if (maxAge) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  if (httpOnly) parts.push('HttpOnly');
  return parts.join('; ');
}

function expiredCookie(name = COOKIE_NAME) {
  return `${name}=; Path=/; Max-Age=0; SameSite=Strict; HttpOnly`;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

module.exports = { COOKIE_NAME, create, get, touch, destroy, destroyAllFor, serializeCookie, expiredCookie, parseCookies, persist };
