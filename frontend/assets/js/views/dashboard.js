/**
 * dashboard.js — Vista principal: estado, métricas reales, salud breve,
 * acciones rápidas e información LAN.
 *
 * RENDIMIENTO Y CONSISTENCIA (importante):
 *  - El esqueleto se construye UNA vez; los refrescos actualizan valores EN EL
 *    SITIO (sin borrar el DOM). Así las tarjetas NO desaparecen ni reaparecen.
 *  - El estado en vivo llega por SSE (server:status / server:metrics) al
 *    instante; el sondeo HTTP es solo respaldo (cada 10 s).
 *  - Salud completa cada 45 s y datos LAN cada 60 s, actualizando en el sitio:
 *    la información visible nunca se vacía mientras se consulta la nueva.
 */
import { api } from '../core/api.js';
import { store, fmtUptime, fmtBytes, fmtAgo } from '../core/store.js';
import { h, toast, statusDot, emptyState, icon, confirmDanger, spinnerBtn, modal } from '../core/ui.js';
import { on } from '../core/sse.js';
import { onCleanup, navigate } from '../core/router.js';

export async function render(container) {
  container.innerHTML = '';

  const canManageInstances = store.me.role === 'superadmin' || (store.me.perms && store.me.perms['updates.apply']);

  // Rail de ACTIVIDAD EN VIVO: columna FIJA pegada al borde derecho, desde
  // debajo del topbar hasta el fondo de la pantalla (no es una tarjeta suelta).
  // Se adjunta al body (position:fixed) y se retira al salir de la vista; el
  // contenido principal deja su hueco con padding (CSS body.has-activity-rail).
  const wrap = h('div', { class: 'stack dash-main' });
  const activity = buildActivity();
  document.body.appendChild(activity.el);
  document.body.classList.add('has-activity-rail');
  onCleanup(() => { activity.el.remove(); document.body.classList.remove('has-activity-rail'); });
  container.appendChild(wrap);

  let last = null;              // último payload de /api/server/status (fusionado con SSE)
  let instSig = '';             // estructura de la tarjeta de instancias (solo repinta si cambia)
  let clientSig = '';           // versión de cliente mostrada en el hero

  /* ---------------- Esqueleto (una sola vez) ---------------- */

  // Hero: estado + acciones
  const heroTitle = h('h1', { style: 'margin-bottom:2px' }, 'Cargando estado...');
  const heroSub = h('div', { class: 'muted small' }, '');
  const heroClient = h('div', { class: 'small', style: 'margin-top:4px' });
  // Botones de acción: referencias para poder sincronizarlos con el estado
  // real del servidor. ANTES solo se reseteaban en el catch: si el POST iba
  // bien, el botón quedaba en "Iniciando..." para siempre. Ahora el estado
  // visible SIEMPRE lo dicta applyStatus (SSE + sondeo), no el clic.
  const btnStart = actionBtn('play', 'Iniciar', 'server.start', async (b) => {
    spinnerBtn(b, true, 'Iniciando...');
    try { await api.post('/api/server/start'); await refresh(); }
    catch (e) { toast('bad', 'No se pudo iniciar', e.message + (e.fix ? ' — ' + e.fix : '')); await refresh(); }
  });
  const btnStop = actionBtn('stop', 'Detener', 'server.stop', async (b) => {
    spinnerBtn(b, true, 'Deteniendo...');
    try { await api.post('/api/server/stop'); await refresh(); }
    catch (e) { toast('bad', 'No se pudo detener', e.message); await refresh(); }
  });
  const btnRestart = actionBtn('refresh', 'Reiniciar', 'server.restart', async (b) => {
    spinnerBtn(b, true, 'Reiniciando...');
    try { await api.post('/api/server/restart'); await refresh(); }
    catch (e) { toast('bad', 'No se pudo reiniciar', e.message); await refresh(); }
  });
  const btnBackup = actionBtn('database', 'Backup', 'backups.create', async (b) => {
    spinnerBtn(b, true, 'Creando...');
    try {
      await api.post('/api/backups', { scope: last && last.activeWorld ? 'world' : 'config', worldSlug: last ? last.activeWorld : null, label: 'Manual' });
      toast('ok', 'Backup creado');
      updateBackupStat();
    } catch (e) { toast('bad', 'Backup fallido', e.message); }
    spinnerBtn(b, false, 'Backup');
  });
  const hero = h('div', { class: 'card', style: 'display:flex;flex-wrap:wrap;gap:14px;align-items:center' },
    h('div', { class: 'grow' }, heroTitle, heroSub, heroClient),
    h('div', { class: 'row wrap' },
      btnStart, btnStop, btnRestart, btnBackup,
      h('a', { class: 'btn ghost', href: '#/consola' }, h('span', { html: icon('terminal', 16) }), 'Consola'),
    ),
  );
  wrap.appendChild(hero);

  // Métricas: celdas con referencias para actualizar en el sitio
  const mkStat = (label) => {
    const valueEl = h('div', { class: 'value' }, '—');
    const hintEl = h('div', { class: 'hint' }, '');
    return { el: h('div', { class: 'stat' }, h('div', { class: 'label' }, label), valueEl, hintEl), valueEl, hintEl };
  };
  const sEstado = mkStat('Estado');
  const sJugadores = mkStat('Jugadores');
  const sMundo = mkStat('Mundo activo');
  const sCpu = mkStat('CPU del servidor');
  const sRam = mkStat('RAM del servidor');
  const sPuerto = mkStat('Puerto Bedrock');
  const sPanel = mkStat('Panel');
  const sBackup = mkStat('Último backup');
  sMundo.el.style.cursor = 'pointer';
  sMundo.el.addEventListener('click', () => navigate('/mundos'));
  wrap.appendChild(h('div', { class: 'grid cols-4' },
    sEstado.el, sJugadores.el, sMundo.el, sCpu.el, sRam.el, sPuerto.el, sPanel.el, sBackup.el));

  // Instancias
  const instCard = h('div', { class: 'card' });
  wrap.appendChild(instCard);

  // Salud breve (se actualiza en el sitio; nunca se vacía mientras consulta)
  const healthCard = h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Comprobando salud del sistema...'));
  wrap.appendChild(healthCard);

  // Conexión LAN
  const lanCard = h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Consultando red local...'));
  wrap.appendChild(lanCard);

  /* ---------------- Pintado en el sitio ---------------- */

  function applyStatus(d) {
    if (!d) return;
    last = d;
    store.serverStatus = d;

    const running = d.status === 'running';
    const starting = d.status === 'starting';
    const stopping = d.status === 'stopping';
    const crashed = d.status === 'crashed' || d.status === 'crash_loop';
    const instName = d.instance && d.instance.name ? d.instance.name : 'Principal';

    // 0) BOTONES sincronizados con el estado REAL (arregla el botón clavado en
    //    "Iniciando..."): giran solo mientras la acción está en curso y vuelven
    //    a su etiqueta e icono cuando el servidor cambia de estado. La firma
    //    evita re-renderizar el botón en cada evento SSE.
    syncHeroBtn(btnStart, 'play', starting, 'Iniciando...', 'Iniciar', running, 'El servidor ya está en línea');
    syncHeroBtn(btnStop, 'stop', stopping, 'Deteniendo...', 'Detener', !running && !stopping && !starting, 'El servidor no está en línea');
    syncHeroBtn(btnRestart, 'refresh', false, '', 'Reiniciar', false, '');

    // 1) TEXTOS Y VALORES: se actualizan SIEMPRE en el sitio con textContent,
    //    que NO reconstruye nodos del DOM. Aunque llegue un evento por segundo,
    //    nada desaparece ni reaparece: cero parpadeo.
    heroTitle.textContent = starting ? `${instName} iniciando...`
      : running ? `${instName} en línea` : `${instName} detenido`;
    heroSub.textContent = running
      ? `Uptime ${fmtUptime(d.uptimeSec)} · ${d.playersOnline} jugador(es) conectados`
      : starting
        ? 'Bedrock está cargando el mundo; pasa a "en línea" al terminar.'
        : crashed
          ? (d.lastExit && d.lastExit.reason
            ? `El servidor se cerró solo: ${d.lastExit.reason}`
            : 'El servidor se cerró inesperadamente. Revisa la Consola y Salud y diagnóstico.')
          : d.installed ? 'Usa las acciones para iniciarlo. El mundo activo se cargará al arrancar.' : 'Bedrock Dedicated Server no está instalado: usa Descargar servidor.';

    // Versión SIEMPRE coherente con la instancia activa (backend resuelve:
    // proceso vivo → registro de la instancia → estado persistido)
    sEstado.valueEl.textContent = running ? 'En línea' : starting ? 'Iniciando' : crashed ? 'Error' : 'Detenido';
    sEstado.hintEl.textContent = d.version ? `BDS ${d.version}` : 'versión sin detectar';
    sJugadores.valueEl.textContent = String(d.playersOnline || 0);
    sJugadores.hintEl.textContent = (d.players || []).map((p) => p.name).join(', ') || 'nadie conectado';
    // El contador de la sidebar también arranca con el estado inicial (los
    // eventos SSE solo cubren lo que pasa DESPUÉS de abrir el panel)
    if (activity.countEl && typeof d.playersOnline === 'number') {
      activity.countEl.textContent = `${d.playersOnline} en línea`;
    }
    const active = d.activeWorld || null;
    sMundo.valueEl.textContent = active || '—';
    sMundo.hintEl.textContent = active ? 'cambiar en Mundos' : 'ninguno definido';
    const m = d.metrics || {};
    sCpu.valueEl.textContent = m.cpu === null || m.cpu === undefined ? 'n/d' : `${m.cpu}%`;
    sCpu.hintEl.textContent = m.available ? 'muestreo real del proceso' : 'no disponible en este entorno';
    sRam.valueEl.textContent = m.ramHuman || 'n/d';
    sRam.hintEl.textContent = `libre en el equipo: ${fmtBytes(m.systemFreeMem)}`;
    sPuerto.valueEl.textContent = `${d.instance && d.instance.port ? d.instance.port : 19132}/UDP`;
    sPuerto.hintEl.textContent = `IPv6: ${d.instance && d.instance.portv6 ? d.instance.portv6 : 19133}/UDP · propio de esta instancia`;
    sPanel.valueEl.textContent = `:${location.port}`;
    sPanel.hintEl.textContent = 'solo red local';

    // 2) RECONSTRUCCIONES ESTRUCTURALES: solo cuando el contenido cambia de
    //    verdad. Esto evita los flashes al reconstruir tarjetas con datos
    //    volátiles (uptime, jugadores...) que antes cambiaban cada segundo.
    const cSig = d.instance && d.instance.clientVersion ? d.instance.clientVersion : '';
    if (cSig !== clientSig) {
      clientSig = cSig;
      heroClient.innerHTML = '';
      heroClient.appendChild(cSig
        ? h('span', {}, h('b', {}, 'Cliente para los celulares: '), `Minecraft ${cSig} (misma versión exacta; la tienda la instala sola)`)
        : document.createTextNode(''));
    }
    const iSig = JSON.stringify([
      d.canSwitchInstance,
      (d.instances || []).map((i) => [i.id, i.name, i.version, i.clientVersion, i.port, i.portv6, i.installed, i.active]),
    ]);
    if (iSig !== instSig) {
      instSig = iSig;
      paintInstances(instCard, d);
    }
  }

  function updateMetrics(m) {
    if (!last) return;
    last = { ...last, metrics: { ...(last.metrics || {}), ...m } };
    sCpu.valueEl.textContent = m.cpu === null || m.cpu === undefined ? 'n/d' : `${m.cpu}%`;
    sCpu.hintEl.textContent = m.available ? 'muestreo real del proceso' : 'no disponible en este entorno';
    sRam.valueEl.textContent = m.ramHuman || 'n/d';
    sJugadores.valueEl.textContent = String(m.playersOnline !== undefined ? m.playersOnline : (last.playersOnline || 0));
  }

  async function refresh() {
    try { applyStatus(await api.get('/api/server/status')); }
    catch { /* la sesión puede haber caducado */ }
  }

  /* ---------------- Instancias (en el sitio) ---------------- */

  function paintInstances(card, st) {
    card.innerHTML = '';
    card.appendChild(h('div', { class: 'row' },
      h('h2', { style: 'margin:0' }, 'Servidores (instancias)'),
      h('span', { class: 'grow' }),
      canManageInstances ? h('button', { class: 'btn sm', onclick: () => createInstanceDialog() }, '+ Nueva instancia') : null,
    ));
    card.appendChild(h('p', { class: 'muted small', style: 'margin:4px 0 8px' },
      `Cada instancia es un servidor completo con su propia versión, mundo y puertos. Se activa una a la vez: la activa es la que gestiona el panel (${(st.instances || []).length} creadas).`));
    for (const it of st.instances || []) {
      card.appendChild(h('div', { class: 'row wrap', style: 'padding:8px 0;border-top:1px solid var(--line);gap:10px' },
        it.active ? h('span', { class: 'badge accent' }, 'activa') : null,
        h('b', {}, it.name),
        h('span', { class: 'mono muted small' }, it.version || 'versión sin detectar'),
        it.clientVersion ? h('span', { class: 'badge ok' }, `cliente ${it.clientVersion}`) : null,
        h('span', { class: 'muted small' }, `puertos UDP ${it.port}/${it.portv6} · ${it.installed ? 'instalada' : 'sin instalar'}`),
        h('span', { class: 'grow' }),
        canManageInstances && !it.active
          ? h('button', { class: 'btn sm', disabled: st.canSwitchInstance ? null : true, title: st.canSwitchInstance ? '' : 'Detén el servidor antes de cambiar de instancia', onclick: () => activateInstance(it) }, 'Activar') : null,
        canManageInstances && it.id !== 'principal'
          ? h('button', { class: 'btn sm danger', title: it.active ? 'Se cambiará a otra instancia automáticamente antes de borrarla' : '', onclick: () => deleteInstance(it) }, 'Eliminar') : null,
      ));
    }
  }

  function activateInstance(it) {
    const m = modal({
      title: `Activar "${it.name}"`,
      body: h('div', { class: 'stack' },
        h('p', { class: 'small' },
          `El panel pasará a gestionar esta instancia: Bedrock ${it.version || '?'} en los puertos UDP ${it.port}/${it.portv6} y SU PROPIO mundo (distinto al de la instancia actual). Los celulares se conectan con la IP del PC y el puerto ${it.port}.`),
        it.clientVersion ? h('div', { class: 'callout ok' },
          h('b', {}, `Cliente necesario: Minecraft ${it.clientVersion}`),
          h('div', { class: 'small muted' }, 'Entra solo quien tenga exactamente esa versión de juego en el celular.')) : null,
      ),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'btn primary', onclick: async (e) => {
          const b = e.target;
          spinnerBtn(b, true, 'Activando...');
          try { await api.post(`/api/instances/${it.id}/activate`); toast('ok', `Instancia activa: ${it.name}`); m.close(); instSig = ''; clientSig = ''; await refresh(); }
          catch (er) { toast('bad', 'No se pudo activar', er.message + (er.fix ? ' — ' + er.fix : '')); spinnerBtn(b, false, 'Activar'); }
        } }, 'Activar'),
      ],
    });
  }

  function deleteInstance(it) {
    confirmDanger({
      title: `Eliminar "${it.name}"`,
      message: it.active
        ? `Esta instancia está ACTIVA: el panel cambiará primero a otra instancia con servidor y luego borrará COMPLETAMENTE su carpeta (servers/${it.id}/): binarios, configuración y SU MUNDO. El servidor debe estar detenido. Esta acción no se puede deshacer. Escribe "${it.id}" para confirmar.`
        : `Se borrará COMPLETAMENTE la carpeta de esta instancia (servers/${it.id}/): binarios, configuración y SU MUNDO. Esta acción no se puede deshacer. Escribe "${it.id}" para confirmar.`,
      confirmText: it.id, actionLabel: 'Eliminar', danger: true,
      onConfirm: async () => {
        await api.del(`/api/instances/${it.id}`);
        toast('ok', 'Instancia eliminada', `servers/${it.id}/ se borró por completo.`);
        instSig = ''; clientSig = '';
        await refresh();
      },
    });
  }

  async function createInstanceDialog() {
    let catalog = null;
    try { catalog = await api.get('/api/updates/versions'); } catch (er) { toast('bad', 'No se pudo cargar el catálogo de versiones', er.message); return; }
    let channel = 'release'; // 'release' | 'preview'
    const name = h('input', { type: 'text', placeholder: 'Ej. Amigos (celulares viejos)', autocomplete: 'off', spellcheck: 'false', maxlength: '40' });
    const sel = h('select', {});
    const hint = h('div', { class: 'small muted' }, '');
    const warn = h('div', { class: 'small', style: 'display:none;color:var(--warn)' }, '');
    const clientOf = (v) => {
      const s = String(v || '');
      return s.includes('-preview') ? s : s.split('.').slice(0, 3).join('.');
    };
    const updHint = () => {
      hint.textContent = `Cliente necesario en los celulares: Minecraft ${clientOf(sel.value)}.`;
      warn.style.display = channel === 'preview' ? 'block' : 'none';
    };
    const paintVersions = () => {
      const list = (channel === 'release' ? catalog.release : catalog.preview) || [];
      sel.innerHTML = '';
      for (const v of list.slice(0, 120)) sel.appendChild(h('option', { value: v }, v));
      if (!list.length) sel.appendChild(h('option', { value: '' }, '(sin versiones)'));
      updHint();
    };
    const tabR = h('button', { class: 'btn seg-on', type: 'button', onclick: () => setChannel('release') }, 'Estables');
    const tabP = h('button', { class: 'btn', type: 'button', onclick: () => setChannel('preview') }, 'Previews (beta)');
    function setChannel(ch) {
      channel = ch;
      tabR.classList.toggle('seg-on', ch === 'release');
      tabP.classList.toggle('seg-on', ch === 'preview');
      paintVersions();
    }
    paintVersions();
    sel.addEventListener('change', updHint);
    const m = modal({
      title: 'Nueva instancia de servidor',
      body: h('div', { class: 'stack' },
        h('p', { class: 'small' }, 'Crea otro servidor completo: versión oficial verificada, su propio mundo y sus propios puertos. La instancia activa sigue intacta y puedes alternar entre ellas desde aquí.'),
        h('div', { class: 'field' }, h('label', {}, 'Nombre'), name),
        h('div', { class: 'field' }, h('label', {}, 'Canal'), h('div', { class: 'row' }, tabR, tabP)),
        h('div', { class: 'field' }, h('label', {}, 'Versión del servidor'), sel),
        hint,
        warn,
        h('p', { class: 'small muted' }, 'Regla de Bedrock: el celular debe tener EXACTAMENTE la versión de juego del servidor. Para versiones antiguas (ej. 1.21.x), las tiendas ya no las ofrecen: úsalas solo para celulares que no pueden actualizar.'),
      ),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'btn primary', onclick: async (e) => {
          const b = e.target;
          if (!sel.value) { toast('bad', 'No hay versión seleccionada', 'El catálogo no trajo versiones para ese canal.'); return; }
          spinnerBtn(b, true, 'Creando (descarga y verifica)...');
          try {
            await api.post('/api/instances', { name: name.value, version: sel.value, channel });
            toast('ok', 'Instancia creada', `El progreso se mostró en pantalla; el cliente para esos celulares es Minecraft ${clientOf(sel.value)}.`);
            m.close();
            instSig = ''; clientSig = ''; await refresh();
          } catch (er) {
            toast('bad', 'No se pudo crear la instancia', er.message + (er.fix ? ' — ' + er.fix : ''));
            spinnerBtn(b, false, 'Crear instancia');
          }
        } }, 'Crear instancia'),
      ],
    });
  }

  /* ---------------- Salud breve (en el sitio, cada 45 s) ---------------- */

  async function updateHealth() {
    try {
      const res = await api.get('/api/health?run=1');
      const iconMap = { green: 'ok', yellow: 'warn', red: 'bad' };
      const top = res.checks.filter((c) => c.status === 'fail' || c.status === 'warn').slice(0, 4);
      // Repinta SOLO si el resultado cambió: evita cualquier parpadeo en las
      // comprobaciones periódicas.
      const sig = JSON.stringify([res.score, res.summary, top.map((c) => [c.id, c.message, c.fix])]);
      if (sig === healthSig) return;
      healthSig = sig;
      healthCard.innerHTML = '';
      healthCard.appendChild(h('div', { class: 'row' },
        h('span', { class: `badge ${iconMap[res.status]}`, style: 'font-size:14px' }, `${res.score}/100`),
        h('b', {}, res.summary),
        h('span', { class: 'grow' }),
        h('a', { class: 'btn sm ghost', href: '#/salud' }, 'Ver diagnóstico completo'),
      ));
      if (top.length) {
        healthCard.appendChild(h('div', { class: 'mt' },
          top.map((c) => h('div', { class: 'row', style: 'padding:5px 0' },
            h('span', { class: `dot ${c.status === 'fail' ? 'bad' : 'warn'}` }),
            h('span', { class: 'grow small' }, c.message),
            c.fix ? h('span', { class: 'muted small', style: 'max-width:40%;text-align:right' }, c.fix) : null,
          )),
        ));
      }
    } catch { /* mantiene lo último mostrado; no vacía la tarjeta */ }
  }

  async function updateBackupStat() {
    try {
      const res = await api.get('/api/backups');
      const items = res.items || res.backups || [];
      const lastB = items.length ? items.reduce((a, b) => ((b.createdAt || '') > (a.createdAt || '') ? b : a)) : null;
      sBackup.valueEl.textContent = lastB ? fmtAgo(lastB.createdAt) : '—';
      sBackup.hintEl.textContent = lastB ? `${items.length} backup(s) · crear más en Backups` : 'consulta Backups';
    } catch { /* no crítico */ }
  }

  /* ---------------- Conexión LAN (en el sitio, cada 60 s) ---------------- */

  async function updateLan() {
    try {
      const lan = await api.get('/api/system/network');
      const sig = JSON.stringify([lan.primary, lan.bdsPort, lan.panelUrlLan]);
      if (sig === lanSig) return;
      lanSig = sig;
      lanCard.innerHTML = '';
      lanCard.appendChild(h('h2', {}, 'Conexión para jugadores'));
      if (lan.primary) {
        lanCard.appendChild(h('div', { class: 'kv' },
          h('dt', {}, 'IP del servidor'), h('dd', {}, lan.primary),
          h('dt', {}, 'Puerto'), h('dd', {}, `${lan.bdsPort} (UDP)`),
          h('dt', {}, 'Panel'), h('dd', {}, lan.panelUrlLan),
        ));
        lanCard.appendChild(h('p', { class: 'muted small mt' }, 'En Minecraft: Jugar → Servidores → Añadir servidor. Comparte estos datos; la guía completa está en Red LAN.'));
        lanCard.appendChild(h('a', { class: 'btn sm ghost', href: '#/red' }, 'Abrir guía de conexión'));
      } else {
        lanCard.appendChild(h('div', { class: 'muted small' }, 'Sin interfaz LAN detectada: conecta el PC a la red Wi-Fi o por cable.'));
      }
    } catch { /* mantiene lo último mostrado */ }
  }

  function actionBtn(ic, label, perm, fn) {
    const can = store.me.role === 'superadmin' || (store.me.perms && store.me.perms[perm]);
    if (!can) return null;
    const b = h('button', { class: perm === 'server.start' ? 'btn primary' : 'btn' }, h('span', { html: icon(ic, 16) }), label);
    b.addEventListener('click', () => fn(b));
    return b;
  }

  /**
   * Pinta un botón del hero según el estado del servidor. Restaura SIEMPRE el
   * icono junto a la etiqueta (spinnerBtn solo deja texto). La firma anterior
   * evita reescribir el DOM en cada evento SSE con el mismo estado.
   */
  function syncHeroBtn(b, ic, spin, spinLabel, idleLabel, disabled = false, title = '') {
    if (!b) return;
    const sig = `${spin ? 1 : 0}|${spin ? spinLabel : idleLabel}|${disabled ? 1 : 0}|${title}`;
    if (b.dataset.heroState === sig) return;
    b.dataset.heroState = sig;
    b.innerHTML = '';
    if (spin) b.appendChild(h('span', { class: 'spin' }));
    else b.appendChild(h('span', { html: icon(ic, 16) }));
    b.appendChild(document.createTextNode(' ' + (spin ? spinLabel : idleLabel)));
    b.disabled = !!disabled;
    b.title = title || '';
  }

  /* ---------------- Sidebar: Actividad en vivo ---------------- */
  // Entra/salida/chat de jugadores y eventos del servidor, en tiempo real por
  // SSE. El feed scrollea SOLO él (overflow-y:auto): la tarjeta es sticky y no
  // se mueve con la página. Máximo 150 items: los viejos se descartan.
  function buildActivity() {
    const feed = h('div', { class: 'activity-feed' });
    const countEl = h('span', { class: 'badge accent act-count' }, '— en línea');
    const clearBtn = h('button', { class: 'btn sm ghost act-clear', title: 'Vaciar lo mostrado (no borra nada del servidor)', 'aria-label': 'Vaciar actividad', onclick: () => { feed.innerHTML = ''; } }, h('span', { html: icon('trash', 14) }));
    const card = h('aside', { class: 'activity-rail', 'aria-label': 'Actividad en vivo' },
      h('div', { class: 'activity-head' },
        h('h2', { style: 'margin:0;display:flex;align-items:center;gap:8px' }, h('span', { class: 'live-dot' }), 'Actividad en vivo'),
        h('span', { class: 'grow' }),
        countEl,
        clearBtn,
      ),
      h('p', { class: 'muted small activity-sub' }, 'Jugadores, chat y eventos del servidor al instante.'),
      feed,
    );

    const MAX = 150;
    const hhmm = (iso) => { const d = iso ? new Date(iso) : new Date(); return d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }); };
    function add({ type, ic, html, ts, key }) {
      const when = ts ? new Date(ts) : new Date();
      const item = h('div', { class: `act-item act-${type}` },
        h('span', { class: 'act-ic', html: icon(ic, 14) }),
        h('div', { class: 'act-tx' }, html),
        h('span', { class: 'act-time', title: when.toLocaleString('es') }, hhmm(ts)),
      );
      if (key) item.dataset.actKey = key;
      feed.prepend(item);
      while (feed.children.length > MAX) feed.removeChild(feed.lastChild);
    }
    // Claves por (nombre|tipo|minuto): evitan el mismo evento DOS veces cuando
    // la semilla del historial y el SSE en vivo se cruzan al abrir el panel.
    const minuteOf = (ts) => { const d = ts ? new Date(ts) : new Date(); return `${d.getHours()}:${d.getMinutes()}`; };
    const actKey = (kind, name, ts) => `${name}|${kind}|${minuteOf(ts)}`;
    const hasKey = (key) => !!feed.querySelector(`[data-act-key="${window.CSS.escape(key)}"]`);

    const offJoin = on('player:join', (p) => { const k = actKey('join', p.name); if (hasKey(k)) return; add({ type: 'join', ic: 'users', html: h('span', {}, h('b', {}, p.name), ' entró al servidor'), key: k }); });
    const offLeave = on('player:leave', (p) => { const k = actKey('leave', p.name); if (hasKey(k)) return; add({ type: 'leave', ic: 'x', html: h('span', {}, h('b', {}, p.name), ' salió del servidor'), key: k }); });
    const offChat = on('player:chat', (p) => {
      if (p.broadcast) add({ type: 'say', ic: 'bell', html: h('span', {}, h('b', {}, 'Servidor'), ': ', p.text) });
      else add({ type: 'chat', ic: 'chat', html: h('span', {}, h('b', {}, p.name), ': ', p.text) });
    });

    // Estado del servidor: un item SOLO cuando cambia (no cada segundo)
    let prevStatus = null;
    const STATUS_ITEM = {
      starting: { type: 'srv-info', ic: 'refresh', t: 'Iniciando el servidor...' },
      running: { type: 'srv-ok', ic: 'play', t: 'Servidor en línea' },
      stopped: { type: 'srv-off', ic: 'stop', t: 'Servidor detenido' },
      crashed: { type: 'srv-bad', ic: 'alert', t: 'El servidor se cerró inesperadamente' },
      crash_loop: { type: 'srv-bad', ic: 'alert', t: 'El servidor falla repetidamente' },
    };
    const offStatus = on('server:status', (d) => {
      const st = d && d.status;
      if (st && st !== prevStatus) {
        prevStatus = st;
        const si = STATUS_ITEM[st];
        if (si) add({ type: si.type, ic: si.ic, html: h('span', {}, si.t) });
      }
      if (d && typeof d.playersOnline === 'number') countEl.textContent = `${d.playersOnline} en línea`;
    });
    // Métricas: solo el contador "N en línea" (la telemetría NO entra al feed)
    const offMetrics = on('server:metrics', (m) => {
      if (m && typeof m.playersOnline === 'number') countEl.textContent = `${m.playersOnline} en línea`;
      else if (m && Array.isArray(m.playersList)) countEl.textContent = `${m.playersList.length} en línea`;
    });
    // Backups y actualizaciones: solo cuando CAMBIA la fase (no cada porcentaje)
    let lastBackupSig = '';
    const offBackup = on('backup:progress', (b) => {
      const sig = `${b.id}|${b.phase}`;
      if (sig === lastBackupSig) return;
      lastBackupSig = sig;
      const bad = /fail|error/i.test(String(b.phase || ''));
      add({ type: bad ? 'srv-bad' : 'backup', ic: 'database', html: h('span', {}, h('b', {}, 'Backup'), ' — ', b.message || b.phase || 'en curso') });
    });
    let lastUpdSig = '';
    const offUpd = on('update:progress', (u) => {
      if (String(u.phase || '') === lastUpdSig) return;
      lastUpdSig = String(u.phase || '');
      add({ type: 'update', ic: 'download', html: h('span', {}, h('b', {}, 'Actualización'), ' — ', u.message || u.phase || 'en curso') });
    });
    const offWorld = on('world:changed', () => add({ type: 'world', ic: 'world', html: h('span', {}, 'Mundos actualizados') }));

    // Semilla con el historial reciente de entra/salida (el chat histórico no
    // existe: no se inventa). Orden más viejo → más nuevo con prepend: el más
    // nuevo queda arriba, igual que los eventos en vivo. La misma clave que
    // usan los eventos vivos evita duplicados si llegan a cruzarse.
    api.get('/api/players/history?limit=20').then((res) => {
      for (const ev of (res.events || []).slice().reverse()) {
        if (ev.kind !== 'join' && ev.kind !== 'leave') continue;
        const k = actKey(ev.kind, ev.name, ev.ts);
        if (hasKey(k)) continue;
        add({ type: ev.kind, ic: ev.kind === 'join' ? 'users' : 'x', html: h('span', {}, h('b', {}, ev.name), ev.kind === 'join' ? ' entró al servidor' : ' salió del servidor'), ts: ev.ts, key: k });
      }
    }).catch(() => { /* sin historial: la sidebar queda lista para lo en vivo */ });

    onCleanup(() => { offJoin(); offLeave(); offChat(); offStatus(); offMetrics(); offBackup(); offUpd(); offWorld(); });
    return { el: card, countEl };
  }

  let healthSig = '';
  let lanSig = '';
  /* ---------------- Ciclos y eventos en vivo ---------------- */

  // Estado en vivo por SSE: actualiza AL INSTANTE (el chip del topbar también)
  const offStatus = on('server:status', (p) => { if (last) applyStatus({ ...last, ...p }); else refresh(); });
  const offMetrics = on('server:metrics', updateMetrics);

  // Cambios de mundos (crear/borrar/activar): el Dashboard se refresca SOLO,
  // sin recargar la página — así un mundo borrado desaparece al instante de
  // "Mundo activo" y de las tarjetas, sin esperar al sondeo ni refrescar a mano.
  let worldPending = false;
  const offWorld = on('world:changed', () => {
    if (worldPending) return;
    worldPending = true;
    setTimeout(() => {
      worldPending = false;
      refresh();
      updateBackupStat();
    }, 400);
  });

  onCleanup(() => {
    offStatus(); offMetrics(); offWorld();
    clearInterval(statusTimer); clearInterval(healthTimer); clearInterval(lanTimer);
  });

  // Sondeo de respaldo (por si el SSE se cae) + datos que no van por SSE
  const statusTimer = setInterval(refresh, 10000);
  const healthTimer = setInterval(updateHealth, 45000);
  const lanTimer = setInterval(updateLan, 60000);

  await refresh();
  await Promise.all([updateHealth(), updateLan(), updateBackupStat()]);
}
