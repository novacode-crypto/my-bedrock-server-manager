/**
 * state.js — Estado persistente del panel (data/state.json).
 * Guarda el mundo activo, versión de BDS detectada, información de instalación
 * y el último health check. Es pequeño y se escribe de forma atómica.
 */
'use strict';

const { DIRS } = require('../config');
const fsx = require('../util/fsx');

const DEFAULT_STATE = {
  activeWorld: null,        // slug del mundo activo según server.properties
  bdsVersion: null,         // versión detectada del proceso BDS (banner)
  install: { installedAt: null, bdsVersion: null, panelVersion: null },
  lastHealth: null,         // {at, score, status}
  updateState: null,        // {phase, from, to, at, ok}
};

let cache = null;

function load() {
  if (cache) return cache;
  cache = { ...DEFAULT_STATE, ...fsx.readJson(DIRS.stateFile, {}) };
  return cache;
}

function save() {
  fsx.writeJsonAtomic(DIRS.stateFile, cache);
}

function patch(partial) {
  const s = load();
  Object.assign(s, partial);
  save();
  return s;
}

function get() {
  return load();
}

module.exports = { get, patch, save };
