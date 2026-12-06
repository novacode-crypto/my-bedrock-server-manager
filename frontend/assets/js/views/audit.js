/**
 * audit.js — Registro de auditoría con filtros y exportación.
 */
import { api } from '../core/api.js';
import { fmtDate } from '../core/store.js';
import { h, emptyState, badge } from '../core/ui.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Auditoría'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn', onclick: () => exportCsv() }, 'Exportar CSV'),
  ));
  container.appendChild(h('p', { class: 'muted small', style: 'margin:-6px 0 14px' },
    'Quién hizo qué, cuándo y con qué resultado. Se guarda en data/audit/ como JSONL diario.'));

  const filters = h('div', { class: 'row wrap mb' });
  container.appendChild(filters);
  const fUser = h('input', { type: 'search', placeholder: 'Usuario', style: 'max-width:150px' });
  const fAction = h('input', { type: 'search', placeholder: 'Acción (ej. backup)', style: 'max-width:180px' });
  const fResult = h('select', {},
    h('option', { value: '' }, 'Todos los resultados'),
    h('option', { value: 'ok' }, 'ok'),
    h('option', { value: 'denied' }, 'denied'));
  const fLimit = h('select', {},
    h('option', { value: '100' }, '100 entradas'),
    h('option', { value: '300', selected: true }, '300 entradas'),
    h('option', { value: '500' }, '500 entradas'));
  filters.appendChild(fUser); filters.appendChild(fAction); filters.appendChild(fResult); filters.appendChild(fLimit);
  const list = h('div', {});
  container.appendChild(list);

  [fUser, fAction, fResult, fLimit].forEach((el) => {
    el.addEventListener('change', paint);
    el.addEventListener('input', debounce(paint, 300));
  });
  await paint();

  async function paint() {
    const params = new URLSearchParams();
    if (fUser.value.trim()) params.set('user', fUser.value.trim());
    if (fAction.value.trim()) params.set('action', fAction.value.trim());
    if (fResult.value) params.set('result', fResult.value);
    params.set('limit', fLimit.value);
    const res = await api.get('/api/audit?' + params.toString());
    list.innerHTML = '';
    if (!res.items.length) return list.appendChild(emptyState('history', 'Sin entradas para estos filtros'));
    const tone = (r) => r === 'ok' ? 'ok' : r === 'denied' ? 'warn' : 'bad';
    list.appendChild(h('div', { class: 'table-wrap' },
      h('table', {},
        h('thead', {}, h('tr', {}, ['Hora', 'Usuario', 'Rol', 'Acción', 'Objetivo', 'Resultado', 'Detalles'].map((x) => h('th', {}, x)))),
        h('tbody', {}, res.items.map((e) => h('tr', {},
          h('td', { class: 'mono' }, new Date(e.ts).toLocaleTimeString('es')),
          h('td', {}, h('b', {}, e.user)),
          h('td', { class: 'muted small' }, e.role),
          h('td', { class: 'mono' }, e.action),
          h('td', {}, e.target || '—'),
          h('td', {}, badge(tone(e.result), e.result)),
          h('td', { class: 'muted small' }, e.details || ''),
        ))))));
  }

  async function exportCsv() {
    const params = new URLSearchParams();
    if (fUser.value.trim()) params.set('user', fUser.value.trim());
    if (fAction.value.trim()) params.set('action', fAction.value.trim());
    params.set('limit', '500');
    const res = await api.get('/api/audit?' + params.toString());
    const rows = [['ts', 'user', 'role', 'action', 'target', 'result', 'details', 'ip']];
    for (const e of res.items) rows.push([e.ts, e.user, e.role, e.action, e.target, e.result, e.details, e.ip]);
    const csv = rows.map((r) => r.map((v) => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'auditoria-panel.csv';
    a.click();
  }
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
