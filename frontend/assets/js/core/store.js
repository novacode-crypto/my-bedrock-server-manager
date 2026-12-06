/**
 * store.js — Estado global mínimo con suscripción.
 */
'use strict';

const listeners = new Set();

export const store = {
  me: null,             // {username, role, perms...}
  csrf: null,
  serverStatus: null,   // caché del último estado del servidor
  notifications: [],
  unread: 0,
  tutorialDone: JSON.parse(localStorage.getItem('mbs-tutorial-done') || '{}'),
};

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit() { for (const fn of listeners) fn(store); }

export function markTutorialDone(id) {
  store.tutorialDone[id] = true;
  localStorage.setItem('mbs-tutorial-done', JSON.stringify(store.tutorialDone));
}

export function fmtBytes(n) {
  if (typeof n !== 'number' || isNaN(n)) return 'n/d';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(v) : v.toFixed(1)) + ' ' + u[i];
}

export function fmtUptime(sec) {
  if (!sec || sec < 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${sec} s`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('es', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtAgo(iso) {
  if (!iso) return 'nunca';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'hace unos segundos';
  if (diff < 3600) return `hace ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)} h`;
  return `hace ${Math.floor(diff / 86400)} d`;
}

export function statusLabel(status) {
  const map = {
    running: ['ok', 'En línea'],
    starting: ['warn', 'Iniciando'],
    stopping: ['warn', 'Deteniendo'],
    stopped: ['off', 'Detenido'],
    crashed: ['bad', 'Detenido (fallo)'],
    recovering: ['warn', 'Recuperando'],
    crash_loop: ['bad', 'Fallos repetidos'],
  };
  const [tone, label] = map[status] || ['off', status || '—'];
  return { tone, label };
}
