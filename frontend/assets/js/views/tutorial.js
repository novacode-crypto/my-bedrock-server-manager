/**
 * tutorial.js — Guía / Tutorial integrado (30 capítulos offline en JSON local).
 * Progreso guardado por navegador (localStorage).
 */
import { api } from '../core/api.js';
import { store, markTutorialDone } from '../core/store.js';
import { h, emptyState, icon, badge } from '../core/ui.js';
import { navigate } from '../core/router.js';

let index = null;
let cache = {};

async function loadIndex() {
  if (index) return index;
  index = await api.get('/api/tutorial/index');
  return index;
}

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('h1', {}, 'Guía / Tutorial'));
  const idx = await loadIndex();
  const layout = h('div', { class: 'tutorial-layout' });
  container.appendChild(layout);

  // Índice lateral
  const toc = h('nav', { class: 'card tutorial-toc' });
  layout.appendChild(toc);
  toc.appendChild(h('div', { class: 'row', style: 'padding:4px 8px 10px' },
    h('b', {}, 'Capítulos'),
    h('span', { class: 'grow' }),
    h('span', { class: 'badge muted' }, `${idx.chapters.length} capítulos`),
  ));
  for (const group of idx.groups) {
    toc.appendChild(h('div', { class: 'nav-group', style: 'padding:8px 10px 2px' }, group.title));
    for (const cid of group.chapters) {
      const ch = idx.chapters.find((c) => c.id === cid);
      if (!ch) continue;
      const done = store.tutorialDone[cid] ? 'done' : '';
      toc.appendChild(h('a', { href: `#/tutorial/${cid}`, class: done, onclick: () => {} }, `${done ? '✓ ' : ''}${ch.title}`));
    }
  }

  // Capítulo inicial: el primero no completado
  const first = idx.chapters.find((c) => !store.tutorialDone[c.id]) || idx.chapters[0];
  const body = h('div', { class: 'tutorial-body' });
  layout.appendChild(body);
  await renderInto(body, first.id);
}

export async function renderChapter(container, params) {
  container.innerHTML = '';
  const idx = await loadIndex();
  const layout = h('div', { class: 'tutorial-layout' });
  container.appendChild(layout);
  const toc = h('nav', { class: 'card tutorial-toc' });
  layout.appendChild(toc);
  toc.appendChild(h('div', { class: 'row', style: 'padding:4px 8px 10px' },
    h('a', { href: '#/tutorial', class: 'btn sm ghost' }, '← Índice')));
  for (const group of idx.groups) {
    toc.appendChild(h('div', { class: 'nav-group', style: 'padding:8px 10px 2px' }, group.title));
    for (const cid of group.chapters) {
      const ch = idx.chapters.find((c) => c.id === cid);
      const done = store.tutorialDone[cid] ? 'done' : '';
      toc.appendChild(h('a', { href: `#/tutorial/${cid}`, class: done }, `${done ? '✓ ' : ''}${ch ? ch.title : cid}`));
    }
  }
  const body = h('div', { class: 'tutorial-body' });
  layout.appendChild(body);
  await renderInto(body, params.id);
}

async function renderInto(body, id) {
  body.innerHTML = '';
  try {
    if (!cache[id]) cache[id] = await api.get(`/api/tutorial/chapters/${id}`);
    const ch = cache[id];
    body.appendChild(h('div', { class: 'row wrap' },
      h('h1', { style: 'margin:0' }, ch.title),
      h('span', { class: 'grow' }),
      badge('muted', `${ch.minutes} min`),
      badge('accent', ch.level),
    ));
    body.appendChild(h('p', { class: 'muted small' }, ch.summary));

    for (const s of ch.sections) {
      if (s.type === 'text') body.appendChild(h('div', { class: 'section' }, ...s.body.split('\n\n').map((p) => h('p', {}, p))));
      else if (s.type === 'steps') body.appendChild(h('div', { class: 'section' },
        s.title ? h('b', {}, s.title) : null,
        h('ol', { class: 'steps' }, s.items.map((i) => h('li', {}, i))),
        s.note ? h('p', { class: 'muted small', style: 'margin-top:6px' }, s.note) : null));
      else if (s.type === 'warning') body.appendChild(h('div', { class: 'callout danger section' }, h('b', {}, s.title || 'Importante'), s.body));
      else if (s.type === 'tip') body.appendChild(h('div', { class: 'callout ok section' }, h('b', {}, 'Consejo'), s.body));
      else if (s.type === 'table') body.appendChild(h('div', { class: 'table-wrap section' },
        h('table', {},
          h('thead', {}, h('tr', {}, s.head.map((x) => h('th', {}, x)))),
          h('tbody', {}, s.rows.map((r) => h('tr', {}, r.map((cell) => h('td', {}, cell))))))));
    }

    const i = (await loadIndex()).chapters.findIndex((c) => c.id === id);
    const chapters = (await loadIndex()).chapters;
    const prev = chapters[i - 1];
    const next = chapters[i + 1];
    const footer = h('div', { class: 'row wrap mt' },
      prev ? h('a', { class: 'btn ghost', href: `#/tutorial/${prev.id}` }, '← ' + prev.title) : h('span'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn primary', onclick: () => { markTutorialDone(id); if (next) navigate(`/tutorial/${next.id}`); else navigate('/tutorial'); } },
        store.tutorialDone[id] ? 'Volver a leer' : 'Marcar como leído y continuar'),
    );
    body.appendChild(footer);
    if (!next) body.appendChild(h('div', { class: 'callout ok mt' }, h('b', {}, '¡Guía completada!'),
      ' Ya tienes lo esencial para administrar tu servidor con confianza. Consulta capítulos concretos cuando los necesites.'));
  } catch (e) {
    body.appendChild(emptyState('book', 'Capítulo no disponible', e.message));
  }
}
