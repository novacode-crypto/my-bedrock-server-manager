/**
 * worlds.js — World Manager: tarjetas visuales con thumbnail, asistente de
 * creación en 4 pasos, activación segura, clonado, borrado, edición y
 * gestión de thumbnails (con explicación honesta de la limitación de BDS).
 */
import { api } from '../core/api.js';
import { store, fmtBytes, fmtAgo } from '../core/store.js';
import { h, toast, modal, confirmDanger, emptyState, icon, badge } from '../core/ui.js';
import { on } from '../core/sse.js';
import { onCleanup, navigate } from '../core/router.js';

/* ------------------------------ Vista principal ------------------------------ */

export async function render(container) {
  container.innerHTML = '';
  const head = h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Mundos'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn primary', onclick: () => openWizard(() => paint(container)) },
      h('span', { html: icon('plus', 16) }), 'Crear mundo'),
  );
  container.appendChild(head);
  const grid = h('div', { class: 'grid cols-3', id: 'worlds-grid' });
  container.appendChild(grid);
  await paint(container);

  // Anti-duplicados: los eventos world:changed pueden llegar en ráfaga (crear +
  // activar emiten cada uno). Se agrupan en UN repintado y se descartan los
  // repintados viejos con un token: nunca dos paint() concurrentes sobre el mismo grid.
  let pending = false;
  const off = on('world:changed', () => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; paint(container); }, 350);
  });
  onCleanup(() => off());
}

let paintToken = 0; // token global: solo el repintado MÁS RECIENTE puede tocar el grid

async function paint(container) {
  const grid = container.querySelector('#worlds-grid');
  if (!grid) return;
  const token = ++paintToken;
  let data;
  try { data = await api.get('/api/worlds'); }
  catch (e) {
    if (token !== paintToken) return;
    grid.innerHTML = '';
    grid.appendChild(emptyState('alert', 'No se pudieron cargar los mundos', e.message));
    return;
  }
  if (token !== paintToken) return; // llegó un repintado más nuevo: este se descarta
  grid.innerHTML = '';
  if (!data.worlds.length) {
    grid.appendChild(emptyState('globe', 'Todavía no hay mundos',
      'Crea tu primer mundo con el asistente: nombre, modo de juego y contenido.', null));
    return;
  }
  const seen = new Set(); // defensa extra: jamás dos tarjetas del mismo mundo
  for (const w of data.worlds) {
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    grid.appendChild(worldCard(w, () => paint(container)));
  }
}

function worldCard(w, repaint) {
  const isSuper = store.me.role === 'superadmin';
  const thumb = h('div', { class: 'world-thumb' },
    h('img', { src: `/api/worlds/${w.id}/thumbnail`, alt: 'Thumbnail del mundo ' + w.displayName, loading: 'lazy' }),
    w.active ? h('span', { class: 'active-tag badge ok' }, 'Mundo activo') : null,
    !w.generated ? h('span', { class: 'badge warn', style: 'position:absolute;bottom:8px;left:8px' }, 'Borrador (se genera al activar)') : null,
  );
  // DIFERENCIA VISUAL DEL ESTADO: la tarjeta activa lleva borde y halo verdes,
  // un chip "activo ahora" y su primer botón pasa de acción ("Activar") a ESTADO
  // ("Activo", verde sólido con check, no pulsable). Así se ve de un golpe qué
  // mundo está en uso y cuáles no, sin leer textos pequeños.
  const card = h('div', { class: `card world-card${w.active ? ' is-active' : ''}` },
    thumb,
    h('div', { class: 'body' },
      h('h3', { style: 'margin-bottom:2px' }, w.displayName),
      w.description ? h('div', { class: 'muted small' }, w.description) : null,
    ),
    h('div', { class: 'meta' },
      w.active ? h('span', { class: 'badge ok state-chip' }, 'activo ahora') : h('span', { class: 'state-chip off' }, 'no activo'),
      h('span', {}, `👥 ${w.generated ? 'listo' : 'sin generar'}`),
      w.gamemode ? h('span', {}, `🎮 ${w.gamemode}`) : null,
      w.sizeBytes ? h('span', {}, `💾 ${fmtBytes(w.sizeBytes)}`) : null,
      w.lastBackupAt ? h('span', {}, `🗄️ backup ${fmtAgo(w.lastBackupAt)}`) : h('span', {}, '🗄️ sin backups'),
    ),
    h('div', { class: 'actions' },
      w.active
        ? h('button', { class: 'btn sm ok', disabled: true, title: 'Este mundo YA es el activo: los jugadores entran aquí. Para cambiar, activa otro mundo.' },
            h('span', { html: icon('check', 14) }), 'Activo')
        : h('button', { class: 'btn sm primary', onclick: () => activate(w, repaint) }, w.generated ? 'Activar' : 'Generar y activar'),
      h('a', { class: 'btn sm', href: `#/mundos/${w.id}` }, 'Editar'),
      isSuper ? h('button', { class: 'btn sm', onclick: () => cloneDialog(w, repaint) }, 'Clonar') : null,
      h('button', { class: 'btn sm', onclick: () => backupWorld(w, repaint) }, 'Backup'),
      isSuper ? h('button', { class: 'btn sm danger ghost', onclick: () => deleteWorld(w, repaint) }, 'Borrar') : null,
    ),
  );
  // Acciones de thumbnail en la vista de detalle
  return card;
}

