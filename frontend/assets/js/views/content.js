/**
 * content.js — Content Manager: importación .mcaddon/.mcpack, estados de
 * compatibilidad honestos, instalación y asociación a mundos.
 */
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { h, toast, modal, confirmDanger, emptyState, icon, badge } from '../core/ui.js';
import { dropzone } from '../core/dropzone.js';
import { on } from '../core/sse.js';
import { onCleanup } from '../core/router.js';

const CATEGORY_LABELS = {
  'behavior-packs': 'Behavior Packs',
  'resource-packs': 'Resource Packs',
  'shaders': 'Shaders',
  'skins': 'Skins',
  'addons': 'Add-ons',
};

const COMPAT = {
  compatible: ['ok', 'Compatible'],
  'missing-dependency': ['warn', 'Dependencia faltante'],
  unknown: ['muted', 'Compatibilidad desconocida'],
  incompatible: ['bad', 'Incompatible'],
};

let currentCategory = '';

export async function render(container) {
  container.innerHTML = '';
  const isSuper = store.me.role === 'superadmin';

  container.appendChild(h('div', { class: 'row mb' },
    h('h1', { style: 'margin:0' }, 'Contenido'),
    h('span', { class: 'grow' }),
  ));
  container.appendChild(h('p', { class: 'muted small', style: 'margin:-6px 0 14px' },
    'Importa packs de contenido Bedrock (.mcaddon/.mcpack). Los .jar de Java NO son compatibles con Bedrock y se rechazan con explicación.'));

  // Dropzone premium de importación: arrastra uno o varios .mcaddon/.mcpack y
  // se importan al momento, mostrando el progreso en la propia zona.
  if (isSuper) {
    const importZone = dropzone({
      accept: '.mcaddon,.mcpack',
      multiple: true,
      iconName: 'package',
      title: 'Suelta aquí tus .mcaddon o .mcpack (uno o varios)',
      hint: 'o haz clic para elegirlos · el icono del pack se extrae del propio archivo',
      validate: (f) => {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.jar')) return 'los .jar de Java NO funcionan en Bedrock: busca la versión .mcaddon/.mcpack';
        if (!lower.endsWith('.mcaddon') && !lower.endsWith('.mcpack')) return 'solo .mcaddon o .mcpack';
        return null;
      },
      onFiles: async (files) => {
        for (const file of files) {
          importZone.setBusy(true, `Importando ${file.name} (${Math.round(file.size / 1024)} KB)...`);
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const res = await api.rawPost('/api/content/import', bytes, 'application/octet-stream', file.name);
            for (const item of res.imported) {
              toast(item.compatStatus === 'incompatible' ? 'warn' : 'ok', `Importado: ${item.name}`, item.compatMessage);
            }
          } catch (e) {
            toast('bad', 'Importación rechazada', `${file.name}: ${e.message}${e.fix ? ' — ' + e.fix : ''}`);
          }
        }
        importZone.setBusy(false);
        importZone.clear();
        paint(container);
      },
    });
    container.appendChild(importZone.el);
  }

  const tabs = h('div', { class: 'row wrap mb' });
  container.appendChild(tabs);
  const list = h('div', { class: 'grid cols-3' });
  container.appendChild(list);

  for (const [id, label] of Object.entries({ '': 'Todos', ...CATEGORY_LABELS })) {
    tabs.appendChild(h('button', { class: `btn sm ${currentCategory === id ? 'primary' : 'ghost'}`, onclick: (e) => {
      currentCategory = id;
      tabs.querySelectorAll('.btn').forEach((b) => { b.className = 'btn sm ghost'; });
      e.target.closest('button').className = 'btn sm primary';
      paint(container);
    } }, label));
  }

  const off = on('world:changed', () => { if (location.hash.includes('contenido')) paint(container); });
  onCleanup(() => off());
  await paint(container);
}

async function paint(container) {
  const list = container.querySelector('.grid.cols-3');
  if (!list) return;
  const res = await api.get('/api/content' + (currentCategory ? `?category=${currentCategory}` : ''));
  list.innerHTML = '';
  if (!res.items.length) {
    list.appendChild(emptyState('package', 'Biblioteca vacía',
      store.me.role === 'superadmin' ? 'Importa tu primer .mcaddon o .mcpack.' : 'El SuperAdmin aún no ha importado contenido.'));
    return;
  }
  for (const item of res.items) list.appendChild(contentCard(item, () => paint(container)));
}

