/**
 * ratelimit.js — Limitador de tasa por IP con ventana deslizante en memoria.
 * Se aplica a login (estricto), comandos de consola y API general.
 */
'use strict';

const errors = require('../core/errors');

function createLimiter({ windowMs = 60000, max = 100, message = 'Demasiadas solicitudes, espera un momento.' } = {}) {
  const hits = new Map(); // key → array de timestamps
  let lastSweep = Date.now();

  function sweep(now) {
    if (now - lastSweep < windowMs / 2) return;
    lastSweep = now;
    for (const [k, arr] of hits) {
      const alive = arr.filter((t) => now - t < windowMs);
      if (alive.length === 0) hits.delete(k);
      else hits.set(k, alive);
    }
  }

  return function check(key) {
    const now = Date.now();
    sweep(now);
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      const retryAfter = Math.ceil((windowMs - (now - arr[0])) / 1000);
      throw errors.tooMany(message, { details: { retryAfter } });
    }
    arr.push(now);
    hits.set(key, arr);
  };
}

function clientIp(req) {
  if (!req.socket || !req.socket.remoteAddress) return 'unknown';
  return req.socket.remoteAddress.replace('::ffff:', '') || 'unknown';
}

module.exports = { createLimiter, clientIp };
