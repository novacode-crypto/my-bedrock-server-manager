/**
 * console.js — Consola web en tiempo real: SSE, filtros, búsqueda, autoscroll
 * e historial de comandos. Los comandos van SOLO al stdin del proceso Bedrock.
 */
import { api, getCsrf } from '../core/api.js';
import { h, toast, emptyState, badge } from '../core/ui.js';
import { on } from '../core/sse.js';
import { onCleanup } from '../core/router.js';

let pushLine = null; // lo registra la vista activa

export function registerLineSink(fn) { pushLine = fn; }

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Consola'),
    h('span', { class: 'badge muted' }, 'stdin del proceso Bedrock · nunca del sistema operativo'),
    h('span', { class: 'grow' }),
  ));

  const filters = h('div', { class: 'console-filters' });
  const term = h('div', { class: 'terminal', 'aria-label': 'Salida de consola', role: 'log' });
  const input = h('input', { type: 'text', placeholder: 'Comando Bedrock (ej. list, say hola, difficulty normal)', spellcheck: 'false', autocomplete: 'off' });
  const send = h('button', { class: 'btn primary' }, 'Enviar');

  container.appendChild(filters);
  container.appendChild(term);
  const inputRow = h('div', { class: 'console-input' }, input, send);
  container.appendChild(inputRow);
  const hint = h('p', { class: 'muted small mt' });
  container.appendChild(hint);

  const state = { levels: { INFO: true, WARN: true, ERROR: true, OTHER: true }, q: '', autoscroll: true, lines: [] };

  // Filtros
  const levelChk = {};
  for (const lvl of ['INFO', 'WARN', 'ERROR', 'OTROS']) {
    const key = lvl === 'OTROS' ? 'OTHER' : lvl;
    const cb = h('input', { type: 'checkbox' });
    cb.checked = state.levels[key];
    cb.addEventListener('change', () => { state.levels[key] = cb.checked; repaint(); });
    levelChk[key] = cb;
    filters.appendChild(h('label', { class: 'chk' }, cb, lvl));
  }
  const search = h('input', { type: 'search', placeholder: 'Buscar en la salida...', style: 'max-width:220px' });
  search.addEventListener('input', () => { state.q = search.value.toLowerCase(); repaint(); });
  filters.appendChild(search);
  const autoCb = h('input', { type: 'checkbox' });
  autoCb.checked = true;
  autoCb.addEventListener('change', () => { state.autoscroll = autoCb.checked; });
  filters.appendChild(h('label', { class: 'chk' }, autoCb, 'Autoscroll'));
  const clearBtn = h('button', { class: 'btn sm ghost' }, 'Limpiar vista');
  clearBtn.addEventListener('click', () => { term.innerHTML = ''; state.lines = []; });
  filters.appendChild(clearBtn);

  function addLine(l) {
    state.lines.push(l);
    if (state.lines.length > 1500) state.lines.splice(0, 300);
    if (match(l)) appendDom(l);
    if (state.autoscroll) term.scrollTop = term.scrollHeight;
  }

  function match(l) {
    const lvl = ['INFO', 'WARN', 'ERROR'].includes(l.level) ? l.level : 'OTHER';
    if (!state.levels[lvl]) return false;
    if (state.q && !l.text.toLowerCase().includes(state.q)) return false;
    return true;
  }

  function appendDom(l) {
    term.appendChild(h('div', { class: `line ${l.level}` },
      h('span', { class: 'ts' }, new Date(l.ts).toLocaleTimeString('es') + '  '),
      l.text));
    while (term.children.length > 1600) term.firstChild.remove();
  }

  function repaint() {
    term.innerHTML = '';
    for (const l of state.lines) if (match(l)) appendDom(l);
    if (state.autoscroll) term.scrollTop = term.scrollHeight;
  }

  // Historial inicial
  try {
    const res = await api.get('/api/console/history');
    for (const l of res.lines) { state.lines.push(l); if (match(l)) appendDom(l); }
    term.scrollTop = term.scrollHeight;
    const running = res.status === 'running';
    input.disabled = !running;
    send.disabled = !running;
    hint.textContent = running
      ? 'Consejo: escribe "help" para ver comandos. Tus comandos se entregan al stdin de Bedrock; el navegador NO ejecuta nada del sistema operativo.'
      : 'El servidor está detenido: la consola muestra el historial. Inicia el servidor para enviar comandos.';
  } catch { /* sin sesión */ }

  // SSE
  const off = on('log:line', addLine);
  onCleanup(() => off());

  // Envío con historial por flechas
  const history = [];
  let histPos = -1;
  const doSend = async () => {
    const cmd = input.value.trim();
    if (!cmd) return;
    try {
      await api.post('/api/console/command', { command: cmd });
      history.unshift(cmd);
      if (history.length > 50) history.pop();
      histPos = -1;
      input.value = '';
      addLine({ ts: new Date().toISOString(), level: 'INFO', text: `[panel] enviado: ${cmd}` });
    } catch (e) {
      toast('bad', 'Comando rechazado', e.message + (e.fix ? ' — ' + e.fix : ''));
    }
  };
  send.addEventListener('click', doSend);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSend();
    if (e.key === 'ArrowUp' && history.length) { histPos = Math.min(histPos + 1, history.length - 1); input.value = history[histPos]; }
    if (e.key === 'ArrowDown') { histPos = Math.max(histPos - 1, -1); input.value = histPos === -1 ? '' : history[histPos]; }
  });
}
