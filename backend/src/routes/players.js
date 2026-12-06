/**
 * routes/players.js — API de jugadores: online, conocidos, historial, kick,
 * ban/unban del panel, allowlist.json y permissions.json (operadores).
 */
'use strict';

const { router } = require('../http/server');
const players = require('../services/players');
const rbac = require('../auth/rbac');
const validators = require('../util/validators');
const errors = require('../core/errors');

router.get('/api/players/online', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return { online: players.online(), serverStatus: require('../services/bds').status().status };
});

router.get('/api/players/known', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return { players: players.knownPlayers({ q: req.query.q || '' }) };
});

router.get('/api/players/history', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return { events: players.history({ limit: validators.clampInt(req.query.limit, 1, 1000, 300) }) };
});

router.post('/api/players/kick', (req) => {
  rbac.assertCan(req.user, 'players.kick');
  const { name, reason } = req.body || {};
  return players.kick(String(name || ''), String(reason || ''), req.user);
});

router.get('/api/players/bans', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return { bans: players.bans().filter((b) => b.active) };
});

router.post('/api/players/ban', (req) => {
  rbac.assertCan(req.user, 'players.ban');
  const { name, xuid, reason } = req.body || {};
  return players.ban({ name, xuid, reason }, req.user);
});

router.post('/api/players/unban', (req) => {
  // Desbloquear es acción crítica: solo superadmin
  rbac.assertCan(req.user, 'backups.restore'); // reutiliza la barrera de superadmin
  const { xuid } = req.body || {};
  return players.unban(String(xuid || ''), req.user);
});

router.get('/api/players/allowlist', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return {
    entries: players.getAllowlist(),
    file: 'allowlist.json',
    note: 'La allowlist se lee al iniciar el servidor; el panel intenta además la recarga en caliente.',
  };
});

router.put('/api/players/allowlist', (req) => {
  // Gestión de lista de invitados: solo superadmin
  rbac.assertCan(req.user, 'backups.restore');
  const { entries } = req.body || {};
  return { entries: players.setAllowlist(entries || []) };
});

router.get('/api/players/permissions', (req) => {
  rbac.assertCan(req.user, 'players.view');
  return { permissions: players.getPermissions(), levels: players.PERM_LEVELS };
});

router.put('/api/players/permissions', (req) => {
  rbac.assertCan(req.user, 'backups.restore');
  const { xuid, name, permission } = req.body || {};
  return { permissions: players.setPlayerPermission({ xuid, name, permission }) };
});

module.exports = {};
