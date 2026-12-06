/**
 * events.js — Bus de eventos interno del panel.
 * Conecta servicios entre sí sin acoplamiento y alimenta el stream SSE del frontend.
 */
'use strict';

const { EventEmitter } = require('events');

class EventBus extends EventEmitter {}
const bus = new EventBus();
bus.setMaxListeners(50);

// Eventos estándar del panel
const EVENTS = {
  LOG_LINE: 'log:line',              // {ts, level, text, raw}
  SERVER_STATUS: 'server:status',    // {status, pid, startedAt}
  METRICS: 'server:metrics',         // {cpu, ram, playersOnline}
  PLAYER_JOIN: 'player:join',        // {name, xuid}
  PLAYER_LEAVE: 'player:leave',      // {name, xuid, reason}
  PLAYER_CHAT: 'player:chat',        // {name, text, broadcast} — chat/say visto en consola
  NOTIFICATION: 'notification:new',  // notification object
  BACKUP_PROGRESS: 'backup:progress',// {id, phase, pct, message}
  UPDATE_PROGRESS: 'update:progress',// {phase, pct, message}
  WORLD_CHANGED: 'world:changed',    // {id}
  HEALTH: 'health:updated',          // summary
};

module.exports = { bus, EVENTS };
