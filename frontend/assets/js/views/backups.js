/**
 * backups.js — Backup Manager: listado con filtros, creación, verificación,
 * restauración segura, exportación, borrado y retención.
 */
import { api } from '../core/api.js';
import { store, fmtBytes, fmtDate } from '../core/store.js';
import { h, toast, confirmDanger, emptyState, icon, badge } from '../core/ui.js';

const LABEL_TONE = { Manual: 'accent', Automatic: 'muted', 'Before Update': 'warn', 'Before Content Change': 'muted', Recovery: 'ok' };

export async function render(container) {
  container.innerHTML = '';
  const isSuper = store.me.role === 'superadmin';

  const head = h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Backups'),
    h('span', { class: 'grow' }),
  );
  container.appendChild(head);

  const toolbar = h('div', { class: 'row wrap mb' });
  container.appendChild(toolbar);
  const filterWorld = h('input', { type: 'search', placeholder: 'Filtrar por mundo', style: 'max-width:200px' });
  const filterLabel = h('select', {},
    h('option', { value: '' }, 'Todas las etiquetas'),
    Object.keys(LABEL_TONE).map((l) => h('option', { value: l }, l)));
  toolbar.appendChild(filterWorld);
  toolbar.appendChild(filterLabel);

  // Crear backup (superadmin o permiso)
  if (isSuper || (store.me.perms && store.me.perms['backups.create'])) {
    const worlds = await api.get('/api/worlds').catch(() => ({ worlds: [] }));
    const scope = h('select', {},
      h('option', { value: 'world' }, 'Backup de un mundo'),
      h('option', { value: 'config' }, 'Backup de configuración'),
      h('option', { value: 'full' }, 'Completo (mundos + config)'));
    const worldSel = h('select', {}, worlds.worlds.filter((w) => w.generated).map((w) => h('option', { value: w.id }, w.displayName)));
    const consistent = h('input', { type: 'checkbox' });
    const createBtn = h('button', { class: 'btn primary' }, h('span', { html: icon('save', 16) }), 'Crear backup');
    createBtn.addEventListener('click', async () => {
      createBtn.disabled = true;
      try {
        const res = await api.post('/api/backups', {
          scope: scope.value,
          worldSlug: scope.value === 'world' ? worldSel.value : null,
          label: 'Manual',
          consistent: consistent.checked,
        });
        toast('ok', 'Backup creado', `${res.backup.file} · ${fmtBytes(res.backup.size)} · integridad verificada`);
        paint();
      } catch (e) { toast('bad', 'Backup fallido', e.message); }
      createBtn.disabled = false;
    });
    toolbar.appendChild(scope);
    toolbar.appendChild(worldSel);
    toolbar.appendChild(h('label', { class: 'chk' }, consistent, 'consistente (parada breve)'));
    toolbar.appendChild(createBtn);
  }

  // Retención
  const retention = h('span', { class: 'muted small' });
  toolbar.appendChild(retention);
  try {
    const r = await api.get('/api/backups/retention');
    retention.textContent = `Retención: conservar ${r.keepPerWorld} por mundo (Before Update y Recovery protegidos)`;
    if (isSuper) {
      const edit = h('button', { class: 'btn sm ghost' }, 'Editar');
      edit.addEventListener('click', () => {
        const n = h('input', { type: 'number', min: '1', max: '100', value: r.keepPerWorld, style: 'max-width:80px' });
        confirmDanger({
          title: 'Retención de backups',
          message: 'Conservar los N backups más recientes por mundo. Las etiquetas Before Update y Recovery nunca se autodescartan.',
          confirmText: 'GUARDAR', actionLabel: 'Guardar', danger: false,
          onConfirm: async () => {
            await api.put('/api/backups/retention', { keepPerWorld: parseInt(n.value, 10) });
            toast('ok', 'Retención aplicada');
          },
        }).box.querySelector('.modal-body').appendChild(n);
      });
      toolbar.appendChild(edit);
    }
  } catch { /* sin sesión */ }

  const list = h('div', { class: 'stack' });
  container.appendChild(list);

  filterWorld.addEventListener('input', paint);
  filterLabel.addEventListener('change', paint);
  await paint();

  async function paint() {
    list.innerHTML = '';
    const params = new URLSearchParams();
    if (filterWorld.value) params.set('world', filterWorld.value.trim());
    if (filterLabel.value) params.set('label', filterLabel.value);
    const res = await api.get('/api/backups' + (params.toString() ? '?' + params.toString() : ''));
    list.appendChild(h('div', { class: 'muted small' }, `${res.count} backups · ocupan ${fmtBytes(res.totalSize)}`));
    if (!res.items.length) return list.appendChild(emptyState('database', 'Sin backups todavía', 'Crea el primero: es tu red de seguridad antes de updates, cambios de mundo o add-ons.'));
    const rows = res.items.map((b) => h('tr', {},
      h('td', {}, h('div', {}, h('b', {}, b.file)), h('span', { class: 'muted small' }, fmtDate(b.createdAt))),
      h('td', {}, badge(LABEL_TONE[b.label] || 'muted', b.label)),
      h('td', {}, b.world || 'config'),
      h('td', {}, fmtBytes(b.size)),
      h('td', {}, b.integrity === 'ok' ? h('span', { class: 'badge ok' }, 'CRC ok') : h('span', { class: 'badge bad' }, 'falló')),
      h('td', { class: 'actions' },
        h('button', { class: 'btn sm ghost', onclick: async () => {
          const r = await api.post(`/api/backups/${b.id}/verify`);
          toast(r.integrity === 'ok' ? 'ok' : 'bad', r.integrity === 'ok' ? 'Integridad verificada' : 'Verificación fallida', `${r.files || 0} archivos · sha256 ${r.sha256 ? r.sha256.slice(0, 12) + '…' : ''}`);
          paint();
        } }, 'Verificar'),
        h('a', { class: 'btn sm ghost', href: `/api/backups/${b.id}/export` }, 'Exportar'),
        isSuper ? h('button', { class: 'btn sm', onclick: () => restore(b) }, 'Restaurar') : null,
        isSuper ? h('button', { class: 'btn sm danger ghost', onclick: () => del(b) }, 'Borrar') : null,
      )));
    list.appendChild(h('div', { class: 'table-wrap' },
      h('table', {}, h('thead', {}, h('tr', {}, ['Backup', 'Etiqueta', 'Mundo', 'Tamaño', 'Integridad', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, rows))));
  }

  function restore(b) {
    confirmDanger({
      title: `Restaurar ${b.world}`,
      message: `El mundo "${b.world}" se reemplazará por el contenido de este backup (${b.file}). El panel detiene el servidor, protege el estado actual con un backup Recovery automático y reinicia al terminar. Escribe RESTAURAR.`,
      confirmText: 'RESTAURAR',
      actionLabel: 'Restaurar',
      onConfirm: async () => {
        toast('info', 'Restauración en curso', 'El servidor se detendrá; sigue la Consola.');
        try {
          const res = await api.post(`/api/backups/${b.id}/restore`, { confirmText: 'RESTAURAR' });
          toast('ok', 'Restauración completada', res.serverStarted ? 'Servidor rearrancado.' : 'El servidor estaba detenido; inícialo cuando quieras.');
        } catch (e) { toast('bad', 'Restauración fallida', e.message + (e.fix ? ' — ' + e.fix : '')); }
      },
    });
  }

  function del(b) {
    confirmDanger({
      title: 'Eliminar backup',
      message: `Se borrará ${b.file} (${fmtBytes(b.size)}) de forma permanente.`,
      confirmText: 'ELIMINAR',
      actionLabel: 'Eliminar',
      onConfirm: async () => { await api.del(`/api/backups/${b.id}`); toast('ok', 'Backup eliminado'); paint(); },
    });
  }
}
