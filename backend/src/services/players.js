/**
 * players.js — Jugadores: online (proceso BDS), conocidos, historial,
 * kick, ban/unban gestionado por el panel, allowlist.json y permissions.json (ops).
 */
'use strict';

const path = require('path');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const validators = require('../util/validators');
const errors = require('../core/errors');
const bds = require('./bds');
const { bus, EVENTS } = require('../core/events');

const KNOWN_FILE = path.join(DIRS.playersData, 'known.json');
const BANS_FILE = path.join(DIRS.playersData, 'bans.json');
const HISTORY_FILE = path.join(DIRS.playersData, 'history.jsonl');

/* Registro de eventos de jugadores a historial */
bus.on(EVENTS.PLAYER_JOIN, ({ name, xuid }) => recordEvent('join', name, xuid));
bus.on(EVENTS.PLAYER_LEAVE, ({ name, xuid }) => recordEvent('leave', name, xuid));

function recordEvent(kind, name, xuid) {
  try {
    fsx.appendLine(HISTORY_FILE, JSON.stringify({ ts: new Date().toISOString(), kind, name, xuid }));
    const known = fsx.readJson(KNOWN_FILE, {});
    const rec = known[xuid] || { name, firstSeen: new Date().toISOString(), joins: 0, leaves: 0 };
    rec.name = name;
    rec.lastSeen = new Date().toISOString();
    if (kind === 'join') rec.joins += 1; else rec.leaves += 1;
    known[xuid] = rec;
    fsx.writeJsonAtomic(KNOWN_FILE, known);
    // Bloqueo automático: si el xuid está baneado, expulsa al reconectar
    const bans = fsx.readJson(BANS_FILE, []);
    const ban = bans.find((b) => b.active && b.xuid === String(xuid));
    if (ban && kind === 'join') {
      try { bds.sendCommand(`kick "${name}" Has sido bloqueado de este servidor.`); } catch { /* no en marcha */ }
    }
  } catch { /* historial no crítico */ }
}

function online() {
  return bds.status().players;
}

function knownPlayers({ q = '' } = {}) {
  const known = fsx.readJson(KNOWN_FILE, {});
  let items = Object.entries(known).map(([xuid, rec]) => ({ xuid, ...rec }));
  if (q) items = items.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()) || p.xuid.includes(q));
  items.sort((a, b) => (b.lastSeen || '').localeCompare(a.lastSeen || ''));
  return items;
}

function findKnownByXuid(xuid) {
  const known = fsx.readJson(KNOWN_FILE, {});
  return known[String(xuid)] || null;
}

function history({ limit = 300 } = {}) {
  if (!fsx.fileExists(HISTORY_FILE)) return [];
  const lines = fsx.readFile(HISTORY_FILE).toString('utf8').split('\n').filter(Boolean);
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try { out.push(JSON.parse(lines[i])); } catch { /* línea corrupta: se omite */ }
  }
  return out;
}

/** Expulsa por nombre (sintaxis real de BDS: kick <nombre> <motivo>). */
function kick(name, reason = '', actor = null) {
  if (!validators.isPlayerName(name)) throw errors.badRequest('Nombre de jugador inválido.');
  const clean = validators.sanitizeCommand(reason || 'Expulsado por un administrador.');
  const cmd = `kick "${name}" ${clean || 'Expulsado por un administrador.'}`;
  const res = bds.sendCommand(cmd);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'player.kick', target: name, details: clean });
  return res;
}

function bans() {
  return fsx.readJson(BANS_FILE, []);
}

