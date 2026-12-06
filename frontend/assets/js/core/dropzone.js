/**
 * dropzone.js — Zona de arrastrar y soltar premium para importar archivos
 * (zips de servidor, .mcaddon/.mcpack...). Click, teclado o drag&drop; valida
 * la extensión antes de aceptar; muestra chips con nombre y tamaño; estados
 * visuales hover/drag-over/ocupado. Sin dependencias externas.
 *
 * Dos modos de uso:
 *  - Colecta (sin onFiles): guarda la selección hasta que el usuario pulsa una
 *    acción; el caller lee getFiles() y luego clear().
 *  - Instantáneo (con onFiles): cada drop/selección llama a onFiles(files) ya;
 *    el caller marca setBusy(true/false) mientras sube.
 */
import { h, icon, toast } from './ui.js';
import { fmtBytes } from './store.js';

export function dropzone({
  accept = '',
  multiple = false,
  iconName = 'upload',
  title = 'Arrastra tu archivo aquí',
  hint = 'o haz clic para elegirlo',
  validate = null,   // (file) => mensaje de error | null si pasa
  onChange = null,   // (files) => void — modo colecta
  onFiles = null,    // async (files) => void — modo instantáneo
}) {
  const input = h('input', { type: 'file', accept, style: 'display:none' });
  input.multiple = !!multiple;

  const iconBox = h('span', { class: 'dz-ic', html: icon(iconName, 24) });
  const chips = h('div', { class: 'dz-chips' });
  const busyMsg = h('span', { class: 'dz-busy-msg' }, 'Procesando...');
  const busyEl = h('div', { class: 'dz-busy hidden' }, h('span', { class: 'spin' }), busyMsg);
  const titleEl = h('b', { class: 'dz-title' }, title);
  const hintEl = h('span', { class: 'dz-hint' }, hint);

  const zone = h('div', {
    class: 'dropzone', role: 'button', tabindex: '0', 'aria-label': title,
  },
    h('div', { class: 'dz-inner' },
      iconBox,
      h('div', { class: 'dz-txt' }, titleEl, hintEl),
      multiple ? h('span', { class: 'dz-multi', title: 'Puedes soltar varios archivos a la vez' }, 'varios OK') : null,
    ),
    chips,
    busyEl,
    input,
  );

  let files = [];
  let busy = false;

  function repaintChips() {
    chips.innerHTML = '';
    for (const f of files) {
      chips.appendChild(h('span', { class: 'dz-chip' },
        h('span', { class: 'dz-chip-ic', html: icon('file', 14) }),
        h('span', { class: 'nm', title: f.name }, f.name),
        h('span', { class: 'sz' }, fmtBytes(f.size)),
        busy ? null : h('button', {
          type: 'button', class: 'dz-chip-x', 'aria-label': `Quitar ${f.name}`,
          onclick: (e) => { e.stopPropagation(); setFiles(files.filter((x) => x !== f)); },
          html: icon('x', 12),
        }),
      ));
    }
  }

  function setFiles(list) {
    files = list;
    repaintChips();
    if (onChange) onChange(files);
  }

  function setBusy(on, msg) {
    busy = !!on;
    zone.classList.toggle('is-busy', busy);
    busyEl.classList.toggle('hidden', !busy);
    if (msg) busyMsg.textContent = msg;
    if (busy) chips.classList.add('hidden');
    else { chips.classList.remove('hidden'); repaintChips(); }
  }

  function markRejected() {
    zone.classList.remove('dz-shake');
    void zone.offsetWidth; // reinicia la animación
    zone.classList.add('dz-shake');
    setTimeout(() => zone.classList.remove('dz-shake'), 500);
  }

  async function handle(fileList) {
    if (busy) return;
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    if (validate) {
      for (const f of arr) {
        const err = validate(f);
        if (err) { toast('warn', 'Archivo no admitido', `${f.name}: ${err}`); markRejected(); return; }
      }
    }
    if (onFiles) {
      try { await onFiles(arr); }
      catch { /* el caller informa el error con su toast */ }
      return;
    }
    setFiles(multiple ? [...files, ...arr] : [arr[0]]);
  }

  zone.addEventListener('click', (e) => { if (!busy && e.target.closest('.dz-chip-x') === null) input.click(); });
  zone.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); input.click(); }
  });
  input.addEventListener('change', () => { handle(input.files); input.value = ''; });

  let dragDepth = 0;
  zone.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; zone.classList.add('over'); });
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    zone.classList.remove('over');
    if (e.dataTransfer && e.dataTransfer.files) handle(e.dataTransfer.files);
  });

  repaintChips();
  return { el: zone, getFiles: () => files, setFiles, clear: () => setFiles([]), setBusy };
}
