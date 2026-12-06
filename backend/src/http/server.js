/**
 * server.js — Servidor HTTP del panel: estático local (frontend sin CDN),
 * API JSON, SSE, seguridad (headers, sesiones, CSRF, límites de tamaño)
 * y manejo de errores uniforme.
 */
'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const { DIRS, loadPanelConfig, getSecret, getLocalToken } = require('../config');
const log = require('../util/log');
const errors = require('../core/errors');
const sessions = require('../auth/sessions');
const { clientIp } = require('../auth/ratelimit');
const { Router } = require('./router');
const sse = require('./sse');
const validators = require('../util/validators');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

const router = new Router();
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0'); // CSP moderno; el frontend escapa todo el contenido
  // style-src NECESITA 'unsafe-inline': el panel aplica posicionamiento y
  // espaciados finos con atributos style= en sus vistas. Sin esa directiva, el
  // navegador DESCARTABA en silencio todos esos estilos (el chip "Espejo:"
  // quedaba pegado a los botones, el hero perdía su flex, etc.).
  // script-src sigue cerrado ('self', sin inline): ahí está la protección real.
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'");
}

/** Lee el cuerpo con límite estricto de tamaño. */
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(errors.badRequest('Cuerpo de la solicitud demasiado grande.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Sirve archivos estáticos del frontend con protección anti traversal. */
function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  rel = rel.split('?')[0];
  const abs = path.resolve(DIRS.frontend, '.' + rel);
  if (!abs.startsWith(path.resolve(DIRS.frontend) + path.sep) && abs !== path.resolve(DIRS.frontend)) {
    return sendJson(res, 403, { error: { message: 'Ruta no permitida' } });
  }
  const target = fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : path.join(DIRS.frontend, 'index.html');
  if (!fs.existsSync(target)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend no encontrado. Verifica la carpeta frontend/.');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const isAsset = rel.startsWith('/assets/');
  // Revalidación siempre: tras actualizar el panel, el navegador recoge los
  // archivos nuevos (caché solo agiliza si no cambió nada, vía ETag).
  const stat = fs.statSync(target);
  const etag = `W/"${stat.size}-${Number(stat.mtimeMs).toString(36)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-cache',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(target).pipe(res);
}

async function handle(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, 'http://local');
  const pathname = url.pathname;
  const isApi = pathname.startsWith('/api/');

  try {
    // Canal de control local (los .bat del proyecto → panel). SOLO loopback + token local.
    // No sustituye a la API de sesión: solo expone acciones de ciclo de vida ya existentes.
    if (isApi && pathname.startsWith('/api/local/')) {
      return await handleLocal(req, res, pathname);
    }

    // Estáticos (solo GET)
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw errors.badRequest('Método no permitido para estáticos.');
      return serveStatic(req, res, pathname);
    }

    // Cuerpo JSON (excepto SSE GET). Las subidas binarias (thumbnails, zips)
    // se dejan sin consumir para que su ruta específica las lea en streaming.
    let body = null;
    const contentType = String(req.headers['content-type'] || '');
    if (MUTATING.has(req.method) && contentType.includes('application/json')) {
      const raw = await readBody(req, 20 * 1024 * 1024);
      if (raw.length) {
        try { body = JSON.parse(raw.toString('utf8') || '{}'); }
        catch { throw errors.badRequest('JSON inválido en el cuerpo de la solicitud.'); }
      } else body = {};
    }

    // Autenticación por sesión (cookie) — se omite para login/setup
    const cfg = loadPanelConfig();
    const cookies = sessions.parseCookies(req.headers.cookie);
    const token = cookies[sessions.COOKIE_NAME];
    let session = null;
    let user = null;
    if (token) {
      session = sessions.get(token);
      if (session) {
        sessions.touch(token, cfg.security.sessionTtlMinutes);
        const users = require('../auth/users');
        const u = users.getUser(session.username);
        if (u && !u.disabled) user = u;
        else session = null;
      }
    }
    req.user = user;
    req.session = session;
    req.ip = clientIp(req);
    req.query = Object.fromEntries(url.searchParams.entries());
    req.body = body || {};

    // CSRF: en operaciones mutantes (excepto login/setup) debe coincidir el token de sesión
    const isPublicAuth = pathname === '/api/auth/login' || pathname === '/api/setup/superadmin';
    if (MUTATING.has(req.method) && !isPublicAuth) {
      if (!session) throw errors.unauthorized();
      const provided = req.headers['x-csrf-token'] || '';
      const expected = session.csrf || '';
      const a = Buffer.from(String(provided));
      const b = Buffer.from(String(expected));
      if (a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) {
        throw errors.forbidden('Token CSRF ausente o inválido.', { why: 'El panel protege todas las operaciones de escritura contra CSRF.', fix: 'Recarga la página para obtener un token nuevo.' });
      }
    }

    // Router API
    const match = router.match(req.method, pathname);
    if (!match) throw errors.notFound(`Endpoint no encontrado: ${req.method} ${pathname}`);
    req.params = match.params;
    const result = await match.handler(req, res, match.params);
    if (res.headersSent) return; // el handler ya respondió (binarios, SSE, streams)
    sendJson(res, 200, result === undefined ? { ok: true } : result);
  } catch (e) {
    if (e instanceof errors.ApiError) {
      sendJson(res, e.status, e.toJSON());
    } else {
      log.error('Error no controlado:', e.stack || e.message);
      sendJson(res, 500, {
        error: {
          message: 'Error interno del panel.',
          why: e.message,
          fix: 'Revisa logs/panel para el detalle técnico e inténtalo de nuevo.',
        },
      });
    }
  }
}

function createHttpServer() {
  getSecret(); // garantiza la clave de sesiones local
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log.error('Fallo en el manejador HTTP:', e.stack || e.message);
      try { sendJson(res, 500, { error: { message: 'Error interno.' } }); } catch { /* socket cerrado */ }
    });
  });
  return server;
}

/* ------------------- Canal de control local (CLI ↔ panel) ------------------- */

const LOCAL_LOOPBACKS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function localAuthorized(req) {
  if (!LOCAL_LOOPBACKS.has(req.socket.remoteAddress || '')) return false;
  const provided = String(req.headers['x-local-token'] || '');
  const expected = getLocalToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && require('crypto').timingSafeEqual(a, b);
}

async function handleLocal(req, res, pathname) {
  if (!localAuthorized(req)) {
    log.warn(`Intento de acceso al canal local rechazado desde ${req.socket.remoteAddress}`);
    return sendJson(res, 403, { error: { message: 'Canal local no autorizado.' } });
  }
  const { localRouter } = require('../routes/local');
  const match = localRouter.match(req.method, pathname);
  if (!match) return sendJson(res, 404, { error: { message: `Endpoint local no encontrado: ${req.method} ${pathname}` } });
  let body = {};
  if (MUTATING.has(req.method) && String(req.headers['content-type'] || '').includes('application/json')) {
    const raw = await readBody(req, 64 * 1024);
    if (raw.length) { try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return sendJson(res, 400, { error: { message: 'JSON inválido.' } }); } }
  }
  req.body = body;
  req.query = Object.fromEntries(new URL(req.url, 'http://local').searchParams.entries());
  const result = await match.handler(req, res, match.params);
  if (res.headersSent) return;
  sendJson(res, 200, result === undefined ? { ok: true } : result);
}

module.exports = { createHttpServer, router, readBody, sendJson, serveStatic };
