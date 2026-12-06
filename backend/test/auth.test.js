/**
 * auth.test.js — Usuarios (scrypt, bloqueo por fallos), sesiones (cookies,
 * expiración), RBAC granular y limitador de tasa.
 */
'use strict';

process.env.MBS_ROOT = require('./helpers').makeTestRoot();
const test = require('node:test');
const assert = require('node:assert');

const users = require('../src/auth/users');
const rbac = require('../src/auth/rbac');
const sessions = require('../src/auth/sessions');
const errors = require('../src/core/errors');
const { createLimiter } = require('../src/auth/ratelimit');

test('usuarios: primer superadmin y verificación con scrypt', () => {
  const u = users.createSuperAdmin('admin', 'Panquesito2026');
  assert.strictEqual(u.role, 'superadmin');
  assert.strictEqual(u.password, undefined); // nunca se expone el hash
  const verified = users.verifyLogin('admin', 'Panquesito2026');
  assert.strictEqual(verified.username, 'admin');
  assert.strictEqual(users.verifyLogin('admin', 'incorrecta'), null);
});

test('usuarios: rechaza contraseñas débiles y usuarios duplicados', () => {
  assert.throws(() => users.createUser({ username: 'laura', password: 'corta' }), /Contraseña insegura/);
  assert.throws(() => users.createSuperAdmin('admin', 'OtraClave2026'), /ya existen/i);
});

test('usuarios: bloqueo temporal tras 5 fallos', () => {
  users.createUser({ username: 'mini', password: 'ClaveSegura2026', role: 'miniadmin', perms: rbac.defaultMiniadminPerms() });
  for (let i = 0; i < 5; i++) {
    try { users.verifyLogin('mini', 'mal'); } catch { /* último intento lanza bloqueo */ }
  }
  assert.throws(() => users.verifyLogin('mini', 'mal'), /bloqueada/i);
});

test('usuarios: último superadmin protegido', () => {
  assert.throws(() => users.setDisabled('admin', true), /último SuperAdmin/);
  assert.throws(() => users.deleteUser('admin', { username: 'mini' }), /último SuperAdmin/);
});

test('rbac: matriz completa superadmin/miniadmin', () => {
  const superadmin = { username: 'admin', role: 'superadmin', perms: {} };
  const mini = users.getUser('mini');
  assert.ok(rbac.can(superadmin, 'worlds.delete'));
  assert.ok(rbac.can(superadmin, 'updates.apply'));
  // Por defecto mini tiene solo lectura
  assert.ok(rbac.can(mini, 'server.view'));
  assert.ok(!rbac.can(mini, 'server.start'));
  assert.ok(!rbac.can(mini, 'worlds.delete')); // prohibido incluso con permiso
  assert.ok(!rbac.can(mini, 'users.manage'));
  // Se concede kick y pasa a permitirse
  users.updatePerms('mini', { ...mini.perms, 'players.kick': true });
  assert.ok(rbac.can(users.getUser('mini'), 'players.kick'));
  assert.throws(() => rbac.assertCan(mini, 'updates.apply'), /no permite/);
});

test('sesiones: crear, obtener, expirar y CSRF por sesión', () => {
  const user = users.getUser('admin');
  const s = sessions.create(user, 60);
  assert.ok(s.token.length === 64);
  assert.ok(s.csrf.length >= 32);
  const got = sessions.get(s.token);
  assert.strictEqual(got.username, 'admin');
  const cookie = sessions.serializeCookie(sessions.COOKIE_NAME, s.token, { maxAge: 3600 });
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('SameSite=Strict'));
  const parsed = sessions.parseCookies(cookie.replace(sessions.COOKIE_NAME + '=', sessions.COOKIE_NAME + '='));
  assert.strictEqual(parsed[sessions.COOKIE_NAME], s.token);
  sessions.destroy(s.token);
  assert.strictEqual(sessions.get(s.token), null);
});

test('sesiones: expira por TTL', () => {
  const user = users.getUser('admin');
  const s = sessions.create(user, 0.0005); // ~30 ms
  return new Promise((resolve) => {
    setTimeout(() => {
      assert.strictEqual(sessions.get(s.token), null);
      resolve();
    }, 60);
  });
});

test('ratelimit: ventana deslizante lanza 429', () => {
  const limiter = createLimiter({ windowMs: 1000, max: 3 });
  limiter('ip1'); limiter('ip1'); limiter('ip1');
  assert.throws(() => limiter('ip1'), (e) => e instanceof errors.ApiError && e.status === 429);
  limiter('ip2'); // otra IP no afectada
});
