/**
 * downloads.js — Sección "Descargar servidor": catálogo de versiones oficiales
 * de Bedrock Dedicated Server desde espejos verificados, con dropdown estilizado,
 * verificación SHA-256 e instalación guiada con progreso en vivo.
 * Solo SuperAdmin (mismo permiso updates.apply que las actualizaciones).
 */
import { api } from '../core/api.js';
import { fmtBytes } from '../core/store.js';
import { h, toast, confirmDanger, icon, badge, modal, spinnerBtn } from '../core/ui.js';
import { dropzone } from '../core/dropzone.js';
import { on } from '../core/sse.js';
import { onCleanup } from '../core/router.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('h1', {}, 'Descargar servidor'));
  const wrap = h('div', { class: 'stack' });
  container.appendChild(wrap);

  /* ---------- Explicación ---------- */
  const info = h('div', { class: 'callout ok' },
    h('b', {}, 'Versiones oficiales desde espejos verificados'),
    h('div', { class: 'small' },
      'El panel consulta el índice público de versiones de Bedrock Dedicated Server en espejos verificados (GitHub y su espejo jsDelivr), y la descarga SIEMPRE se hace desde el servidor oficial de minecraft.net. Antes de instalar se verifica la huella SHA-256 del paquete. Si ya tienes un servidor, se crea un backup "Before Update" y se conservan tus mundos, server.properties y permissions.json.'),
  );
  wrap.appendChild(info);

  /* ---------- Estado inicial ---------- */
  const installedRow = h('div', { class: 'row wrap' });
  wrap.appendChild(h('div', { class: 'card' }, installedRow));

  /* ---------- Barra de progreso (SSE) ---------- */
  const bar = h('div', { class: 'progress hidden' }, h('div', { class: 'bar', style: 'width:0%' }));
  const msg = h('div', { class: 'muted small' });
  const progressWrap = h('div', { class: 'card hidden' }, h('h2', {}, 'Progreso de la instalación'), bar, msg);
  wrap.appendChild(progressWrap);
  const off = on('update:progress', (p) => {
    progressWrap.classList.remove('hidden');
    bar.classList.remove('hidden');
    bar.querySelector('.bar').style.width = `${p.pct}%`;
    msg.textContent = p.message || '';
    if (p.phase === 'done' || p.phase === 'error') setTimeout(refreshInstalled, 1500);
  });
  onCleanup(() => off());

  /* ---------- Selector de versión ---------- */
  const selectorCard = h('div', { class: 'card' });
  wrap.appendChild(selectorCard);

  /* ---------- Subir un zip descargado manualmente (sin Internet) ---------- */
  const manualCard = h('div', { class: 'card' });
  wrap.appendChild(manualCard);
  manualCard.appendChild(h('h2', {}, 'Subir un zip del servidor descargado manualmente'));
  manualCard.appendChild(h('p', { class: 'muted small' },
    'Si ya bajaste el paquete oficial (bedrock-server-X.Y.Z.zip) por tu cuenta, suéltalo aquí: el panel comprueba que sea el zip oficial (ejecutable + integridad) y lo instala. No necesita Internet ni el catálogo de versiones.'));
  const instNameIn = h('input', { type: 'text', placeholder: 'Ej. Servidor viejo (celulares 1.21)', maxlength: '40', autocomplete: 'off', spellcheck: 'false' });
  const zipZone = dropzone({
    accept: '.zip',
    iconName: 'server',
    title: 'Suelta aquí el zip oficial del servidor (bedrock-server-*.zip)',
    hint: 'o haz clic para elegirlo desde tu equipo',
    validate: (f) => (/\.zip$/i.test(f.name) ? null : 'solo archivos .zip del servidor oficial'),
  });
  manualCard.appendChild(h('div', { class: 'stack mt' },
    zipZone.el,
    h('div', { class: 'field' }, h('label', {}, 'Nombre de la instancia nueva'), instNameIn),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', onclick: () => uploadZip('instance') }, 'Crear instancia nueva con este zip'),
      h('button', { class: 'btn', onclick: () => uploadZip('active') }, 'Instalar en la instancia activa (conserva mundos)'),
    ),
    h('p', { class: 'muted small' },
      'Crear instancia nueva = instalación limpia e independiente (propios mundo y puertos). Instalar en la activa = sustituye los binarios conservando mundos, server.properties y permissions.json (con backup "Before Update").'),
  ));

  async function uploadZip(mode) {
    const file = zipZone.getFiles()[0];
    if (!file) { toast('warn', 'Falta el zip', 'Arrastra el paquete oficial a la zona de arriba o haz clic en ella para elegirlo.'); return; }
    if (installing) return;
    if (mode === 'instance' && !instNameIn.value.trim()) { toast('warn', 'Falta el nombre', 'Ponle un nombre a la instancia nueva.'); return; }
    confirmDanger({
      title: mode === 'instance' ? `Crear instancia con ${file.name}` : `Instalar ${file.name} en la instancia activa`,
      message: mode === 'instance'
        ? 'Se validará el paquete (ejecutable + integridad) y se creará una instancia independiente con su propio mundo y sus puertos. La instancia activa no se toca.'
        : 'Procedimiento seguro: backup "Before Update" → se sustituyen los binarios conservando mundos, server.properties y permissions.json.',
      confirmText: mode === 'instance' ? 'INSTALAR' : 'ACTUALIZAR', actionLabel: 'Subir e instalar', danger: false,
      onConfirm: async () => {
        installing = true;
        progressWrap.classList.remove('hidden');
        msg.textContent = 'Subiendo el paquete y validando...';
        zipZone.setBusy(true, `Subiendo ${file.name} (${fmtBytes(file.size)}) y validando...`);
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (mode === 'instance') {
            await api.rawPost('/api/instances/from-zip', bytes, 'application/zip', file.name,
              { 'X-Instance-Name': instNameIn.value.trim(), 'X-Confirm': 'INSTALAR' });
            toast('ok', 'Instancia creada desde el zip', 'Actívala desde Dashboard → Servidores (instancias).');
          } else {
            await api.rawPost('/api/updates/apply-manual', bytes, 'application/zip', file.name, { 'X-Confirm': 'ACTUALIZAR' });
            toast('ok', 'Paquete manual instalado', 'La instancia activa usa ya los binarios del zip subido.');
          }
          zipZone.clear();
          await refreshInstalled();
        } catch (e) {
          toast('bad', 'No se pudo instalar el zip', e.message + (e.fix ? ' — ' + e.fix : ''));
        } finally {
          installing = false;
          msg.textContent = '';
          zipZone.setBusy(false);
        }
      },
    });
  }

  let catalog = null;       // { release: [...], preview: [...], source, checkedAt, offline, cached }
  let channel = 'release';  // 'release' | 'preview'
  let selected = null;      // versión seleccionada (string)
  let detail = null;        // detalle verificado de la versión seleccionada
  let installing = false;

  // Pestañas de canal
  const tabStable = h('button', { class: 'btn seg-on', onclick: () => setChannel('release') }, 'Estables');
  const tabPreview = h('button', { class: 'btn', onclick: () => setChannel('preview') }, 'Previews (beta)');
  function setChannel(ch) {
    channel = ch;
    tabStable.classList.toggle('seg-on', ch === 'release');
    tabPreview.classList.toggle('seg-on', ch === 'preview');
    selected = null; detail = null;
    paintOptions();
    paintDetails();
  }
  const refreshBtn = h('button', { class: 'btn', html: `${icon('refresh', 14)} Actualizar lista`, onclick: async (e) => {
    e.target.disabled = true;
    try { catalog = await api.get('/api/updates/versions?refresh=1'); paintMeta(); paintOptions(); toast('ok', 'Lista actualizada', `Fuente: ${catalog.source}`); }
    catch (er) { toast('bad', 'No se pudo actualizar la lista', er.message + (er.fix ? ' — ' + er.fix : '')); }
    e.target.disabled = false;
  } });

  const listState = h('div', { class: 'muted small', style: 'margin-top:18px;margin-bottom:2px' }, 'Cargando catálogo de versiones...');

  async function loadCatalog(refresh = false) {
    try {
      catalog = await api.get('/api/updates/versions' + (refresh ? '?refresh=1' : ''));
      paintMeta();
      paintOptions();
    } catch (e) {
      listState.textContent = e.message + (e.fix ? ' — ' + e.fix : '');
      listState.className = 'small';
      listState.style.color = 'var(--bad)';
    }
  }
  loadCatalog();

  function paintMeta() {
    listState.textContent = '';
    const stale = catalog.offline
      ? h('span', { class: 'badge warn' }, 'Sin conexión · mostrando caché guardada')
      : h('span', { class: 'badge ok' }, `Espejo: ${catalog.source}`);
    listState.appendChild(stale);
    listState.appendChild(h('span', { class: 'muted small' },
      `  ·  ${catalog.release.length} estables, ${catalog.preview.length} previews · consultado ${new Date(catalog.checkedAt).toLocaleString()}`));
  }

  /* ---------- Dropdown estilizado con búsqueda ---------- */
  const selBtn = h('button', { class: 'vselect-btn', type: 'button', onclick: toggleList },
    h('span', { class: 'vselect-label' }, 'Selecciona la versión del servidor...'),
    h('span', { html: icon('chevron', 14) }));
  const search = h('input', { type: 'text', placeholder: 'Buscar versión (ej. 1.21.50 o preview)...', oninput: () => paintOptions() });
  const listBox = h('div', { class: 'vselect-list hidden' }, h('div', { class: 'vselect-search' }, search), h('div', { class: 'vselect-opts' }));
  const vselect = h('div', { class: 'vselect' }, selBtn, listBox);
  document.addEventListener('click', onDocClick);
  onCleanup(() => document.removeEventListener('click', onDocClick));
  function onDocClick(e) { if (!vselect.contains(e.target)) listBox.classList.add('hidden'); }
  function toggleList(e) {
    e.stopPropagation();
    listBox.classList.toggle('hidden');
    if (!listBox.classList.contains('hidden')) { search.value = ''; paintOptions(); search.focus(); }
  }
  function currentList() {
    if (!catalog) return [];
    return channel === 'release' ? catalog.release : catalog.preview;
  }
  function paintOptions() {
    const opts = listBox.querySelector('.vselect-opts');
    opts.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const list = currentList().filter((v) => !q || v.toLowerCase().includes(q));
    if (!list.length) { opts.appendChild(h('div', { class: 'vselect-empty' }, 'Sin versiones que coincidan.')); return; }
    for (const v of list.slice(0, 400)) {
      const isLatest = (channel === 'release' ? catalog.latestRelease : catalog.latestPreview) === v;
      const isInstalled = window.__mbsInstalledBuild === v || window.__mbsInstalledBase === v;
      opts.appendChild(h('button', { type: 'button', class: 'vselect-opt' + (v === selected ? ' on' : ''), onclick: () => pick(v) },
        h('span', { class: 'mono' }, v),
        h('span', { class: 'grow' }),
        isLatest ? h('span', { class: 'badge accent' }, 'más reciente') : null,
        isInstalled ? h('span', { class: 'badge ok' }, 'instalada') : null,
      ));
    }
  }
  async function pick(v) {
    selected = v;
    listBox.classList.add('hidden');
    selBtn.querySelector('.vselect-label').textContent = v;
    paintOptions();
    paintDetails();
    detail = null;
    const box = h('div', { class: 'muted small' }, 'Verificando disponibilidad en minecraft.net...');
    detailsBox.innerHTML = '';
    detailsBox.appendChild(box);
    try {
      detail = await api.get(`/api/updates/versions/${encodeURIComponent(v)}?channel=${channel}`);
      paintDetails();
    } catch (e) {
      box.textContent = e.message + (e.fix ? ' — ' + e.fix : '');
      box.style.color = 'var(--bad)';
    }
  }

  /* ---------- Detalle de la versión seleccionada ---------- */
  const detailsBox = h('div', { class: 'stack' });
  selectorCard.appendChild(h('div', { class: 'row wrap' },
    h('div', { class: 'field grow' }, h('label', {}, 'Versión del servidor'), vselect),
  ));
  selectorCard.appendChild(h('div', { class: 'row wrap' }, tabStable, tabPreview, h('span', { class: 'grow' }), refreshBtn));
  selectorCard.appendChild(listState);
  selectorCard.appendChild(h('hr'));
  selectorCard.appendChild(detailsBox);

  function paintDetails() {
    detailsBox.innerHTML = '';
    if (!selected || !detail) return;
    const d = detail;
    if (!d.available) {
      detailsBox.appendChild(h('div', { class: 'callout danger' },
        h('b', {}, 'No disponible'), h('div', { class: 'small' }, d.reason || ''), d.fix ? h('div', { class: 'small muted' }, d.fix) : null));
      return;
    }
    detailsBox.appendChild(h('div', { class: 'grid cols-2' },
      h('div', {}, h('div', { class: 'stat' },
        h('div', { class: 'label' }, 'Tamaño oficial verificado'),
        h('div', { class: 'value' }, d.sizeBytes ? fmtBytes(d.sizeBytes) : 'desconocido'))),
      h('div', {}, h('div', { class: 'stat' },
        h('div', { class: 'label' }, 'Build completo'),
        h('div', { class: 'value mono' }, d.fullBuild || selected))),
    ));

    /* ---- Análisis de cliente oficial para los celulares (informativo) ---- */
    const ci = d.clientInfo || {};
    const clientLabel = `Minecraft ${d.channel === 'preview' ? 'Preview ' : ''}${d.clientVersion || '?'}`;
    detailsBox.appendChild(h('div', { class: `callout ${d.channel === 'preview' ? 'warn' : 'ok'}` },
      h('b', {}, `Cliente para los celulares: ${clientLabel}`),
      ci.rule ? h('div', { class: 'small' }, ci.rule) : null,
      ci.howTo ? h('div', { class: 'small muted' }, ci.howTo) : null,
      ci.warning ? h('div', { class: 'small', style: 'color:var(--warn)' }, ci.warning) : null,
    ));

    detailsBox.appendChild(h('div', { class: 'small mono muted', style: 'word-break:break-all' }, d.url));
    if (d.sha256) detailsBox.appendChild(h('div', { class: 'small mono muted', style: 'word-break:break-all' }, `SHA-256: ${d.sha256.slice(0, 32)}…`));
    const already = window.__mbsInstalledBuild && window.__mbsInstalledBuild === d.fullBuild;
    const btn = h('button', {
      class: 'btn primary',
      disabled: installing || already ? true : null,
      onclick: () => install(),
    }, already ? 'Ya está instalada' : installing ? 'Instalando...' : 'Instalar en la instancia activa');
    const btnNew = h('button', {
      class: 'btn',
      disabled: installing ? true : null,
      onclick: () => installNewInstance(),
    }, 'Crear instancia nueva con esta versión');
    detailsBox.appendChild(h('div', { class: 'row mt wrap' }, btn, btnNew,
      h('span', { class: 'muted small' }, 'La app descarga, verifica SHA-256 y deja todo listo; cada instancia tiene su propio mundo y puertos.')));
  }

  /** Crea una INSTANCIA NUEVA con la versión seleccionada (servidores múltiples). */
  function installNewInstance() {
    if (!detail || !detail.available || installing) return;
    const name = h('input', { type: 'text', placeholder: 'Ej. Amigos (celulares viejos)', autocomplete: 'off', spellcheck: 'false', maxlength: '40' });
    const m = modal({
      title: `Nueva instancia con Bedrock ${detail.fullBuild || selected}`,
      body: h('div', { class: 'stack' },
        h('p', { class: 'small' },
          `Se descargará el paquete oficial verificado (SHA-256) y se creará una carpeta propia en servers/ con SU PROPIO mundo, su versión y un par de puertos nuevos. La instancia activa no se toca. Para que entren los celulares: Jugar → Servidores → Añadir servidor, con la IP del PC y el puerto que asigna el panel.`),
        h('div', { class: 'callout ok' },
          h('b', {}, `Cliente necesario en los celulares: Minecraft ${detail.clientVersion || '?'}`),
          detail.clientInfo && detail.clientInfo.warning
            ? h('div', { class: 'small' }, detail.clientInfo.warning)
            : h('div', { class: 'small muted' }, 'Debe ser exactamente esa versión de juego; la tienda oficial la instala/actualiza sola.')),
        h('div', { class: 'field' }, h('label', {}, 'Nombre de la instancia'), name),
      ),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'btn primary', onclick: async (e) => {
          const b = e.target;
          spinnerBtn(b, true, 'Creando...');
          try {
            const res = await api.post('/api/instances', { name: name.value, version: selected, channel, confirm: 'INSTALAR' });
            toast('ok', 'Instancia creada', `Bedrock ${detail.fullBuild || selected} en su propia carpeta. Cliente para los celulares: ${detail.clientVersion}.`);
            m.close();
            await refreshInstalled();
          } catch (er) {
            toast('bad', 'No se pudo crear la instancia', er.message + (er.fix ? ' — ' + er.fix : ''));
            spinnerBtn(b, false, 'Crear instancia');
          }
        } }, 'Crear instancia'),
      ],
    });
  }

  async function install() {
    if (!detail || !detail.available || installing) return;
    const firstInstall = !window.__mbsInstalledBuild;
    confirmDanger({
      title: `Instalar Bedrock ${detail.fullBuild || selected}`,
      message: firstInstall
        ? 'Primera instalación: se descargará el paquete oficial desde minecraft.net, se verificará su SHA-256 y se extraerá en la carpeta server/. El servidor queda listo para iniciar (no arranca solo).'
        : 'Ya tienes un servidor instalado: procedimiento seguro = backup "Before Update" → detener servidor → sustituir binarios conservando mundos, server.properties y permissions.json → validar → reiniciar → health check.',
      confirmText: 'INSTALAR', actionLabel: 'Instalar', danger: false,
      onConfirm: async () => {
        installing = true;
        progressWrap.classList.remove('hidden');
        paintDetails();
        try {
          const res = await api.post('/api/updates/install-version', { version: selected, channel, confirm: 'INSTALAR' });
          toast('ok', res.firstInstall ? 'Servidor instalado' : 'Versión aplicada',
            `Bedrock ${res.version}. ${res.backup ? 'Backup: ' + res.backup.file : 'Listo para iniciar el servidor.'}`);
          await refreshInstalled();
        } catch (e) {
          toast('bad', 'La instalación se detuvo de forma segura', e.message + (e.fix ? ' — ' + e.fix : ''));
        } finally {
          installing = false;
          paintDetails();
        }
      },
    });
  }

  /* ---------- Versión instalada ---------- */
  async function refreshInstalled() {
    try {
      const st = await api.get('/api/server/status');
      window.__mbsInstalledBuild = st.version || null;
      window.__mbsInstalledBase = st.version ? String(st.version).split('.').slice(0, 3).join('.') : null;
      window.__mbsActiveInstance = st.instance || null;
    } catch { window.__mbsInstalledBuild = null; window.__mbsInstalledBase = null; window.__mbsActiveInstance = null; }
    installedRow.innerHTML = '';
    const act = window.__mbsActiveInstance;
    installedRow.appendChild(h('div', { class: 'row wrap' },
      h('b', {}, 'Instancia activa: '),
      h('span', {}, act && act.name ? act.name : 'Principal'),
      h('span', { class: 'muted' }, '·'),
      h('span', { class: 'mono' }, window.__mbsInstalledBuild || 'sin servidor instalado'),
      window.__mbsInstalledBuild && window.__mbsInstalledBase
        ? h('span', { class: 'muted small' }, `· cliente para celulares: ${window.__mbsInstalledBase}`) : null,
      h('span', { class: 'grow' }),
      window.__mbsInstalledBuild ? h('span', { class: 'badge ok' }, 'servidor listo') : h('span', { class: 'badge warn' }, 'sin servidor'),
    ));
    if (selected) paintOptions();
    if (selected && detail) paintDetails();
  }

  try {
    const job = await api.get('/api/updates/job-status');
    if (job.busy) {
      progressWrap.classList.remove('hidden');
      msg.textContent = 'Hay una instalación/actualización en marcha; el progreso en vivo aparecerá aquí.';
    }
  } catch { /* sin problema */ }

  await refreshInstalled();
}
