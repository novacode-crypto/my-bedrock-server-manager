/**
 * routes/events.js — Endpoint SSE registrado aparte para mantener la convención
 * de rutas. (La suscripción real vive en http/sse.js; index.js la monta.)
 */
'use strict';

// El registro del endpoint ocurre en index.js tras crear el servidor.
// Este módulo existe para mantener el orden de importación explícito.
module.exports = {};
