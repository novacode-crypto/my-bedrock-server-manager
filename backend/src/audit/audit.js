/**
 * audit.js — Registro de auditoría (JSONL diario) en data/audit/.
 * Cada entrada: ts, user, role, action, target, result, details, ip.
 */
'use strict';

const path = require('path');
const { DIRS } = require('../config');
const fsx = require('../util/fsx');

function auditFilePath(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return path.join(DIRS.audit, `audit-${y}${m}${d}.jsonl`);
}

function append({ user, role, action, target = '', result = 'ok', details = '', ip = '' }) {
  const entry = {
    ts: new Date().toISOString(),
    user: user ? String(user.username) : 'sistema',
    role: role || (user ? user.role : 'sistema'),
    action,
    target,
    result,
    details: typeof details === 'string' ? details.slice(0, 400) : JSON.stringify(details).slice(0, 400),
    ip,
  };
  try {
    fsx.appendLine(auditFilePath(), JSON.stringify(entry));
  } catch { /* la auditoría no debe romper la operación principal */ }
  return entry;
}

function listFiles() {
  try {
    return fsx.walkFiles(DIRS.audit).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
}

/**
 * Consulta con filtros. Límite de 5000 líneas escaneadas para mantener la respuesta ágil.
 */
function query({ from, to, user, action, result, q, limit = 200, offset = 0 } = {}) {
  const files = listFiles();
  const out = [];
  let scanned = 0;
  for (let i = files.length - 1; i >= 0 && scanned < 5000; i--) {
    const lines = fsx.readFile(files[i]).toString('utf8').split('\n').reverse();
    for (const line of lines) {
      if (scanned >= 5000 || out.length >= limit + offset) break;
      if (!line.trim()) continue;
      scanned++;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (from && e.ts < from) continue;
      if (to && e.ts > to) continue;
      if (user && e.user !== user) continue;
      if (action && !e.action.includes(action)) continue;
      if (result && e.result !== result) continue;
      if (q) {
        const hay = `${e.user} ${e.action} ${e.target} ${e.details}`.toLowerCase();
        if (!hay.includes(q.toLowerCase())) continue;
      }
      out.push(e);
    }
  }
  return { total: out.length, items: out.slice(offset, offset + limit) };
}

module.exports = { append, query, listFiles };