async function activate(w, repaint) {
  const note = h('div', { class: 'callout info' });
  const m = modal({
    title: `Activar "${w.displayName}"`,
    body: h('div', {},
      h('p', { class: 'small' }, w.generated
        ? 'Se aplicará el procedimiento seguro: backup del mundo actual → detener el servidor → cambiar → iniciar → comprobar salud.'
        : 'Este mundo aún no está generado. Bedrock lo creará al activarlo (puede tardar un poco en mundos nuevos).'),
      note,
    ),
    footer: [
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'btn primary', onclick: async (e) => {
        e.target.disabled = true;
        note.textContent = 'Ejecutando procedimiento seguro...';
        try {
          const res = await api.post(`/api/worlds/${w.id}/activate`);
          note.textContent = res.ok ? 'Mundo activo y servidor en marcha.' : 'El servidor está generando el mundo; sigue el progreso en la Consola.';
          toast(res.ok ? 'ok' : 'info', res.ok ? 'Mundo activado' : 'Generando mundo', res.ok ? 'Health check en curso.' : 'Puede tardar en mundos nuevos.');
          setTimeout(() => { m.close(); repaint(); navigate('/dashboard'); }, 1600);
        } catch (err) {
          note.className = 'callout danger';
          note.textContent = err.message + (err.fix ? ' — ' + err.fix : '');
          e.target.disabled = false;
        }
      } }, 'Activar de forma segura'),
    ],
  });
}

async function backupWorld(w, repaint) {
  try {
    await api.post('/api/backups', { scope: 'world', worldSlug: w.id, label: 'Manual' });
    toast('ok', 'Backup creado', w.displayName);
    repaint();
  } catch (e) { toast('bad', 'Backup fallido', e.message); }
}

function cloneDialog(w, repaint) {
  const name = h('input', { type: 'text', value: w.displayName + ' (copia)' });
  const keepThumb = h('input', { type: 'checkbox' });
  keepThumb.checked = true;
  const keepSeed = h('input', { type: 'checkbox' });
  keepSeed.checked = true;
  const m = modal({
    title: `Clonar "${w.displayName}"`,
    body: h('div', {},
      h('p', { class: 'small muted' }, 'El clon permite experimentar sin riesgo para el original (ej. Mundo Familiar → Mundo Pruebas).'),
      h('div', { class: 'field' }, h('label', {}, 'Nombre del clon'), name),
      h('label', { class: 'checkbox-row' }, keepThumb, h('span', { class: 'lbl' }, 'Conservar el thumbnail del original', h('small', {}, 'Desmárcalo para usar la imagen generada o subir otra después'))),
      h('label', { class: 'checkbox-row' }, keepSeed, h('span', { class: 'lbl' }, 'Conservar la seed')),
    ),
    footer: [
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'btn primary', onclick: async (e) => {
        e.target.disabled = true;
        try {
          const res = await api.post(`/api/worlds/${w.id}/clone`, { newName: name.value, copyThumbnail: keepThumb.checked, keepSeed: keepSeed.checked });
          toast('ok', 'Mundo clonado', `${res.filesCopied} archivos copiados.`);
          m.close(); repaint();
        } catch (e2) { toast('bad', 'No se pudo clonar', e2.message); e.target.disabled = false; }
      } }, 'Clonar'),
    ],
  });
}

