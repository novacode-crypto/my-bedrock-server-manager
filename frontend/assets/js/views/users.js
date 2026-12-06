/**
 * users.js — Gestión de usuarios y permisos granulares (RBAC) para SuperAdmin.
 */
import { api } from '../core/api.js';
import { store, fmtDate } from '../core/store.js';
import { h, toast, confirmDanger, emptyState, icon, badge, modal } from '../core/ui.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Usuarios y permisos'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn primary', onclick: () => createDialog() }, h('span', { html: icon('plus', 16) }), 'Nuevo usuario'),
  ));
  container.appendChild(h('p', { class: 'muted small', style: 'margin:-6px 0 14px' },
    'SuperAdmin tiene control total. MiniAdmin recibe permisos casilla a casilla; jamás podrá borrar mundos, restaurar backups críticos, tocar usuarios, firewall ni ejecutar comandos del sistema operativo.'));

  const list = h('div', { class: 'stack' });
  container.appendChild(list);
  await paint();

  async function paint() {
    list.innerHTML = '';
    const res = await api.get('/api/users');
    for (const u of res.users) list.appendChild(userCard(u, res.permCatalog, paint));
  }

  function userCard(u, catalog, repaint) {
    const self = store.me.username === u.username;
    const perms = h('div', { class: 'grid cols-2', style: 'margin-top:10px' });
    if (u.role === 'miniadmin') {
      for (const group of catalog) {
        const box = h('div', { class: 'card', style: 'box-shadow:none' });
        box.appendChild(h('b', { class: 'small' }, group.group));
        for (const item of group.items) {
          const cb = h('input', { type: 'checkbox' });
          cb.checked = !!(u.perms && u.perms[item.id]);
          cb.addEventListener('change', async () => {
            const next = { ...(u.perms || {}), [item.id]: cb.checked };
            try {
              const res = await api.patch(`/api/users/${u.username}`, { perms: next });
              u.perms = res.user.perms;
              toast('ok', 'Permiso actualizado', item.label);
            } catch (e) { toast('bad', 'No se pudo actualizar', e.message); cb.checked = !cb.checked; }
          });
          box.appendChild(h('label', { class: 'checkbox-row' }, cb, h('span', { class: 'lbl' }, item.label)));
        }
        perms.appendChild(box);
      }
    } else {
      perms.appendChild(h('div', { class: 'muted small' }, 'Rol con control total del panel (todas las acciones, updates, firewall, usuarios, auditoría).'));
    }

    return h('div', { class: 'card' },
      h('div', { class: 'row wrap' },
        h('div', { class: 'grow' },
          h('h3', { style: 'margin-bottom:0' }, u.username, self ? h('span', { class: 'muted small' }, ' (tú)') : null),
          h('div', { class: 'muted small' }, `creado ${fmtDate(u.createdAt)}${u.lastLoginAt ? ' · última conexión ' + fmtDate(u.lastLoginAt) : ''}`),
        ),
        u.role === 'superadmin' ? badge('accent', 'SuperAdmin') : badge('muted', 'MiniAdmin'),
        u.disabled ? badge('bad', 'deshabilitado') : null,
        h('button', { class: 'btn sm', onclick: () => resetPassword(u) }, 'Contraseña'),
        h('button', { class: 'btn sm ghost', onclick: async () => {
          try { await api.patch(`/api/users/${u.username}`, { disabled: !u.disabled }); repaint(); }
          catch (e) { toast('bad', 'No se pudo cambiar', e.message); }
        } }, u.disabled ? 'Habilitar' : 'Deshabilitar'),
        !self ? h('button', { class: 'btn sm danger ghost', onclick: () => {
          confirmDanger({
            title: `Eliminar usuario ${u.username}`,
            message: 'La cuenta dejará de existir y sus sesiones se cerrarán.',
            confirmText: u.username, actionLabel: 'Eliminar',
            onConfirm: async () => { await api.del(`/api/users/${u.username}`); toast('ok', 'Usuario eliminado'); repaint(); },
          });
        } }, 'Eliminar') : null,
      ),
      perms,
    );
  }

  function resetPassword(u) {
    const pw = h('input', { type: 'password', placeholder: 'Nueva contraseña (10+ con letras y números)' });
    const m = modalPw(pw, async () => {
      try {
        await api.patch(`/api/users/${u.username}`, { password: pw.value });
        toast('ok', 'Contraseña restablecida', 'Las sesiones de ese usuario se cerraron.');
        return true;
      } catch (e) { toast('bad', 'No se pudo cambiar', e.message); return false; }
    }, `Restablecer contraseña de ${u.username}`);
  }

  function createDialog() {
    const username = h('input', { type: 'text', placeholder: 'nombre de usuario' });
    const pw = h('input', { type: 'password', placeholder: 'contraseña inicial' });
    const role = h('select', {},
      h('option', { value: 'miniadmin' }, 'MiniAdmin (permisos limitados)'),
      h('option', { value: 'superadmin' }, 'SuperAdmin (control total)'));
    const m = modalPw2(username, pw, role);
  }

  function modalPw(pw, fn, title) {
    const m = modal({
      title,
      body: h('div', { class: 'field' }, h('label', {}, 'Nueva contraseña'), pw),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'btn primary', onclick: async () => { if (await fn()) m.close(); } }, 'Guardar'),
      ],
    });
    return m;
  }

  function modalPw2(username, pw, role) {
    const m = modal({
      title: 'Nuevo usuario',
      body: h('div', {},
        h('div', { class: 'field' }, h('label', {}, 'Usuario'), username),
        h('div', { class: 'field' }, h('label', {}, 'Contraseña inicial'), pw),
        h('div', { class: 'field' }, h('label', {}, 'Rol'), role)),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'btn primary', onclick: async () => {
          try {
            const res = await api.post('/api/users', {
              username: username.value.trim(), password: pw.value, role: role.value,
              perms: role.value === 'miniadmin' ? undefined : undefined,
            });
            toast('ok', 'Usuario creado', `${res.user.username} (${res.user.role})`);
            m.close(); paint();
          } catch (e) { toast('bad', 'No se pudo crear', e.message); }
        } }, 'Crear'),
      ],
    });
  }
}
