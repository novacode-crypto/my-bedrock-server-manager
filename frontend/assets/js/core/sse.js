/**
 * sse.js — Cliente del stream de eventos en tiempo real (Server-Sent Events).
 * Reconexión automática del propio EventSource; sin servicios externos.
 * Las vistas se suscriben con on(event, fn) y se desuscriben con router.onCleanup.
 */
'use strict';

import { store, emit } from './store.js';

let source = null;
const handlers = {};

export function on(event, fn) {
  (handlers[event] = handlers[event] || []).push(fn);
  return () => { handlers[event] = handlers[event].filter((x) => x !== fn); };
}

function emitEvent(event, data) {
  for (const fn of handlers[event] || []) {
    try { fn(data); } catch (e) { console.error(e); }
  }
}

export function connect() {
  if (source) source.close();
  source = new EventSource('/api/events/stream');

  source.addEventListener('log:line', (e) => emitEvent('log:line', JSON.parse(e.data)));
  source.addEventListener('server:status', (e) => {
    store.serverStatus = JSON.parse(e.data);
    emitEvent('server:status', store.serverStatus);
    emit();
  });
  source.addEventListener('server:metrics', (e) => emitEvent('server:metrics', JSON.parse(e.data)));
  source.addEventListener('notification:new', (e) => {
    const n = JSON.parse(e.data);
    store.notifications.unshift(n);
    store.unread += 1;
    emitEvent('notification', n);
    emit();
  });
  source.addEventListener('backup:progress', (e) => emitEvent('backup:progress', JSON.parse(e.data)));
  source.addEventListener('update:progress', (e) => emitEvent('update:progress', JSON.parse(e.data)));
  source.addEventListener('world:changed', (e) => emitEvent('world:changed', JSON.parse(e.data)));
  source.addEventListener('player:join', (e) => emitEvent('player:join', JSON.parse(e.data)));
  source.addEventListener('player:leave', (e) => emitEvent('player:leave', JSON.parse(e.data)));
  source.addEventListener('player:chat', (e) => emitEvent('player:chat', JSON.parse(e.data)));
  source.onerror = () => { /* EventSource reintenta automáticamente */ };
}

export function disconnect() {
  if (source) source.close();
  source = null;
}