function contentCard(item, repaint) {
  const [tone, label] = COMPAT[item.compatStatus] || COMPAT.unknown;
  const isSuper = store.me.role === 'superadmin';
  // Icono del pack: se sirve desde el backend (extraído del .mcaddon/.mcpack o
  // del pack_icon en la biblioteca). Si falla, se ve el glifo de paquete.
  const iconBox = h('span', { class: 'pack-icon-box' },
    h('span', { class: 'pack-icon-fallback', html: icon('package', 20) }),
    h('img', {
      class: 'pack-icon-img', src: `/api/content/${item.uuid}/icon`, alt: `Icono de ${item.name}`, loading: 'lazy',
      onerror: (e) => e.currentTarget.classList.add('broken'),
    }),
  );
  const card = h('div', { class: 'card' },
    h('div', { class: 'row', style: 'margin-bottom:6px;align-items:center;gap:10px' },
      iconBox,
      h('h3', { class: 'grow', style: 'margin:0', title: item.name }, item.name),
      item.approved ? badge('ok', 'aprobado') : null,
    ),
    h('div', { class: 'muted small' }, item.summary || '(sin descripción)'),
    h('div', { class: 'row wrap', style: 'margin:8px 0' },
      badge('muted', CATEGORY_LABELS[item.category] || item.category),
      badge(tone, label),
      item.installed ? badge('accent', 'instalado') : null,
    ),
    h('div', { class: 'muted small' }, item.compatMessage),
    h('div', { class: 'actions', style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:10px' },
      h('button', { class: 'btn sm', onclick: () => detail(item, repaint) }, 'Ver ficha'),
      isSuper ? (item.installed
        ? h('button', { class: 'btn sm ghost', onclick: () => act(() => api.post(`/api/content/${item.uuid}/uninstall`), repaint) }, 'Desinstalar')
        : h('button', { class: 'btn sm primary', onclick: () => act(() => api.post(`/api/content/${item.uuid}/install`), repaint) }, 'Instalar en servidor')) : null,
    ),
  );
  return card;
}

async function act(fn, repaint) {
  try { const res = await fn(); toast('ok', 'Listo'); repaint(); }
  catch (e) { toast('bad', 'No se pudo completar', e.message + (e.fix ? ' — ' + e.fix : '')); }
}

async function detail(item, repaint) {
  const full = await api.get(`/api/content/${item.uuid}`).catch(() => item);
  const isSuper = store.me.role === 'superadmin';
  const body = h('div', { class: 'stack' });

  body.appendChild(h('div', { class: 'kv' },
    h('dt', {}, 'UUID'), h('dd', {}, item.uuid),
    h('dt', {}, 'Versión'), h('dd', {}, item.versionText || String(item.version)),
    h('dt', {}, 'Engine mínima'), h('dd', {}, item.minEngineVersion ? item.minEngineVersion.join('.') : 'no declarada'),
    h('dt', {}, 'Dependencias'), h('dd', {}, (item.dependencies || []).map((d) => d.uuid).join(', ') || 'ninguna'),
    h('dt', {}, 'Instalado'), h('dd', {}, full.installed ? 'sí (server/*_packs)' : 'no'),
    h('dt', {}, 'Mundos asociados'), h('dd', {}, (full.associations || []).map((a) => `${a.world} (${a.kind})`).join(', ') || 'ninguno'),
  ));

  const compat = COMPAT[item.compatStatus] || COMPAT.unknown;
  body.appendChild(h('div', { class: `callout ${item.compatStatus === 'incompatible' ? 'danger' : item.compatStatus === 'compatible' ? 'ok' : 'info'}` },
    h('b', {}, compat[1]), item.compatMessage));

  if (item.category === 'shaders') {
    body.appendChild(h('div', { class: 'callout warn' }, h('b', {}, 'Advertencia honesta sobre shaders'),
      'El servidor no renderiza gráficos: los shaders los aplica el CLIENTE según su plataforma y render pipeline. La compatibilidad real depende del dispositivo del jugador y de la versión del juego. Pruébalo siempre en un mundo de pruebas.'));
  }
  if (item.category === 'skins') {
    body.appendChild(h('div', { class: 'callout info' }, h('b', {}, 'Sobre skins'),
      'Las skins viven en el cliente: el servidor dedicado no las asigna ni distribuye.'));
  }

  // Acciones superadmin
  if (isSuper) {
    const assocWorld = h('select', {},
      h('option', { value: '' }, '— elige un mundo —'));
    const worlds = await api.get('/api/worlds').catch(() => ({ worlds: [] }));
    for (const w of worlds.worlds.filter((x) => x.generated)) {
      assocWorld.appendChild(h('option', { value: w.id }, w.displayName + (w.active ? ' (activo)' : '')));
    }
    body.appendChild(h('div', { class: 'row wrap' },
      h('button', { class: 'btn', onclick: async () => {
        try { await api.post(`/api/content/${item.uuid}/approve`, { approved: !item.approved }); toast('ok', item.approved ? 'Aprobación revocada' : 'Aprobado para MiniAdmin'); m.close(); repaint(); }
        catch (e) { toast('bad', 'No se pudo actualizar', e.message); }
      } }, item.approved ? 'Revocar aprobación MiniAdmin' : 'Aprobar para MiniAdmin'),
      full.installed ? h('button', { class: 'btn', onclick: async () => {
        try { await api.post(`/api/content/${item.uuid}/associate`, { world: assocWorld.value }); toast('ok', 'Pack asociado al mundo', assocWorld.value); m.close(); }
        catch (e) { toast('bad', 'No se pudo asociar', e.message + (e.fix ? ' — ' + e.fix : '')); }
      } }, 'Asociar al mundo ↓') : null,
      full.installed ? h('button', { class: 'btn ghost', onclick: async () => {
        try { await api.post(`/api/content/${item.uuid}/dissociate`, { world: assocWorld.value }); toast('ok', 'Desasociado'); m.close(); }
        catch (e) { toast('bad', 'No se pudo desasociar', e.message); }
      } }, 'Desasociar del mundo ↓') : null,
      assocWorld,
    ));

    body.appendChild(h('button', { class: 'btn danger', style: 'margin-top:8px', onclick: () => {
      m.close();
      confirmDanger({
        title: `Eliminar "${item.name}" de la biblioteca`,
        message: 'Se borra de content/. El pack no debe estar instalado ni asociado a mundos.',
        confirmText: 'ELIMINAR',
        actionLabel: 'Eliminar pack',
        onConfirm: async () => { await api.del(`/api/content/${item.uuid}`); toast('ok', 'Pack eliminado'); repaint(); },
      });
    } }, 'Eliminar de la biblioteca'));
  } else {
    body.appendChild(h('p', { class: 'muted small' }, item.approved
      ? 'Contenido aprobado: puedes asociarlo a los mundos autorizados (permiso content.enableApproved).'
      : 'Este contenido no está aprobado para MiniAdmin.'));
  }

  const m = modal({ title: item.name, body, wide: true, footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cerrar')] });
}