/** Bloqueo gestionado por el panel: BDS no tiene lista de baneos nativa. */
function ban({ name = '', xuid = '', reason = 'Bloqueado por un administrador' }, actor = null) {
  const known = fsx.readJson(KNOWN_FILE, {});
  let resolvedXuid = String(xuid || '');
  let resolvedName = String(name || '');
  if (!resolvedXuid) {
    const match = Object.entries(known).find(([x, rec]) => rec.name.toLowerCase() === resolvedName.toLowerCase());
    if (!match) {
      throw errors.badRequest(
        'No se encontró el xuid de ese jugador.',
        { why: 'Bedrock identifica jugadores por xuid y solo se conoce si se ha conectado alguna vez.', fix: 'Pide al jugador que entre una vez al servidor (con el allowlist desactivado o añadiéndolo antes) y vuelve a intentar el bloqueo.' },
      );
    }
    resolvedXuid = match[0];
    resolvedName = match[1].name;
  }
  if (!validators.isXuid(resolvedXuid)) throw errors.badRequest('XUID inválido.');
  const list = fsx.readJson(BANS_FILE, []);
  if (list.some((b) => b.active && b.xuid === resolvedXuid)) {
    throw errors.conflict('Ese jugador ya está bloqueado.');
  }
  list.push({
    xuid: resolvedXuid,
    name: resolvedName,
    reason: validators.sanitizeCommand(reason) || 'Bloqueado',
    by: actor ? actor.username : 'sistema',
    at: new Date().toISOString(),
    active: true,
  });
  fsx.writeJsonAtomic(BANS_FILE, list);
  // Si está conectado, expulsar
  try {
    const on = bds.status().players.find((p) => p.xuid === resolvedXuid);
    if (on) bds.sendCommand(`kick "${on.name}" Has sido bloqueado de este servidor.`);
  } catch { /* no en marcha */ }
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'player.ban', target: resolvedName, details: resolvedXuid });
  return { xuid: resolvedXuid, name: resolvedName };
}

function unban(xuid, actor = null) {
  const list = fsx.readJson(BANS_FILE, []);
  const b = list.find((x) => x.xuid === String(xuid) && x.active);
  if (!b) throw errors.notFound('Ese jugador no está bloqueado.');
  b.active = false;
  b.unbannedAt = new Date().toISOString();
  fsx.writeJsonAtomic(BANS_FILE, list);
  const { append: audit } = require('../audit/audit');
  audit({ user: actor, action: 'player.unban', target: b.name, details: b.xuid });
  return b;
}

/* --------------------------- allowlist.json --------------------------- */

function allowlistFile() {
  const modern = path.join(DIRS.server, 'allowlist.json');
  if (fsx.fileExists(modern)) return modern;
  const legacy = path.join(DIRS.server, 'whitelist.json');
  if (fsx.fileExists(legacy)) return legacy;
  return modern; // BDS moderno usa allowlist.json
}

function getAllowlist() {
  return fsx.readJson(allowlistFile(), []);
}

function setAllowlist(entries) {
  if (!Array.isArray(entries)) throw errors.badRequest('Formato de allowlist inválido.');
  const clean = [];
  for (const e of entries) {
    if (!e || !validators.isPlayerName(String(e.name || ''))) {
      throw errors.badRequest(`Nombre inválido en la lista: "${(e && e.name) || ''}".`);
    }
    clean.push({ name: String(e.name).trim(), ignoresPlayerLimit: !!e.ignoresPlayerLimit });
  }
  fsx.writeJsonAtomic(allowlistFile(), clean);
  // Intento de recarga en caliente (BDS soporta el comando whitelist en muchas versiones)
  if (bds.status().status === 'running') {
    try { bds.sendCommand('whitelist reload'); } catch { /* versión sin comando: se aplica al reiniciar */ }
  }
  return clean;
}

/* --------------------------- permissions.json (ops) --------------------------- */

const PERM_LEVELS = ['operator', 'member', 'visitor'];

function getPermissions() {
  return fsx.readJson(path.join(DIRS.server, 'permissions.json'), []);
}

function setPlayerPermission({ xuid, name = '', permission }) {
  if (!validators.isXuid(String(xuid))) {
    throw errors.badRequest('XUID inválido.', { why: 'El xuid se conoce cuando el jugador se ha conectado al menos una vez.', fix: 'Mira el xuid en Jugadores → Conocidos tras su primera conexión.' });
  }
  if (!PERM_LEVELS.includes(permission)) throw errors.badRequest(`Permiso inválido. Usa: ${PERM_LEVELS.join(', ')}.`);
  const list = getPermissions();
  const entry = list.find((p) => p.xuid === String(xuid));
  if (entry) {
    entry.permission = permission;
    entry.name = name || entry.name;
  } else {
    list.push({ permission, xuid: String(xuid), name: String(name) });
  }
  fsx.writeJsonAtomic(path.join(DIRS.server, 'permissions.json'), list);
  const { append: audit } = require('../audit/audit');
  audit({ user: actorSafe(), action: 'players.permissions', target: `${name || xuid} → ${permission}` });
  return list;
}

function actorSafe() { return null; }

module.exports = {
  online, knownPlayers, findKnownByXuid, history,
  kick, bans, ban, unban,
  getAllowlist, setAllowlist,
  getPermissions, setPlayerPermission, PERM_LEVELS,
};
