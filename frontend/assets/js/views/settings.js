/**
 * settings.js — Configuración, actualizaciones, Safe Mode, firewall, auto-arranque
 * y comandos aprobados para MiniAdmin (todo solo SuperAdmin).
 */
import { api } from '../core/api.js';
import { store, fmtBytes } from '../core/store.js';
import { h, toast, confirmDanger, emptyState, icon, badge } from '../core/ui.js';
import { on } from '../core/sse.js';
import { onCleanup } from '../core/router.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('h1', {}, 'Configuración'));
  const wrap = h('div', { class: 'stack' });
  container.appendChild(wrap);

  await general(wrap);
  await updates(wrap);
  await safeMode(wrap);
  await approvedCommands(wrap);
  await firewall(wrap);
  await autostart(wrap);
}

async function general(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  const cfg = await api.get('/api/system/config');
  card.appendChild(h('h2', {}, 'General'));
  const port = h('input', { type: 'number', value: cfg.panel.port, min: '1', max: '65535' });
  const keep = h('input', { type: 'number', value: cfg.backup.keepPerWorld, min: '1', max: '100' });
  const recEnabled = h('input', { type: 'checkbox' }); recEnabled.checked = cfg.autoRecovery.enabled;
  const recMax = h('input', { type: 'number', value: cfg.autoRecovery.maxAttempts, min: '1', max: '10' });
  const recBackoff = h('input', { type: 'number', value: cfg.autoRecovery.backoffSeconds, min: '10', max: '600' });
  card.appendChild(h('div', { class: 'grid cols-2' },
    h('div', { class: 'field' }, h('label', {}, 'Puerto del panel (TCP)'), port,
      h('span', { class: 'help' }, 'Requiere reiniciar el panel y abrir el nuevo puerto en el firewall.')),
    h('div', { class: 'field' }, h('label', {}, 'Backups conservados por mundo'), keep),
    h('label', { class: 'checkbox-row' }, recEnabled, h('span', { class: 'lbl' }, 'Auto-recovery ante caídas inesperadas',
      h('small', {}, 'Reinicios controlados con límite; nunca un bucle infinito.'))),
    h('div', { class: 'field' }, h('label', {}, 'Máx. intentos de recuperación'), recMax),
    h('div', { class: 'field' }, h('label', {}, 'Espera entre intentos (s)'), recBackoff),
  ));
  card.appendChild(h('button', { class: 'btn primary', onclick: async () => {
    try {
      await api.put('/api/system/config', {
        panel: { port: parseInt(port.value, 10) },
        backup: { keepPerWorld: parseInt(keep.value, 10) },
        autoRecovery: { enabled: recEnabled.checked, maxAttempts: parseInt(recMax.value, 10), backoffSeconds: parseInt(recBackoff.value, 10) },
      });
      toast('ok', 'Configuración guardada');
    } catch (e) { toast('bad', 'No se pudo guardar', e.message); }
  } }, 'Guardar configuración'));
}

