/**
 * router.js — Enrutador por hash del SPA (#/vista/param).
 */
'use strict';

const routes = [];
let defaultRoute = '/dashboard';

export function register(pattern, render) {
  // pattern: '/worlds/:id'
  const keys = [];
  const regex = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ regex, keys, render });
}

export function setDefault(p) { defaultRoute = p; }

export function navigate(path) {
  if (location.hash === '#' + path) dispatch();
  else location.hash = '#' + path;
}

export function current() {
  const h = location.hash.replace(/^#/, '') || defaultRoute;
  return h.split('?')[0];
}

let cleanupFns = [];
export function onCleanup(fn) { cleanupFns.push(fn); }

export async function dispatch() {
  for (const fn of cleanupFns) { try { fn(); } catch { /* limpieza */ } }
  cleanupFns = [];
  // Los modales nunca deben sobrevivir a una navegación
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot) modalRoot.innerHTML = '';
  const path = current();
  const container = document.getElementById('view');
  if (!container) return; // pantalla de auth sin layout
  for (const r of routes) {
    const m = path.match(r.regex);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      try {
        await r.render(container, params);
      } catch (e) {
        container.innerHTML = '';
        const { errorState } = await import('./ui.js');
        container.appendChild(errorState(e));
      }
      window.scrollTo(0, 0);
      return;
    }
  }
  // Sin coincidencia: una única redirección al inicio (con guardia anti-bucle
  // cuando aún no hay rutas registradas, p. ej. pantalla de autenticación).
  if (routes.length === 0 || fallbackGuard) return;
  fallbackGuard = true;
  setTimeout(() => { fallbackGuard = false; }, 100);
  navigate(defaultRoute);
}

let fallbackGuard = false;

window.addEventListener('hashchange', dispatch);
