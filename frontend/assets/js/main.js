/**
 * main.js — Arranque del SPA: sesión, layout (sidebar, topbar, barra móvil),
 * notificaciones y registro de vistas. Tema visual: claro estilo Minecraft.
 */
import { api, setCsrf } from './core/api.js';
import { store, subscribe, emit, statusLabel, fmtAgo } from './core/store.js';
import { h, toast, modal, emptyState, icon } from './core/ui.js';
import { register, dispatch, navigate, onCleanup } from './core/router.js';
import { connect, on } from './core/sse.js';

import * as authView from './views/auth.js';
import * as dashboard from './views/dashboard.js';
import * as worlds from './views/worlds.js';
import * as content from './views/content.js';
import * as players from './views/players.js';
import * as consoleView from './views/console.js';
import * as backups from './views/backups.js';
import * as downloads from './views/downloads.js';
import * as users from './views/users.js';
import * as settings from './views/settings.js';
import * as network from './views/network.js';
import * as health from './views/health.js';
import * as audit from './views/audit.js';
import * as tutorial from './views/tutorial.js';

const NAV = [
  { group: 'Principal' },
  { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', perm: null, mobile: true },
  { path: '/salud', label: 'Salud y diagnóstico', icon: 'activity' },
  { group: 'Servidor' },
  { path: '/mundos', label: 'Mundos', icon: 'globe', mobile: true },
  { path: '/contenido', label: 'Contenido', icon: 'package' },
  { path: '/jugadores', label: 'Jugadores', icon: 'users', mobile: true },
  { path: '/consola', label: 'Consola', icon: 'terminal', mobile: true },
  { path: '/backups', label: 'Backups', icon: 'database' },
  { path: '/descargar', label: 'Descargar servidor', icon: 'download', superadmin: true },
  { group: 'Sistema' },
  { path: '/red', label: 'Red LAN', icon: 'wifi' },
  { path: '/usuarios', label: 'Usuarios y permisos', icon: 'key', superadmin: true },
  { path: '/auditoria', label: 'Auditoría', icon: 'history', superadmin: true },
  { path: '/configuracion', label: 'Configuración', icon: 'settings', superadmin: true },
  { path: '/tutorial', label: 'Guía / Tutorial', icon: 'book' },
];

const TITLES = Object.fromEntries(NAV.filter(n => n.path).map(n => [n.path, n.label]));

/* ------------------------------ Layout ------------------------------ */

function buildLayout() {
  const app = document.getElementById('app');
  app.className = 'app-root app-shell';
  app.innerHTML = '';
  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar' });
  const main = h('div', { class: 'app-main-wrap' });
  const topbar = h('header', { class: 'topbar' });
  const content = h('main', { class: 'content', id: 'view' });
  main.appendChild(topbar);
  main.appendChild(content);
  const bottomNav = h('nav', { class: 'bottom-nav', 'aria-label': 'Navegación móvil' });
  app.appendChild(sidebar);
  app.appendChild(main);
  app.appendChild(bottomNav);

  // Sidebar
  sidebar.appendChild(h('div', { class: 'brand' },
    h('span', { class: 'logo', html: icon('server', 20) }),
    h('div', {}, h('b', {}, 'Bedrock Server Manager'), h('span', {}, 'Panel local v2.0')),
  ));
  for (const item of NAV) {
    if (item.group) { sidebar.appendChild(h('div', { class: 'nav-group' }, item.group)); continue; }
    if (item.superadmin && store.me.role !== 'superadmin') continue;
    const link = h('a', { href: '#' + item.path, class: 'nav-item', 'data-nav': item.path },
      h('span', { html: icon(item.icon) }), item.label);
    sidebar.appendChild(link);
  }
  sidebar.appendChild(h('div', { class: 'spacer' }));
  sidebar.appendChild(h('div', { class: 'sidebar-footer' },
    `IP local y guía en Red LAN · ${store.me.role === 'superadmin' ? 'SuperAdmin' : 'MiniAdmin'}`,
  ));

  // Topbar
  const burger = h('button', { class: 'icon-btn', 'aria-label': 'Menú', html: icon('menu'), onclick: () => {
    sidebar.classList.add('open');
    const bd = h('div', { class: 'sidebar-backdrop', onclick: () => { sidebar.classList.remove('open'); bd.remove(); } });
    document.body.appendChild(bd);
  } });
  const title = h('span', { class: 'title' }, TITLES[location.hash.replace('#', '')] || 'Dashboard');
  const chip = h('span', { class: 'status-chip', id: 'status-chip' });
  const bellWrap = h('div', { class: 'user-menu' });
  const bell = h('button', { class: 'icon-btn', 'aria-label': 'Notificaciones', html: icon('bell') });
  const bellDot = h('span', { class: 'bubble hidden' });
  bell.appendChild(bellDot);
  bellWrap.appendChild(bell);
  const userWrap = h('div', { class: 'user-menu' });
  const userBtn = h('button', { class: 'icon-btn', 'aria-label': 'Cuenta', html: icon('users') });
  const userMenu = h('div', { class: 'dropdown' },
    h('div', { class: 'who' }, h('b', {}, store.me.displayName || store.me.username), h('span', { class: 'small muted' }, store.me.role)),
    h('div', { class: 'sep' }),
    h('button', { class: 'item', onclick: () => { userMenu.classList.remove('open'); changePasswordDialog(); } }, h('span', { html: icon('key') }), 'Cambiar mi contraseña'),
    h('button', { class: 'item', onclick: async () => {
      try { await api.post('/api/auth/logout'); } catch { /* sesión ya muerta */ }
      location.reload();
    } }, h('span', { html: icon('power') }), 'Cerrar sesión'),
  );
  userBtn.addEventListener('click', () => userMenu.classList.toggle('open'));
  userWrap.appendChild(userBtn);
  userWrap.appendChild(userMenu);

  topbar.appendChild(burger);
  topbar.appendChild(title);
  topbar.appendChild(chip);
  topbar.appendChild(bellWrap);
  topbar.appendChild(userWrap);

  // Bottom nav móvil
  for (const item of NAV.filter(n => n.path && n.mobile)) {
    bottomNav.appendChild(h('a', { href: '#' + item.path, 'data-nav': item.path },
      h('span', { html: icon(item.icon, 20) }), item.label));
  }

  // Menú de notificaciones
  const panel = h('div', { class: 'dropdown notifications-panel', style: 'width:320px' });
  bellWrap.appendChild(panel);
  bell.addEventListener('click', async () => {
    panel.classList.toggle('open');
    if (!panel.classList.contains('open')) return;
    try {
      const res = await api.get('/api/notifications');
      store.notifications = res.items; store.unread = res.unread;
      renderBell(panel, bellDot);
    } catch (e) { toast('bad', 'No se pudieron cargar notificaciones', e.message); }
  });
  document.addEventListener('click', (e) => {
    if (!bellWrap.contains(e.target)) panel.classList.remove('open');
    if (!userWrap.contains(e.target)) userMenu.classList.remove('open');
  });

  updateStatusChip();
  highlightNav();
}

function renderBell(panel, dot) {
  panel.innerHTML = '';
  dot.classList.toggle('hidden', store.unread === 0);
  dot.textContent = store.unread;
  panel.appendChild(h('div', { class: 'row mb', style: 'padding:6px 8px 0' },
    h('b', {}, 'Notificaciones'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn sm ghost', onclick: async () => { await api.post('/api/notifications/read-all'); store.unread = 0; dot.classList.add('hidden'); renderBell(panel, dot); } }, 'Marcar leídas'),
  ));
  if (!store.notifications.length) panel.appendChild(h('div', { class: 'empty' }, h('b', {}, 'Sin notificaciones')));
  for (const n of store.notifications.slice(0, 20)) {
    panel.appendChild(h('div', { class: `notif ${n.read ? '' : 'unread'}` },
      h('span', { class: 'ic', html: icon(n.severity === 'error' ? 'alert' : n.severity === 'warn' ? 'alert' : n.severity === 'ok' ? 'check' : 'info', 16) }),
      h('div', { class: 'grow' }, h('b', {}, n.title), h('div', { class: 'body' }, n.body), h('time', {}, fmtAgo(n.ts))),
    ));
  }
}

export function updateStatusChip() {
  const chip = document.getElementById('status-chip');
  if (!chip || !store.me) return;
  const st = store.serverStatus;
  const { tone, label } = statusLabel(st ? st.status : 'stopped');
  chip.innerHTML = '';
  chip.appendChild(h('span', { class: `dot ${tone}${st && st.status === 'running' ? ' pulse' : ''}` }));
  chip.appendChild(document.createTextNode(label));
  if (st && st.status === 'running') chip.appendChild(document.createTextNode(` · ${st.playersOnline} jug.`));
}

function highlightNav() {
  const current = location.hash.replace('#', '').split('?')[0];
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.classList.toggle('active', el.dataset.nav === current);
    el.classList.toggle('active', el.dataset.nav === current);
  });
  const title = document.querySelector('.topbar .title');
  if (title) title.textContent = TITLES[current] || 'Dashboard';
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.classList.remove('open');
  const bd = document.querySelector('.sidebar-backdrop');
  if (bd) bd.remove();
}
window.addEventListener('hashchange', highlightNav);
subscribe(() => updateStatusChip());

