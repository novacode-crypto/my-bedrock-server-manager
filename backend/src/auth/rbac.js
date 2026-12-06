/**
 * rbac.js — Catálogo de acciones y control de acceso granular.
 * SuperAdmin: acceso total. MiniAdmin: solo acciones con permiso activado,
 * comandos Bedrock aprobados y contenido aprobado. Nunca acciones críticas.
 */
'use strict';

const errors = require('../core/errors');

/**
 * Catálogo de permisos concedibles a MiniAdmin, agrupados para la UI.
 * Cada permiso es un path "grupo.accion".
 */
const PERM_CATALOG = [
  { group: 'Servidor', items: [
    { id: 'server.view', label: 'Ver estado del servidor' },
    { id: 'server.start', label: 'Iniciar servidor' },
    { id: 'server.stop', label: 'Detener servidor' },
    { id: 'server.restart', label: 'Reiniciar servidor' },
  ] },
  { group: 'Mundos', items: [
    { id: 'worlds.view', label: 'Ver mundos' },
    { id: 'worlds.activate', label: 'Activar mundos autorizados' },
    { id: 'worlds.backup', label: 'Crear backups de mundos' },
    { id: 'worlds.edit', label: 'Editar descripción y datos de mundos' },
  ] },
  { group: 'Backups', items: [
    { id: 'backups.view', label: 'Ver backups' },
    { id: 'backups.create', label: 'Crear backups manuales' },
  ] },
  { group: 'Consola', items: [
    { id: 'console.view', label: 'Ver consola en tiempo real' },
    { id: 'console.runApproved', label: 'Ejecutar comandos Bedrock aprobados' },
  ] },
  { group: 'Jugadores', items: [
    { id: 'players.view', label: 'Ver jugadores' },
    { id: 'players.kick', label: 'Expulsar (kick) jugadores' },
    { id: 'players.ban', label: 'Bloquear (ban) jugadores' },
  ] },
  { group: 'Contenido', items: [
    { id: 'content.view', label: 'Ver biblioteca de contenido' },
    { id: 'content.enableApproved', label: 'Activar contenido aprobado en mundos' },
  ] },
  { group: 'Guía', items: [
    { id: 'tutorial.view', label: 'Ver el tutorial integrado' },
  ] },
];

/** Acciones que MiniAdmin JAMÁS puede realizar aunque se intenten conceder. */
const FORBIDDEN_FOR_MINIADMIN = [
  'worlds.delete', 'backups.restore', 'backups.delete', 'backups.export',
  'users.manage', 'audit.view', 'updates.apply', 'system.firewall', 'system.autostart',
  'safemode.restore', 'system.config', 'content.import', 'content.install', 'content.delete',
];

const SUPERADMIN_ONLY_ACTIONS = new Set([
  'worlds.delete', 'worlds.create', 'worlds.clone', 'worlds.edit',
  'backups.restore', 'backups.delete', 'backups.export', 'backups.retention',
  'users.manage', 'audit.view', 'updates.apply', 'system.firewall', 'system.autostart',
  'safemode.enter', 'safemode.restore', 'system.config', 'content.import', 'content.install',
  'content.delete', 'content.approve', 'console.approve', 'system.updatePanel',
]);

/** Verifica si un usuario puede ejecutar una acción. */
function can(user, action) {
  if (!user) return false;
  if (user.role === 'superadmin') return true;
  if (user.role !== 'miniadmin') return false;
  if (SUPERADMIN_ONLY_ACTIONS.has(action)) return false;
  // Permisos granulares: action "server.start" → perms["server.start"]
  return !!(user.perms && user.perms[action] === true);
}

function assertCan(user, action) {
  if (!user) throw errors.unauthorized();
  if (!can(user, action)) {
    throw errors.forbidden(
      `Tu rol (${user.role}) no permite la acción "${action}".`,
      { why: 'El panel usa RBAC granular: cada acción requiere un permiso específico.', fix: 'Pide a un SuperAdmin que revise tus permisos en Usuarios y permisos.' },
    );
  }
}

function defaultMiniadminPerms() {
  const perms = {};
  for (const g of PERM_CATALOG) for (const item of g.items) perms[item.id] = false;
  // Permisos de solo lectura recomendados por defecto
  perms['server.view'] = true;
  perms['worlds.view'] = true;
  perms['console.view'] = true;
  perms['players.view'] = true;
  perms['backups.view'] = true;
  perms['content.view'] = true;
  perms['tutorial.view'] = true;
  return perms;
}

module.exports = { PERM_CATALOG, FORBIDDEN_FOR_MINIADMIN, SUPERADMIN_ONLY_ACTIONS, can, assertCan, defaultMiniadminPerms };
