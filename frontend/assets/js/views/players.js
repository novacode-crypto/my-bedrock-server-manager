/**
 * players.js — Jugadores online, conocidos, historial, kick/ban, allowlist y operadores.
 */
import { api } from '../core/api.js';
import { store, fmtAgo, fmtDate } from '../core/store.js';
import { h, toast, confirmDanger, emptyState, icon, badge } from '../core/ui.js';

export async function render(container) {
  container.innerHTML = '';
  const isSuper = store.me.role === 'superadmin';
  container.appendChild(h('h1', {}, 'Jugadores'));
  const tabs = h('div', { class: 'row wrap mb' }, tabBtn('Online', true), tabBtn('Conocidos'), tabBtn('Allowlist'), tabBtn('Operadores'), tabBtn('Bloqueados'), tabBtn('Historial'));
  container.appendChild(tabs);
  const body = h('div', {});
  container.appendChild(body);
  paint('online');

  function tabBtn(label, active) {
    const b = h('button', { class: `btn sm ${active ? 'primary' : 'ghost'}` }, label);
    b.addEventListener('click', () => {
      tabs.querySelectorAll('.btn').forEach((x) => x.className = 'btn sm ghost');
      b.className = 'btn sm primary';
      paint(label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    });
    return b;
  }

  async function paint(section) {
    body.innerHTML = '';
    try {
      if (section === 'online') return await online(body);
      if (section === 'conocidos') return await known(body);
      if (section === 'allowlist') return await allowlist(body);
      if (section === 'operadores') return await operators(body);
      if (section === 'bloqueados') return await bans(body);
      if (section === 'historial') return await history(body);
    } catch (e) {
      body.appendChild(emptyState('alert', 'No disponible', e.message + (e.fix ? ' — ' + e.fix : '')));
    }
  }
}

async function online(body) {
  const res = await api.get('/api/players/online');
  if (!res.online.length) return body.appendChild(emptyState('users', 'Nadie conectado', 'Los jugadores aparecerán al entrar al servidor.'));
  const rows = res.online.map((p) => h('tr', {},
    h('td', {}, h('b', {}, p.name)),
    h('td', { class: 'mono' }, p.xuid),
    h('td', {}, fmtAgo(p.joinedAt)),
    h('td', { class: 'actions' },
      h('button', { class: 'btn sm', onclick: () => kick(p.name) }, 'Expulsar'),
      h('button', { class: 'btn sm danger', onclick: () => ban(p) }, 'Bloquear'),
    )));
  body.appendChild(tableWrap(['Jugador', 'XUID', 'Conectado', ''], rows));
  body.appendChild(h('p', { class: 'muted small' }, 'Expulsar usa el comando /kick real de Bedrock. Bloquear activa la lista del panel: BDS no tiene ban nativo, así que el panel lo expulsa automáticamente si reconecta.'));
}

async function kick(name) {
  try {
    await api.post('/api/players/kick', { name, reason: 'Expulsado por un administrador' });
    toast('ok', 'Expulsado', name);
  } catch (e) { toast('bad', 'No se pudo expulsar', e.message); }
}

function ban(p) {
  const reason = h('input', { type: 'text', value: 'Bloqueado por un administrador' });
  confirmDanger({
    title: `Bloquear a ${p.name}`,
    message: `Se registrará el bloqueo por XUID (${p.xuid}). Si reconecta, el panel lo expulsará automáticamente. Desbloquear es solo para SuperAdmin.`,
    confirmText: p.name,
    actionLabel: 'Bloquear',
    onConfirm: async () => { await api.post('/api/players/ban', { xuid: p.xuid, name: p.name, reason: reason.value }); toast('ok', 'Bloqueado', p.name); },
  });
}

async function known(body) {
  const res = await api.get('/api/players/known');
  if (!res.players.length) return body.appendChild(emptyState('users', 'Aún no hay jugadores conocidos', 'El xuid de un jugador se conoce tras su primera conexión al servidor.'));
  body.appendChild(tableWrap(['Jugador', 'XUID', 'Entradas', 'Última conexión'], res.players.map((p) => h('tr', {},
    h('td', {}, h('b', {}, p.name)),
    h('td', { class: 'mono' }, p.xuid),
    h('td', {}, String(p.joins || 0)),
    h('td', {}, fmtAgo(p.lastSeen)),
  ))));
}

async function allowlist(body) {
  const res = await api.get('/api/players/allowlist');
  const names = h('div', { class: 'row wrap' });
  for (const e of res.entries) {
    names.appendChild(h('span', { class: 'badge muted' }, e.name,
      h('button', { class: 'icon-btn', style: 'width:20px;height:20px;margin-left:2px', html: icon('x', 12), onclick: async () => {
        const next = res.entries.filter((x) => x.name !== e.name);
        await saveAllowlist(next);
        paint('allowlist');
      } })));
  }
  const add = h('input', { type: 'text', placeholder: 'gamertag exacto' });
  body.appendChild(h('p', { class: 'muted small' }, 'Con allow-list=true, solo los jugadores de esta lista pueden entrar. Se guarda en server/allowlist.json.'));
  body.appendChild(names);
  body.appendChild(h('div', { class: 'row mt' }, add,
    h('button', { class: 'btn primary', onclick: async () => {
      if (!add.value.trim()) return;
      await saveAllowlist([...res.entries, { name: add.value.trim(), ignoresPlayerLimit: false }]);
      paint('allowlist');
    } }, 'Añadir')));
}

async function saveAllowlist(entries) {
  try {
    await api.put('/api/players/allowlist', { entries });
    toast('ok', 'Allowlist actualizada', 'El servidor la aplica al iniciar; el panel intenta además la recarga en caliente.');
  } catch (e) { toast('bad', 'No se pudo guardar', e.message); }
}

async function operators(body) {
  const perms = await api.get('/api/players/permissions');
  const known = await api.get('/api/players/known');
  body.appendChild(h('p', { class: 'muted small' }, 'Los operadores (permissions.json) pueden usar comandos dentro del juego. Se asignan por XUID, que se conoce tras la primera conexión.'));
  const rows = perms.permissions.map((p) => {
    const sel = h('select', {},
      perms.levels.map((l) => h('option', { value: l, selected: p.permission === l }, l)));
    sel.addEventListener('change', async () => {
      try { await api.put('/api/players/permissions', { xuid: p.xuid, name: p.name, permission: sel.value }); toast('ok', 'Permiso actualizado'); }
      catch (e) { toast('bad', 'No se pudo actualizar', e.message); }
    });
    return h('tr', {},
      h('td', {}, h('b', {}, p.name || '(sin nombre)')),
      h('td', { class: 'mono' }, p.xuid),
      h('td', {}, sel));
  });
  body.appendChild(tableWrap(['Jugador', 'XUID', 'Permiso'], rows));
  const sel = h('select', {}, h('option', { value: '' }, '— jugador conocido —'),
    known.players.map((p) => h('option', { value: p.xuid }, `${p.name} (${p.xuid})`)));
  body.appendChild(h('div', { class: 'row mt' }, sel,
    h('button', { class: 'btn primary', onclick: async () => {
      if (!sel.value) return;
      const p = known.players.find((x) => x.xuid === sel.value);
      await api.put('/api/players/permissions', { xuid: sel.value, name: p.name, permission: 'operator' });
      paint('operadores');
    } }, 'Hacer operador')));
}

async function bans(body) {
  const res = await api.get('/api/players/bans');
  if (!res.bans.length) return body.appendChild(emptyState('ban', 'Nadie bloqueado'));
  const rows = res.bans.map((b) => h('tr', {},
    h('td', {}, h('b', {}, b.name || '(sin nombre)')),
    h('td', { class: 'mono' }, b.xuid),
    h('td', {}, b.reason),
    h('td', {}, fmtDate(b.at)),
    h('td', { class: 'actions' }, h('button', { class: 'btn sm', onclick: async () => {
      await api.post('/api/players/unban', { xuid: b.xuid });
      toast('ok', 'Desbloqueado');
    } }, 'Desbloquear'))));
  body.appendChild(tableWrap(['Jugador', 'XUID', 'Motivo', 'Desde', ''], rows));
}

async function history(body) {
  const res = await api.get('/api/players/history');
  if (!res.events.length) return body.appendChild(emptyState('history', 'Sin movimientos aún'));
  body.appendChild(tableWrap(['Cuándo', 'Evento', 'Jugador'], res.events.map((e) => h('tr', {},
    h('td', {}, fmtDate(e.ts)),
    h('td', {}, e.kind === 'join' ? h('span', { class: 'badge ok' }, 'entró') : h('span', { class: 'badge muted' }, 'salió')),
    h('td', {}, h('b', {}, e.name)),
  ))));
}

function tableWrap(head, rows) {
  return h('div', { class: 'table-wrap' },
    h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))),
      h('tbody', {}, rows)));
}