function deleteWorld(w, repaint) {
  confirmDanger({
    title: `Borrar "${w.displayName}"`,
    message: `Se eliminará la carpeta del mundo (${fmtBytes(w.sizeBytes)}). Antes se creará un backup de protección (etiqueta Recovery) que NO se autodescarta. Esta acción no se puede deshacer una vez borrado el backup.`,
    confirmText: w.id,
    actionLabel: 'Borrar mundo',
    onConfirm: async () => {
      await api.del(`/api/worlds/${w.id}`, { confirmText: w.id });
      toast('ok', 'Mundo borrado', 'El backup de protección quedó en Backups.');
      repaint();
    },
  });
}

/* ------------------------------ Asistente de creación (4 pasos) ------------------------------ */

function openWizard(done) {
  const state = { step: 0, name: '', description: '', seed: '', gamemode: 'survival', difficulty: 'normal', cheats: false, pvp: true, immediateRespawn: false, keepInventory: false, levelType: 'default', activateNow: true, thumb: null, instanceId: null, instances: [], activeInstanceId: null };
  const bodyEl = h('div');
  const steps = ['Información', 'Gameplay', 'Generación', 'Contenido'];
  const stepper = h('div', { class: 'stepper' });
  const nextBtn = h('button', { class: 'btn primary' }, 'Siguiente');
  const backBtn = h('button', { class: 'btn ghost', style: 'display:none' }, 'Atrás');
  const m = modal({
    title: 'Asistente de creación de mundo',
    body: h('div', {}, stepper, bodyEl),
    wide: true,
    footer: [backBtn, nextBtn],
  });

  // Catálogo de servidores (instancias): para elegir SOBRE cuál se crea el mundo
  api.get('/api/server/status').then((st) => {
    state.instances = (st && st.instances) || [];
    state.activeInstanceId = st && st.instance ? st.instance.id : null;
    state.instanceId = state.activeInstanceId;
    if (state.step === 0 || state.step === 3) paintStep();
  }).catch(() => { /* el selector se muestra vacío */ });

  const paintStep = () => {
    stepper.innerHTML = '';
    steps.forEach((s, i) => stepper.appendChild(h('div', { class: `step ${i === state.step ? 'active' : i < state.step ? 'done' : ''}` }, s)));
    bodyEl.innerHTML = '';
    backBtn.style.display = state.step === 0 ? 'none' : '';
    nextBtn.textContent = state.step === 3 ? 'Crear mundo' : 'Siguiente';

    if (state.step === 0) {
      const name = h('input', { type: 'text', id: 'w-name', value: state.name, placeholder: 'ej. Mundo Familiar' });
      const desc = h('textarea', { id: 'w-desc', placeholder: '¿Para qué es este mundo?' });
      const seed = h('input', { type: 'text', id: 'w-seed', value: state.seed, placeholder: 'vacío = seed aleatoria' });
      name.addEventListener('input', () => { state.name = name.value; });
      desc.addEventListener('input', () => { state.description = desc.value; });
      seed.addEventListener('input', () => { state.seed = seed.value; });
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', { for: 'w-name' }, 'Nombre del mundo'), name,
        h('span', { class: 'help' }, 'Se usa también como nombre de carpeta (sin acentos ni símbolos).')));
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', { for: 'w-desc' }, 'Descripción (opcional)'), desc));
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', { for: 'w-seed' }, 'Seed'), seed,
        h('span', { class: 'help' }, 'Vacío = seed aleatoria. La seed solo se aplica cuando Bedrock genera el mundo.')));

      // SELECTOR DE SERVIDOR DESTINO: nombre + versión + puertos de cada instancia
      if (state.instances.length) {
        const sel = h('select', { id: 'w-instance' });
        for (const it of state.instances) {
          sel.appendChild(h('option', { value: it.id, selected: state.instanceId === it.id },
            `${it.name}${it.version ? ` · Bedrock ${it.version}` : ' · versión sin detectar'} · UDP ${it.port}${it.active ? ' (activa)' : it.installed ? '' : ' (sin instalar)'}`));
        }
        sel.value = state.instanceId || state.activeInstanceId;
        sel.addEventListener('change', () => { state.instanceId = sel.value; });
        bodyEl.appendChild(h('div', { class: 'field' }, h('label', { for: 'w-instance' }, 'Servidor donde se creará el mundo'), sel,
          h('span', { class: 'help' }, 'Cada instancia tiene SU PROPIO mundo y sus puertos. Si eliges una distinta a la activa, el panel cambia a esa instancia (necesita el servidor detenido) y el mundo se crea allí. La versión del servidor de esa instancia es la que usarán los celulares.')));
      }
    }

    if (state.step === 1) {
      const gamemode = h('select', {},
        ['survival', 'creative', 'adventure'].map((g) => h('option', { value: g, selected: state.gamemode === g }, { survival: 'Supervivencia', creative: 'Creativo', adventure: 'Aventura' }[g])));
      const difficulty = h('select', {},
        ['peaceful', 'easy', 'normal', 'hard'].map((d) => h('option', { value: d, selected: state.difficulty === d }, { peaceful: 'Pacífico', easy: 'Fácil', normal: 'Normal', hard: 'Difícil' }[d])));
      gamemode.addEventListener('change', () => { state.gamemode = gamemode.value; });
      difficulty.addEventListener('change', () => { state.difficulty = difficulty.value; });
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', {}, 'Modo de juego'), gamemode,
        h('span', { class: 'help' }, 'El modo Espectador no está disponible en server.properties de BDS; se puede asignar a jugadores con comandos.')));
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', {}, 'Dificultad'), difficulty));
      bodyEl.appendChild(checkbox('Permitir comandos (cheats)', state.cheats, (v) => { state.cheats = v; }, 'Necesario para que el panel pueda ejecutar comandos como /difficulty o gamerules.'));
      bodyEl.appendChild(checkbox('PvP activado', state.pvp, (v) => { state.pvp = v; }, 'Se aplica al generar el mundo mediante /gamerule pvp.'));
      bodyEl.appendChild(checkbox('Respawn inmediato', state.immediateRespawn, (v) => { state.immediateRespawn = v; }, 'Gamerule doimmediaterespawn.'));
      bodyEl.appendChild(checkbox('Conservar inventario al morir', state.keepInventory, (v) => { state.keepInventory = v; }, 'Gamerule keepinventory.'));
    }

    if (state.step === 2) {
      const lt = h('select', {},
        h('option', { value: 'default', selected: state.levelType === 'default' }, 'Normal (biomas completos)'),
        h('option', { value: 'flat', selected: state.levelType === 'flat' }, 'Plano (superficie plana)'));
      lt.addEventListener('change', () => { state.levelType = lt.value; });
      bodyEl.appendChild(h('div', { class: 'field' }, h('label', {}, 'Tipo de generación'), lt,
        h('span', { class: 'help' }, 'Solo opciones realmente compatibles con Bedrock Dedicated Server.')));
      bodyEl.appendChild(h('div', { class: 'callout warn' }, h('b', {}, 'Funciones experimentales'),
        'Bedrock tiene funciones experimentales activables por add-on, no por server.properties. Los add-ons experimentales se marcan como tales en el Content Manager.'));
      bodyEl.appendChild(checkbox('Crear y activar ahora (recomendado)', state.activateNow, (v) => { state.activateNow = v; },
        'Si lo desmarcas, el mundo queda como borrador y se generará la primera vez que lo actives.'));
    }

    if (state.step === 3) {
      bodyEl.appendChild(h('p', { class: 'small muted' },
        'Los packs se seleccionan después, en el Content Manager, para poder instalarlos y asociarlos con control de dependencias. Resumen:'));
      const inst = state.instances.find((i) => i.id === state.instanceId);
      bodyEl.appendChild(h('div', { class: 'kv' },
        h('dt', {}, 'Nombre'), h('dd', {}, state.name || '(vacío)'),
        h('dt', {}, 'Servidor destino'), h('dd', {}, inst ? `${inst.name} · Bedrock ${inst.version || 'sin detectar'} · UDP ${inst.port}` : 'la instancia activa'),
        h('dt', {}, 'Modo'), h('dd', {}, `${state.gamemode} · ${state.difficulty}`),
        h('dt', {}, 'Cheats'), h('dd', {}, state.cheats ? 'sí' : 'no'),
        h('dt', {}, 'Seed'), h('dd', {}, state.seed || 'aleatoria'),
        h('dt', {}, 'Al crear'), h('dd', {}, state.activateNow ? 'generar y activar ahora' : 'guardar como borrador'),
      ));
      if (inst && !inst.active) {
        bodyEl.appendChild(h('div', { class: 'callout info' },
          `Se cambiará a la instancia "${inst.name}" (Bedrock ${inst.version || '?'}) antes de crear el mundo. Los celulares usan la IP del PC y el puerto UDP ${inst.port} con el cliente Minecraft ${inst.clientVersion || inst.version || '?'}.`));
      }
    }
  };

  backBtn.addEventListener('click', () => { state.step = Math.max(0, state.step - 1); paintStep(); });
  nextBtn.addEventListener('click', async () => {
    if (state.step === 0 && !state.name.trim()) { toast('warn', 'Falta el nombre', 'El mundo necesita un nombre.'); return; }
    if (state.step < 3) { state.step++; paintStep(); return; }
    nextBtn.disabled = true;
    nextBtn.textContent = 'Creando...';
    try {
      const res = await api.post('/api/worlds', {
        name: state.name.trim(), description: state.description, seed: state.seed,
        gamemode: state.gamemode, difficulty: state.difficulty, cheats: state.cheats,
        pvp: state.pvp, immediateRespawn: state.immediateRespawn, keepInventory: state.keepInventory,
        activateNow: state.activateNow,
        instanceId: state.instanceId || undefined,
      });
      toast('ok', state.activateNow ? 'Mundo creado y activándose' : 'Mundo guardado como borrador',
        state.activateNow ? 'Bedrock lo está generando; sigue el progreso en la Consola.' : 'Se generará al activarlo.');
      m.close();
      done();
    } catch (e) {
      toast('bad', 'No se pudo crear el mundo', e.message + (e.fix ? ' — ' + e.fix : ''));
      nextBtn.disabled = false;
      nextBtn.textContent = 'Crear mundo';
    }
  });
  paintStep();
}

