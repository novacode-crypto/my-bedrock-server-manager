/**
 * sse.js — Hub de eventos en tiempo real (Server-Sent Events, sin dependencias).
 * Un único canal multiplexado: log de consola, estado del servidor, métricas,
 * notificaciones, progreso de backups y actualizaciones.
 */
'use strict';

const crypto = require('crypto');
const { bus, EVENTS } = require('../core/events');

const clients = new Map(); // id → {res}

function subscribe(req, res) {
  const id = crypto.randomUUID();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  clients.set(id, { res });

  const send = (event) => (data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch { /* conexión cerrada */ }
  };

  const handlers = [];
  for (const name of Object.values(EVENTS)) {
    const h = send(name);
    handlers.push([name, h]);
    bus.on(name, h);
  }

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* no crítico */ }
  }, 20000);

  const cleanup = () => {
    clearInterval(heartbeat);
    for (const [name, h] of handlers) bus.off(name, h);
    clients.delete(id);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
  return cleanup;
}

function clientCount() { return clients.size; }

module.exports = { subscribe, clientCount };
