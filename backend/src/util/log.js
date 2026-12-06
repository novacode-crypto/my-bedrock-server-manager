/**
 * log.js — Logger del panel con rotación diaria en logs/panel/.
 * Nivel controlado por MBS_LOG_LEVEL (debug|info|warn|error).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./fsx');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const COLORS = { debug: '\x1b[90m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' };
const RESET = '\x1b[0m';

let logDir = null;
let threshold = LEVELS[process.env.MBS_LOG_LEVEL] || LEVELS.info;

function init(dir) {
  logDir = dir;
  ensureDir(dir);
}

function stamp() {
  const d = new Date();
  return d.toISOString();
}

function dayFile(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `panel-${y}${m}${d}.log`;
}

function write(level, args) {
  if (LEVELS[level] < threshold) return;
  const line = `${stamp()} [${level.toUpperCase()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  // Consola (si es TTY, coloreado)
  if (process.stdout.isTTY) console.log(COLORS[level] + line + RESET);
  else console.log(line);
  if (logDir) {
    try {
      fs.appendFileSync(path.join(logDir, dayFile()), line + '\n', 'utf8');
    } catch { /* el logging no debe tumbar el panel */ }
  }
}

module.exports = {
  init,
  setLevel(name) { if (LEVELS[name]) threshold = LEVELS[name]; },
  debug: (...a) => write('debug', a),
  info: (...a) => write('info', a),
  warn: (...a) => write('warn', a),
  error: (...a) => write('error', a),
};