/* ------------------------------ Cambio de contraseña ------------------------------ */

function changePasswordDialog() {
  const cur = h('input', { type: 'password', placeholder: 'Contraseña actual' });
  const next = h('input', { type: 'password', placeholder: 'Nueva contraseña (10+ caracteres, letras y números)' });
  const m = modal({
    title: 'Cambiar mi contraseña',
    body: h('div', {}, h('div', { class: 'field' }, h('label', {}, 'Actual'), cur), h('div', { class: 'field' }, h('label', {}, 'Nueva'), next)),
    footer: [
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'btn primary', onclick: async () => {
        try {
          await api.post('/api/users/me/password', { current: cur.value, next: next.value });
          toast('ok', 'Contraseña actualizada');
          m.close();
        } catch (e) { toast('bad', 'No se pudo cambiar', e.message); }
      } }, 'Guardar'),
    ],
  });
}

/* ------------------------------ Arranque ------------------------------ */

export function sessionExpired() {
  if (store.me === null) return;
  store.me = null;
  boot();
}
window.addEventListener('mbs-session-expired', () => sessionExpired());

async function boot() {
  const app = document.getElementById('app');
  try {
    const res = await api.get('/api/auth/me');
    store.me = res.user;
    setCsrf(res.csrf);
    store.me.superadmin = res.user.role === 'superadmin';
  } catch {
    store.me = null;
  }

  if (!store.me) {
    app.innerHTML = '';
    app.appendChild(await authView.render());
    return;
  }

  connect();
  try { const res = await api.get('/api/notifications'); store.notifications = res.items; store.unread = res.unread; } catch { /* sin problemas */ }

  // Registro de rutas
  register('/dashboard', dashboard.render);
  register('/salud', health.render);
  register('/mundos', worlds.render);
  register('/mundos/:id', worlds.renderDetail);
  register('/contenido', content.render);
  register('/jugadores', players.render);
  register('/consola', consoleView.render);
  register('/backups', backups.render);
  register('/descargar', downloads.render);
  register('/red', network.render);
  register('/usuarios', users.render);
  register('/auditoria', audit.render);
  register('/configuracion', settings.render);
  register('/tutorial', tutorial.render);
  register('/tutorial/:id', tutorial.renderChapter);

  buildLayout();
  await dispatch();
}

boot();

// Exponer para consola SSE
on('log:line', () => {});