async function updates(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Actualizaciones de Bedrock'));
  card.appendChild(h('p', { class: 'muted small' },
    '¿Quieres instalar una versión concreta (antigua o preview) en lugar de la última? Usa la sección ',
    h('a', { href: '#/descargar' }, 'Descargar servidor'),
    ', que lista todas las versiones desde espejos verificados y las instala con verificación SHA-256.'));
  const status = h('div', {}, h('div', { class: 'muted small' }, 'Consultando versión instalada...'));
  card.appendChild(status);
  const progress = h('div', { class: 'mt' });
  card.appendChild(progress);
  const bar = h('div', { class: 'progress hidden' }, h('div', { class: 'bar', style: 'width:0%' }));
  const msg = h('div', { class: 'muted small mt' });
  progress.appendChild(bar); progress.appendChild(msg);

  try {
    const cur = await api.get('/api/server/status');
    status.innerHTML = '';
    status.appendChild(h('div', { class: 'row' },
      h('span', {}, `Versión instalada: `), h('b', {}, cur.version || 'sin detectar (inicia el servidor una vez)'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: (e) => check(e.target) }, 'Buscar actualización oficial'),
    ));
  } catch { status.innerHTML = ''; }

  const off = on('update:progress', (p) => {
    bar.classList.remove('hidden');
    bar.querySelector('.bar').style.width = `${p.pct}%`;
    msg.textContent = p.message || '';
  });
  onCleanup(() => off());

  async function check(btn) {
    btn.disabled = true;
    msg.textContent = 'Consultando minecraft.net (necesita Internet)...';
    try {
      const res = await api.get('/api/updates/check');
      status.innerHTML = '';
      const up = res.updateAvailable;
      status.appendChild(h('div', {},
        h('p', {}, h('b', {}, res.current || 'sin detectar'), '  →  ', h('b', { style: up ? 'color:var(--ok)' : '' }, res.latest)),
        h('p', { class: 'muted small' }, up === false ? 'Ya tienes la última versión estable oficial.' :
          up ? 'Antes de actualizar: se creará un backup Before Update automático y el servidor se detendrá limpiamente. Tus mundos y configuración se conservan.'
            : 'La versión actual no se pudo detectar; inicia el servidor una vez y vuelve a intentarlo.'),
        up ? h('div', { class: 'row wrap' },
          h('button', { class: 'btn primary', onclick: () => apply(res.latest) }, 'Actualizar con descarga oficial'),
          h('label', { class: 'btn' }, 'Usar zip ya descargado',
            h('input', { type: 'file', accept: '.zip', style: 'display:none', onchange: (e) => applyManual(e.target.files[0]) })),
        ) : null,
      ));
    } catch (e) {
      msg.textContent = e.message + (e.fix ? ' — ' + e.fix : '');
    }
    btn.disabled = false;
  }

  async function apply(version) {
    confirmDanger({
      title: `Actualizar Bedrock a ${version}`,
      message: 'Procedimiento: backup Before Update → stop limpio → extracción oficial conservando mundos, server.properties y permissions.json → validar → reiniciar → health check. Si algo falla, el backup queda intacto para recuperación.',
      confirmText: 'ACTUALIZAR', actionLabel: 'Actualizar', danger: false,
      onConfirm: async () => {
        try {
          const res = await api.post('/api/updates/apply', { version, confirm: 'ACTUALIZAR' });
          toast('ok', 'Actualización completada', `Health: ${res.health.score}/100. Backup Before Update: ${res.backup.file}`);
        } catch (e) { toast('bad', 'La actualización se detuvo', e.message + (e.fix ? ' — ' + e.fix : '')); }
      },
    });
  }

  async function applyManual(file) {
    if (!file) return;
    confirmDanger({
      title: 'Actualizar desde zip oficial',
      message: 'Se validará el zip (CRC + bedrock_server.exe) antes de tocar nada. Mismo procedimiento seguro.',
      confirmText: 'ACTUALIZAR', actionLabel: 'Actualizar', danger: false,
      onConfirm: async () => {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const res = await api.rawPost('/api/updates/apply-manual', bytes, 'application/zip', file.name, { 'X-Confirm': 'ACTUALIZAR' });
          toast('ok', 'Actualización completada', `Health: ${res.health.score}/100`);
        } catch (e) { toast('bad', 'La actualización se detuvo', e.message + (e.fix ? ' — ' + e.fix : '')); }
      },
    });
  }
}

