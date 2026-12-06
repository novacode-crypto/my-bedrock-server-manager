/**
 * notifications.js — Notificaciones internas del panel (sin servicios cloud).
 * Se guardan en data/notifications.json (máx. 200) y se emiten por el bus SSE.
 */
'use strict';

const crypto = require('crypto');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const { bus, EVENTS } = require('../core/events');

const MAX = 200;
let cache = null;

function load() {
  if (cache) return cache;
  cache = fsx.readJson(DIRS.notifications, []);
  return cache;
}

function persist() {
  fsx.writeJsonAtomic(DIRS.notifications, cache);
}

/** Publica una notificación y la emite en tiempo real. */
function push({ type = 'general', severity = 'info', title, body = '' }) {
  const list = load();
  const n = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    type,
    severity,
    title,
    body,
    read: false,
  };
  list.unshift(n);
  if (list.length > MAX) list.length = MAX;
  persist();
  bus.emit(EVENTS.NOTIFICATION, n);
  return n;
}

function list({ unreadOnly = false, limit = 50 } = {}) {
  let items = load();
  if (unreadOnly) items = items.filter((n) => !n.read);
  return { items: items.slice(0, limit), unread: load().filter((n) => !n.read).length };
}

function markAllRead() {
  for (const n of load()) n.read = true;
  persist();
}

function markRead(id) {
  const n = load().find((x) => x.id === id);
  if (n) { n.read = true; persist(); }
}

function clear() {
  cache = [];
  persist();
}

module.exports = { push, list, markAllRead, markRead, clear };
