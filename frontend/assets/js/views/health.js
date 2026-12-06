/**
 * health.js — Diagnóstico completo explicable (Health Score).
 */
import { api } from '../core/api.js';
import { h, toast, skeleton } from '../core/ui.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Salud y diagnóstico'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn', onclick: (e) => run(e.target) }, 'Volver a comprobar'),
  ));
  const body = h('div', { class: 'stack' });
  container.appendChild(body);
  body.appendChild(skeleton(4));
  await run(container.querySelector('.btn'), body);
}

async function run(btn, body) {
  body.innerHTML = '';
  body.appendChild(skeleton(4));
  try {
    const res = await api.get('/api/health?run=1');
    body.innerHTML = '';
    const tone = { green: 'ok', yellow: 'warn', red: 'bad' }[res.status];
    body.appendChild(h('div', { class: 'card health-score' },
      h('div', { class: `ring ${tone}` , style: `--pct:${res.score}` }, h('div', { class: 'inner' }, `${res.score}`)),
      h('div', {},
        h('h2', { style: 'margin-bottom:2px' }, res.summary),
        h('div', { class: 'muted small' }, `Comprobado ${new Date(res.at).toLocaleString('es')} · la puntuación pondera ${res.checks.length} comprobaciones reales, no es arbitraria.`),
      ),
    ));
    const list = h('div', { class: 'card health-list' });
    body.appendChild(list);
    for (const c of res.checks) {
      const dotClass = c.status === 'ok' ? 'ok' : c.status === 'warn' ? 'warn' : c.status === 'fail' ? 'bad' : 'off';
      list.appendChild(h('div', { class: 'check' },
        h('span', { class: `dot ${dotClass}`, style: 'margin-top:6px' }),
        h('div', { class: 'grow' },
          h('div', {}, h('b', {}, c.title), h('span', { class: 'muted small' }, ` (${c.weight} pts)`)),
          h('div', { class: 'small' }, c.message),
          c.why ? h('div', { class: 'why' }, 'Por qué puede ocurrir: ', c.why) : null,
          c.fix ? h('div', { class: 'fix' }, 'Cómo solucionarlo: ', c.fix) : null,
        ),
      ));
    }
  } catch (e) {
    body.innerHTML = '';
    body.appendChild(h('div', { class: 'error-state' }, h('b', {}, e.message), e.fix ? h('div', { class: 'small' }, e.fix) : null));
  } finally {
    if (btn) btn.disabled = false;
  }
}
