/**
 * ui.js — Kit de UI: constructor DOM seguro (anti-XSS), toasts, modales,
 * confirmaciones destructivas, badges, estados vacíos y de error.
 */
'use strict';

/** Construye elementos de forma segura: el texto SIEMPRE se escapa. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v; // SOLO para plantillas internas controladas
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/* ------------------------------ Toasts ------------------------------ */

export function toast(severity, title, body = '', timeoutMs = 4200) {
  const icons = { ok: 'check', warn: 'alert', bad: 'x', info: 'info' };
  const t = h('div', { class: `toast ${severity}`, role: 'status' },
    h('span', { class: 'ic', style: `color:var(--${severity === 'info' ? 'info' : severity})`, html: icon(icons[severity] || 'info') }),
    h('div', {},
      h('b', {}, title),
      body ? h('div', { class: 'body' }, body) : null,
    ),
  );
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 320); }, timeoutMs);
}

/* ------------------------------ Modales ------------------------------ */

export function modal({ title, body, footer, wide = false, onClose = null }) {
  const root = document.getElementById('modal-root');
  const overlay = h('div', { class: 'modal-overlay' });
  const close = () => { overlay.remove(); if (onClose) onClose(); };
  const box = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' },
      h('h2', {}, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Cerrar', onclick: close, html: icon('x') }),
    ),
    h('div', { class: 'modal-body' }, body),
    footer && footer.length ? h('div', { class: 'modal-foot' }, footer) : null,
  );
  overlay.appendChild(box);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
  });
  root.appendChild(overlay);
  return { close, box };
}

/**
 * Confirmación destructiva: exige escribir un texto exacto (p. ej. el nombre
 * del mundo o RESTAURAR) antes de ejecutar. Nada destructivo es silencioso.
 */
export function confirmDanger({ title, message, confirmText, actionLabel = 'Confirmar', danger = true, onConfirm }) {
  const input = h('input', { type: 'text', placeholder: `Escribe ${confirmText} para confirmar`, autocomplete: 'off', spellcheck: 'false' });
  const btn = h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, disabled: true }, actionLabel);
  input.addEventListener('input', () => { btn.disabled = input.value.trim() !== confirmText; });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.innerHTML = '';
    btn.appendChild(h('span', { class: 'spin' }));
    btn.appendChild(document.createTextNode(' Procesando...'));
    try {
      await onConfirm();
      m.close();
    } catch (e) {
      btn.textContent = actionLabel;
      btn.disabled = false;
      toast('bad', 'No se pudo completar', e.message);
    }
  });
  const m = modal({
    title,
    body: h('div', {},
      h('p', { class: 'small', style: 'color:var(--text-2)' }, message),
      input,
    ),
    footer: [
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
      btn,
    ],
  });
}

/* ------------------------------ Piezas reutilizables ------------------------------ */

export function badge(tone, text) { return h('span', { class: `badge ${tone}` }, text); }

export function statusDot(status) {
  const { tone, label } = mapStatus(status);
  return h('span', { class: 'status-chip', 'data-status': status },
    h('span', { class: `dot ${tone}${status === 'running' ? ' pulse' : ''}` }),
    label,
  );
}

function mapStatus(status) {
  const map = {
    running: ['ok', 'En línea'],
    starting: ['warn', 'Iniciando'],
    stopping: ['warn', 'Deteniendo'],
    stopped: ['off', 'Detenido'],
    crashed: ['bad', 'Fallo'],
    recovering: ['warn', 'Recuperando'],
    crash_loop: ['bad', 'Fallos repetidos'],
  };
  return { tone: (map[status] || ['off', status])[0], label: (map[status] || ['off', status])[1] };
}

export function emptyState(iconName, title, hint, action) {
  return h('div', { class: 'empty' },
    h('div', { html: icon(iconName) }),
    h('b', {}, title),
    hint ? h('div', { class: 'small' }, hint) : null,
    action ? h('div', { class: 'mt' }, action) : null,
  );
}

export function errorState(err) {
  return h('div', { class: 'error-state' },
    h('b', {}, err && err.message ? err.message : 'Error inesperado'),
    err && err.why ? h('div', { class: 'small' }, 'Por qué: ' + err.why) : null,
    err && err.fix ? h('div', { class: 'small' }, 'Solución: ' + err.fix) : null,
  );
}

export function skeleton(count = 3) {
  return h('div', { class: 'stack' },
    Array.from({ length: count }, () => h('div', { class: 'skeleton card' })));
}

export function spinnerBtn(btn, loading, label) {
  btn.disabled = loading;
  btn.innerHTML = '';
  if (loading) btn.appendChild(h('span', { class: 'spin' }));
  if (label) btn.appendChild(document.createTextNode(' ' + label));
}

export function copyLine(text, label = 'Copiar') {
  const btn = h('button', { class: 'btn sm ghost', onclick: async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copiado';
      setTimeout(() => { btn.textContent = label; }, 1600);
    } catch {
      toast('warn', 'No se pudo copiar', 'Selecciona y copia manualmente.');
    }
  } }, label);
  return h('div', { class: 'copy-line' }, h('span', { class: 'grow' }, text), btn);
}

export function switchEl(checked, onChange, label, hint) {
  const input = h('input', { type: 'checkbox' });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'checkbox-row' },
    h('span', { class: 'switch' }, input, h('span', { class: 'track' }), h('span', { class: 'thumb' })),
    label ? h('span', { class: 'lbl' }, label, hint ? h('small', {}, hint) : null) : null,
  );
}

/* Iconos: reexportados para las vistas */
import { icon } from './icons.js';
export { icon };
