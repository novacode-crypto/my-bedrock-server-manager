/**
 * safemode.js — Modo Seguro de recuperación.
 * Flujo: detener → diagnosticar → (opcional) desactivar contenido problemático →
 * restaurar el último estado bueno SIEMPRE con confirmación explícita → reiniciar → health.
 * Nunca realiza restauraciones destructivas silenciosamente.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');
const errors = require('../core/errors');
const bds = require('./bds');
const state = require('../core/state');

let lastReport = null;
let inProgress = false;

function status() {
  return { inProgress, report: lastReport };
}

/** 1-2. Detiene y diagnostica. Devuelve un informe explicado con un plan sugerido. */
async function enter({ requestedBy = null } = {}) {
  if (inProgress) throw errors.conflict('El Modo Seguro ya está en ejecución.');
  inProgress = true;
  try {
    const wasRunning = ['running', 'starting'].includes(bds.status().status);
    if (wasRunning) await bds.stop({ requestedBy });

    const health = await require('./health').runHealthChecks();
    const recentErrors = bds.getRing(300).filter((l) => l.level === 'ERROR' || l.level === 'FATAL').slice(-30);
    const worlds = require('./worlds');
    const active = state.get().activeWorld;
    const suspects = [];

    // Contenido asociado al mundo activo: candidatos a desactivar
    if (active) {
      const meta = worlds.loadMeta(active);
      if (meta && meta.packs) {
        for (const kind of ['behavior', 'resource']) {
          for (const ref of meta.packs[kind] || []) {
            suspects.push({ uuid: ref.uuid, kind, world: active });
          }
        }
      }
    }

    const backups = fsx.readJson(path.join(DIRS.backups, 'index.json'), [])
      .filter((b) => b.world === active).slice(0, 5);

    lastReport = {
      at: new Date().toISOString(),
      serverWasRunning: wasRunning,
      healthScore: health.score,
      healthStatus: health.status,
      failingChecks: health.checks.filter((c) => c.status === 'fail' || c.status === 'warn'),
      recentErrors,
      suspectContent: suspects,
      recentBackups: backups,
      activeWorld: active,
      steps: [
        'El servidor fue detenido de forma segura.',
        'Diagnóstico completo ejecutado (ver resultado abajo).',
        suspects.length ? 'Puedes desactivar el contenido asociado al mundo activo (acción reversible).'
          : 'No hay packs asociados al mundo activo: el problema puede ser de configuración o del propio mundo.',
        backups.length ? 'Puedes restaurar el último estado bueno (requiere escribir RESTAURAR).'
          : 'No hay backups de este mundo: NO es posible restaurar; revisa los diagnósticos.',
      ],
    };
    const { append: audit } = require('../audit/audit');
    audit({ user: requestedBy, action: 'safemode.enter', target: active || '-', details: `score ${health.score}` });
    const { push } = require('./notifications');
    push({ type: 'server', severity: 'info', title: 'Modo Seguro: diagnóstico listo', body: `Health ${health.score}/100. ${suspects.length} pack(s) sospechosos.` });
    return lastReport;
  } finally {
    inProgress = false;
  }
}

/** 3. Desactiva el contenido sospechoso del mundo activo (guarda copias en logs/safemode/). */
function disableSuspectContent({ requestedBy = null } = {}) {
  const report = lastReport;
  if (!report) throw errors.badRequest('Primero ejecuta el diagnóstico del Modo Seguro.');
  const worlds = require('./worlds');
  const active = report.activeWorld;
  if (!active) throw errors.badRequest('No hay mundo activo definido.');
  const backupDir = path.join(DIRS.logsCrashes.replace('crashes', 'safemode'), new Date().toISOString().replace(/[:.]/g, '-'));
  fsx.ensureDir(backupDir);
  const disabled = [];
  for (const kind of ['behavior', 'resource']) {
    const file = worlds.worldPackFile(active, kind);
    const before = fsx.readJson(file, []);
    if (!before.length) continue;
    fsx.writeJsonAtomic(path.join(backupDir, path.basename(file) + '.before.json'), before);
    const after = before.filter((r) => !report.suspectContent.some((s) => s.uuid === r.pack_id));
    fsx.writeJsonAtomic(file, after);
    const meta = worlds.loadMeta(active);
    if (meta && meta.packs) {
      meta.packs[kind] = after.map((r) => ({ uuid: r.pack_id, version: r.version }));
      worlds.saveMeta(meta);
    }
    disabled.push(...before.filter((r) => !after.some((x) => x.pack_id === r.pack_id)).map((r) => r.pack_id));
  }
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy, action: 'safemode.disable-content', target: active, details: disabled.join(', ') });
  return { disabled, backupDir, note: 'Los archivos previos se guardaron en logs/safemode/. Los packs siguen instalados; solo se quitaron del mundo.' };
}

/** 4. Restaura el último backup bueno del mundo activo (confirmación explícita obligatoria). */
async function restoreLastGood({ confirmText, requestedBy = null } = {}) {
  const report = lastReport;
  if (!report) throw errors.badRequest('Primero ejecuta el diagnóstico del Modo Seguro.');
  if (confirmText !== 'RESTAURAR') {
    throw errors.badRequest('Debes escribir RESTAURAR para confirmar.', { why: 'Restaurar reemplaza el mundo activo por el contenido del backup elegido.' });
  }
  if (!report.recentBackups.length) {
    throw errors.conflict('No hay backups disponibles para este mundo.');
  }
  const backups = require('./backups');
  const target = report.recentBackups[0];
  const res = await backups.restoreBackup(target.id, { confirmText: 'RESTAURAR', requestedBy });
  return { ...res, restoredFrom: target.file };
}

/** 5. Reinicia el servidor y ejecuta health check final. */
async function finish({ requestedBy = null } = {}) {
  const report = lastReport;
  const st = bds.status();
  let started = false;
  if (st.status !== 'running') {
    bds.start({ requestedBy });
    started = true;
  }
  const health = await require('./health').runHealthChecks();
  lastReport = null;
  const { append: audit } = require('../audit/audit');
  audit({ user: requestedBy, action: 'safemode.finish', details: `score ${health.score}` });
  return { started, health };
}

module.exports = { status, enter, disableSuspectContent, restoreLastGood, finish };