async function safeMode(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Modo Seguro'));
  card.appendChild(h('p', { class: 'muted small' },
    'Recuperación controlada: detiene el servidor, diagnostica, permite desactivar contenido sospechoso (reversible) y restaurar el último estado bueno SOLO con confirmación explícita.'));
  const out = h('div', { class: 'stack' });
  card.appendChild(h('button', { class: 'btn', onclick: async (e) => {
    e.target.disabled = true;
    try {
      const r = await api.post('/api/safemode/enter');
      paintReport(r);
    } catch (e2) { toast('bad', 'No se pudo entrar en Modo Seguro', e2.message); }
    e.target.disabled = false;
  } }, 'Entrar en Modo Seguro (diagnóstico)'));
  card.appendChild(out);

  function paintReport(r) {
    out.innerHTML = '';
    out.appendChild(h('div', { class: `callout ${r.healthStatus === 'red' ? 'danger' : r.healthStatus === 'yellow' ? 'warn' : 'ok'}` },
      h('b', {}, `Diagnóstico: ${r.healthScore}/100`), r.healthSummary || ''));
    if (r.failingChecks.length) {
      out.appendChild(h('b', { class: 'small' }, 'Avisos:'));
      for (const c of r.failingChecks) out.appendChild(h('div', { class: 'small' }, `• ${c.title}: ${c.message}`));
    }
    if (r.recentErrors.length) {
      out.appendChild(h('b', { class: 'small mt' }, 'Errores recientes en la consola:'));
      for (const l of r.recentErrors.slice(0, 6)) out.appendChild(h('div', { class: 'small mono' }, l.text.slice(0, 120)));
    }
    const row = h('div', { class: 'row wrap mt' });
    if (r.suspectContent.length) {
      row.appendChild(h('button', { class: 'btn', onclick: async () => {
        try { const res = await api.post('/api/safemode/disable-content'); toast('ok', 'Contenido desactivado', `${res.disabled.length} pack(s) retirados del mundo (archivos previos guardados).`); }
        catch (e) { toast('bad', 'No se pudo desactivar', e.message); }
      } }, `Desactivar ${r.suspectContent.length} pack(s) sospechoso(s)`));
    }
    if (r.recentBackups.length) {
      row.appendChild(h('button', { class: 'btn warn', onclick: () => {
        confirmDanger({
          title: 'Restaurar último estado bueno',
          message: `Se restaurará "${r.recentBackups[0].file}" sobre el mundo "${r.activeWorld}". El estado actual se protege antes con un backup Recovery.`,
          confirmText: 'RESTAURAR', actionLabel: 'Restaurar',
          onConfirm: async () => {
            try { const res = await api.post('/api/safemode/restore-last-good', { confirmText: 'RESTAURAR' }); toast('ok', 'Restaurado', res.restoredFrom); }
            catch (e) { toast('bad', 'No se pudo restaurar', e.message); }
          },
        });
      } }, `Restaurar último backup bueno (${r.recentBackups[0].label})`));
    }
    row.appendChild(h('button', { class: 'btn primary', onclick: async () => {
      try { const res = await api.post('/api/safemode/finish'); toast('ok', 'Servidor reiniciado', `Health: ${res.health.score}/100`); out.innerHTML = ''; }
      catch (e) { toast('bad', 'No se pudo reiniciar', e.message); }
    } }, 'Reiniciar servidor y verificar'));
    out.appendChild(row);
  }
}

async function approvedCommands(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Comandos Bedrock aprobados para MiniAdmin'));
  card.appendChild(h('p', { class: 'muted small' }, 'Los MiniAdmin solo pueden ejecutar comandos cuya expresión regular esté en esta lista. Ejemplos seguros preconfigurados.'));
  const res = await api.get('/api/settings/approved-commands');
  const list = h('div', { class: 'stack' });
  card.appendChild(list);
  const rows = [];
  for (const cmd of res.commands) rows.push(commandRow(cmd));
  list.appendChild(...rows);
  function commandRow(cmd) {
    const pattern = h('input', { type: 'text', value: cmd.pattern, class: 'mono', style: 'font-size:12px' });
    const desc = h('input', { type: 'text', value: cmd.description });
    const row = h('div', { class: 'row wrap' },
      h('div', { class: 'grow', style: 'flex:2' }, pattern),
      h('div', { class: 'grow' }, desc),
      h('button', { class: 'btn sm danger ghost', html: icon('trash', 14), onclick: () => { row.remove(); } }));
    row.dataset.kind = 'cmd';
    return row;
  }
  const addBtn = h('button', { class: 'btn sm', onclick: () => list.appendChild(commandRow({ pattern: '^list$', description: 'nuevo comando' })) }, 'Añadir comando');
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    const commands = [...list.querySelectorAll('[data-kind="cmd"]')].map((row) => ({
      pattern: row.querySelector('input:nth-of-type(1)').value.trim(),
      description: row.querySelectorAll('input')[1].value.trim(),
    })).filter((c) => c.pattern);
    try { await api.put('/api/settings/approved-commands', { commands }); toast('ok', 'Lista guardada', `${commands.length} comandos aprobados`); }
    catch (e) { toast('bad', 'No se pudo guardar', e.message); }
  } }, 'Guardar lista');
  card.appendChild(h('div', { class: 'row mt' }, addBtn, saveBtn));
}

