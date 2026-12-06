/**
 * routes/auth.js — Autenticación, primera instalación (SuperAdmin) y sesión.
 * La creación del primer SuperAdmin SOLO se acepta desde localhost del PC servidor.
 */
'use strict';

const { router } = require('../http/server');
const sessions = require('../auth/sessions');
const users = require('../auth/users');
const rbac = require('../auth/rbac');
const audit = require('../audit/audit');
const errors = require('../core/errors');
const validators = require('../util/validators');
const { loadPanelConfig } = require('../config');
const { createLimiter, clientIp } = require('../auth/ratelimit');

const loginLimiter = createLimiter({ windowMs: 60000, max: 8, message: 'Demasiados intentos de inicio de sesión desde esta IP. Espera un minuto.' });
const apiLimiter = createLimiter({ windowMs: 60000, max: 300 });

function isLoopback(req) {
  const ip = clientIp(req);
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

router.get('/api/meta', () => {
  return {
    version: require('../config').PANEL_VERSION,
    needsSetup: users.needsSetup(),
    platform: process.platform,
  };
});

router.post('/api/auth/login', async (req, res) => {
  loginLimiter(req.ip);
  const { username, password } = req.body || {};
  const cfg = loadPanelConfig();
  const user = users.verifyLogin(username, password, {
    maxFails: cfg.security.maxLoginFails || 5,
    lockMinutes: cfg.security.lockMinutes || 15,
  });
  if (!user) {
    audit.append({ user: null, action: 'auth.login', result: 'denied', details: String(username || '').slice(0, 40), ip: req.ip });
    throw errors.unauthorized('Credenciales incorrectas.', { fix: 'Comprueba el usuario y la contraseña. Tras 5 fallos la cuenta se bloquea 15 minutos.' });
  }
  const s = sessions.create(user, cfg.security.sessionTtlMinutes);
  res.setHeader('Set-Cookie', s.cookie);
  audit.append({ user, action: 'auth.login', result: 'ok', ip: req.ip });
  return { user, csrf: s.csrf };
});

router.post('/api/auth/logout', (req, res) => {
  const cookies = sessions.parseCookies(req.headers.cookie);
  sessions.destroy(cookies[sessions.COOKIE_NAME]);
  res.setHeader('Set-Cookie', sessions.expiredCookie());
  if (req.user) audit.append({ user: req.user, action: 'auth.logout', ip: req.ip });
  return { ok: true };
});

router.get('/api/auth/me', (req) => {
  if (!req.user) throw errors.unauthorized();
  return {
    user: req.user,
    csrf: req.session.csrf,
    permCatalog: rbac.PERM_CATALOG,
    capabilities: {
      superadmin: req.user.role === 'superadmin',
      can: (a) => rbac.can(req.user, a),
    },
  };
});

router.get('/api/setup/status', (req) => {
  return { needed: users.needsSetup(), fromLocalhost: isLoopback(req) };
});

router.post('/api/setup/superadmin', (req) => {
  if (!users.needsSetup()) throw errors.conflict('La configuración inicial ya se completó.');
  if (!isLoopback(req)) {
    throw errors.forbidden(
      'La cuenta inicial solo se puede crear desde el propio PC servidor.',
      { why: 'Esta protección evita que alguien cree la primera cuenta antes que el propietario del servidor.', fix: 'Abre http://localhost:8788 en el navegador del PC servidor.' },
    );
  }
  const { username, password } = req.body || {};
  const user = users.createSuperAdmin(String(username || ''), String(password || ''));
  audit.append({ user, action: 'setup.superadmin', result: 'ok', ip: req.ip });
  return { created: true, username: user.username };
});

module.exports = { apiLimiter, isLoopback };