function checkbox(label, checked, onChange, hint) {
  const input = h('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'checkbox-row' }, input, h('span', { class: 'lbl' }, label, hint ? h('small', {}, hint) : null));
}

/* ------------------------------ Detalle / edición ------------------------------ */

export async function renderDetail(container, params) {
  container.innerHTML = '';
  let data;
  try { data = await api.get(`/api/worlds/${params.id}`); }
  catch (e) {
    container.appendChild(emptyState('alert', 'Mundo no encontrado', e.message, h('a', { class: 'btn', href: '#/mundos' }, 'Volver a Mundos')));
    return;
  }
  const w = data.world;
  const isSuper = store.me.role === 'superadmin';

  container.appendChild(h('div', { class: 'row mb' },
    h('a', { class: 'btn ghost', href: '#/mundos', html: icon('chevron', 16) }),
    h('h1', { style: 'margin:0' }, w.displayName),
    w.active ? badge('ok', 'activo') : null,
    w.generated ? null : badge('warn', 'borrador'),
  ));

  const wrap = h('div', { class: 'grid cols-2' });
  container.appendChild(wrap);

  // Columna izquierda: thumbnail + datos
  const left = h('div', { class: 'stack' });
  wrap.appendChild(left);

  const thumbCard = h('div', { class: 'card' });
  left.appendChild(thumbCard);
  const thumbImg = h('img', { src: `/api/worlds/${w.id}/thumbnail?${Date.now()}`, alt: 'Thumbnail', style: 'width:100%;border-radius:10px;aspect-ratio:16/9;object-fit:cover' });
  thumbCard.appendChild(thumbImg);
  thumbCard.appendChild(h('div', { class: 'row wrap mt' },
    h('label', { class: 'btn sm' }, h('span', { html: icon('upload', 16) }), 'Subir imagen de portada',
      h('input', { type: 'file', accept: '.jpg,.jpeg,.png,.webp', style: 'display:none', onchange: (e) => uploadThumb(e.target.files[0]) })),
    h('button', { class: 'btn sm ghost', onclick: async () => {
      await api.del(`/api/worlds/${w.id}/thumbnail`);
      thumbImg.src = `/api/worlds/${w.id}/thumbnail?${Date.now()}`;
      toast('info', 'Imagen restaurada', 'Se usa la imagen generada.');
    } }, 'Restaurar predeterminada'),
  ));
  thumbCard.appendChild(h('p', { class: 'muted small mt' },
    'La imagen se guarda en data/world-thumbnails/, independiente de los datos del mundo: los restores no la borran por accidente. BDS no ofrece capturas automáticas del mundo: sube una captura hecha desde el juego.'));

  async function uploadThumb(file) {
    if (!file) return;
    try {
      // Redimensionado real en el navegador (canvas) antes de subir
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 288;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, 512, 288);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await api.rawPut(`/api/worlds/${w.id}/thumbnail`, bytes, 'image/jpeg');
      thumbImg.src = `/api/worlds/${w.id}/thumbnail?${Date.now()}`;
      toast('ok', 'Imagen actualizada', 'Redimensionada a 512×288 y optimizada.');
    } catch (e) {
      toast('bad', 'No se pudo guardar la imagen', e.message);
    }
  }

  const infoCard = h('div', { class: 'card' });
  left.appendChild(infoCard);
  infoCard.appendChild(h('h2', {}, 'Datos del mundo'));
  const nameIn = h('input', { type: 'text', value: w.displayName });
  const descIn = h('textarea', {}, w.description || '');
  infoCard.appendChild(h('div', { class: 'field' }, h('label', {}, 'Nombre para mostrar'), nameIn));
  infoCard.appendChild(h('div', { class: 'field' }, h('label', {}, 'Descripción'), descIn));
  infoCard.appendChild(h('button', { class: 'btn primary', onclick: async () => {
    try {
      await api.patch(`/api/worlds/${w.id}`, { displayName: nameIn.value, description: descIn.value });
      toast('ok', 'Datos guardados');
    } catch (e) { toast('bad', 'No se pudo guardar', e.message); }
  } }, 'Guardar cambios'));
  infoCard.appendChild(h('div', { class: 'kv mt' },
    h('dt', {}, 'Carpeta'), h('dd', {}, `worlds/${w.id}`),
    h('dt', {}, 'Tamaño'), h('dd', {}, fmtBytes(w.sizeBytes)),
    h('dt', {}, 'Seed'), h('dd', {}, w.seed || 'aleatoria'),
    h('dt', {}, 'Creado'), h('dd', {}, w.createdAt ? new Date(w.createdAt).toLocaleString('es') : 'adopción'),
    h('dt', {}, 'Último backup'), h('dd', {}, w.lastBackupAt ? fmtAgo(w.lastBackupAt) : 'nunca'),
    h('dt', {}, 'LevelName (level.dat)'), h('dd', {}, w.levelName || '—'),
  ));

  // Columna derecha: packs + notas de compatibilidad
  const right = h('div', { class: 'stack' });
  wrap.appendChild(right);
  const packsCard = h('div', { class: 'card' });
  right.appendChild(packsCard);
  packsCard.appendChild(h('h2', {}, 'Packs asociados'));
  packsCard.appendChild(h('p', { class: 'muted small' }, 'Los packs se instalan y asocian desde Contenido → ficha del pack. Aquí se muestran los asociados en este mundo.'));
  packsCard.appendChild(h('div', { class: 'kv' },
    h('dt', {}, 'Behavior packs'), h('dd', {}, String(data.packs.behavior.length)),
    h('dt', {}, 'Resource packs'), h('dd', {}, String(data.packs.resource.length)),
  ));

  const modeCard = h('div', { class: 'card' });
  right.appendChild(modeCard);
  modeCard.appendChild(h('h2', {}, 'Modo de juego y limitaciones reales'));
  modeCard.appendChild(h('div', { class: 'callout info' },
    `Modo registrado al crear: ${w.gamemode || 'n/d'} · dificultad ${w.difficulty || 'n/d'}.`,
    h('br'), 'En Bedrock, gamemode y dificultad se fijan al GENERAR el mundo (level.dat). En un mundo ya creado, cambia la dificultad con /difficulty y los modos con /gamemode desde la Consola.'));
  if (data.creationRules) {
    modeCard.appendChild(h('div', { class: 'kv mt' },
      h('dt', {}, 'PvP'), h('dd', {}, data.creationRules.pvp ? 'activado' : 'desactivado (gamerule)'),
      h('dt', {}, 'Respawn inmediato'), h('dd', {}, data.creationRules.immediateRespawn ? 'sí' : 'no'),
      h('dt', {}, 'KeepInventory'), h('dd', {}, data.creationRules.keepInventory ? 'sí' : 'no'),
    ));
  }
}