async function firewall(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Firewall de Windows (solo LAN)'));
  const status = h('div', { class: 'muted small' }, 'Comprobando...');
  card.appendChild(status);
  card.appendChild(h('div', { class: 'row mt' }, h('button', { class: 'btn', onclick: async (e) => {
    e.target.disabled = true;
    try {
      const r = await api.post('/api/system/firewall/apply');
      const ok = r.status && r.status.bds && r.status.panel;
      if (r.mode === 'direct') toast(ok ? 'ok' : 'warn', ok ? 'Reglas aplicadas y verificadas' : 'No se pudieron verificar las reglas', ok ? 'El panel tiene permisos de administrador: no hizo falta ningún aviso.' : 'Revisa el mensaje en Salud y diagnóstico.');
      else toast(ok ? 'ok' : 'info', ok ? 'Reglas aplicadas y verificadas' : 'Aviso de administrador lanzado', ok ? 'Verificado en Windows Firewall.' : 'Si no aceptaste el aviso, las reglas no se aplicaron.');
      refreshFw();
    }
    catch (e2) { toast('bad', 'No se pudo aplicar', e2.message); }
    e.target.disabled = false;
  } }, 'Aplicar reglas')));
  await refreshFw();
  async function refreshFw() {
    try {
      const st = await api.get('/api/system/firewall');
      status.innerHTML = '';
      if (!st.supported) { status.textContent = st.note; return; }
      status.appendChild(h('div', {},
        h('div', { class: 'row' }, h('span', { class: `dot ${st.bds ? 'ok' : 'warn'}` }), 'Minecraft Bedrock BDS (UDP-In) · puerto de juego UDP (rango 19132-19160 para todas las instancias)'),
        h('div', { class: 'row' }, h('span', { class: `dot ${st.panel ? 'ok' : 'warn'}` }), 'Panel Bedrock Server Manager (TCP-In) · puerto del panel'),
      ));
      if (st.simplewall) {
        status.appendChild(h('div', { class: 'callout warn mt' },
          h('b', {}, 'simplewall detectado'),
          h('div', { class: 'small' }, 'simplewall filtra APARTE de Windows Firewall: aunque las reglas de arriba estén bien, bloquea todo lo que no esté en su lista. Abre simplewall y marca bedrock_server.exe y node.exe como permitidas (checkbox verde) y pulsa su botón Aplicar.')));
      }
    } catch { status.textContent = 'No disponible'; }
  }
}

async function autostart(wrap) {
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Arranque automático con Windows'));
  const status = h('div', { class: 'muted small' }, 'Comprobando tareas programadas...');
  card.appendChild(status);
  try {
    const st = await api.get('/api/system/autostart');
    status.innerHTML = '';
    if (!st.supported) { status.textContent = st.note; return; }
    const mk = (label, key) => {
      const cb = h('input', { type: 'checkbox' });
      cb.checked = !!st[key];
      cb.addEventListener('change', async () => {
        try {
          const body = {}; body[key] = cb.checked;
          const res = await api.post('/api/system/autostart', body);
          if (!res.ok) toast('warn', 'No se registró la tarea', res.note || 'Revisa permisos o hazlo a mano (docs/CONFIGURATION.md).');
          else toast('ok', 'Preferencia guardada', label);
        } catch (e) { toast('bad', 'Error', e.message); cb.checked = !cb.checked; }
      });
      return h('label', { class: 'checkbox-row' }, cb, h('span', { class: 'lbl' }, label,
        h('small', {}, key === 'server' ? 'Tarea programada MinecraftBedrockServer (start-server.bat)' : 'Tarea programada MinecraftBedrockPanel (start-panel.bat)')));
    };
    status.appendChild(mk('Iniciar el servidor Bedrock al arrancar Windows', 'server'));
    status.appendChild(mk('Iniciar el panel web al arrancar Windows', 'panel'));
  } catch { status.textContent = 'No disponible en este entorno.'; }
}
