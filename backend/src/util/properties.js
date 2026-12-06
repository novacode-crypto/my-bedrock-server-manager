/**
 * properties.js — Lector/escritor de server.properties de Bedrock Dedicated Server.
 * Preserva el orden y los comentarios del archivo oficial que envía Mojang:
 * el instalador y el panel solo MODIFICAN valores concretos, nunca regeneran el archivo.
 */
'use strict';

const fs = require('fs');
const fsx = require('./fsx');

/**
 * Parsea el contenido a tokens: [{type:'pair', key, value, raw}, {type:'comment', raw}, {type:'blank'}]
 */
function parse(content) {
  const tokens = [];
  const lines = String(content).split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { tokens.push({ type: 'blank', raw: line }); continue; }
    if (trimmed.startsWith('#')) { tokens.push({ type: 'comment', raw: line }); continue; }
    const eq = line.indexOf('=');
    if (eq === -1) { tokens.push({ type: 'comment', raw: line }); continue; }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    tokens.push({ type: 'pair', key, value, raw: line });
  }
  return tokens;
}

function serialize(tokens) {
  return tokens.map((t) => {
    if (t.type === 'pair') return `${t.key}=${t.value}`;
    return t.raw;
  }).join('\n');
}

function load(file) {
  const content = fsx.fileExists(file) ? fs.readFileSync(file, 'utf8') : '';
  return parse(content);
}

function getMap(tokens) {
  const out = {};
  for (const t of tokens) {
    if (t.type === 'pair' && t.key) out[t.key] = t.value;
  }
  return out;
}

function get(tokens, key, def = undefined) {
  for (const t of tokens) {
    if (t.type === 'pair' && t.key === key) return t.value;
  }
  return def;
}

/**
 * Fija valores sobre los tokens existentes (solo claves conocidas por BDS).
 * - Si la clave ya existe: reemplaza su valor, conserva posición.
 * - Si no existe: se añade al final.
 * Devuelve los tokens modificados.
 */
function setMany(tokens, values) {
  const pending = { ...values };
  for (const t of tokens) {
    if (t.type === 'pair' && Object.prototype.hasOwnProperty.call(pending, t.key)) {
      t.value = String(pending[t.key]);
      t.raw = `${t.key}=${t.value}`;
      delete pending[t.key];
    }
  }
  for (const [key, value] of Object.entries(pending)) {
    tokens.push({ type: 'pair', key, value: String(value), raw: `${key}=${String(value)}` });
  }
  return tokens;
}

/** Serializa y escribe de forma atómica (CRLF en Windows como el archivo oficial). */
function save(file, tokens) {
  let content = serialize(tokens);
  if (!content.endsWith('\n')) content += '\n';
  if (process.platform === 'win32') content = content.replace(/\r?\n/g, '\r\n');
  fsx.writeFileAtomic(file, content);
}

const KNOWN_KEYS = [
  'server-name', 'gamemode', 'force-gamemode', 'difficulty', 'allow-cheats', 'max-players',
  'online-mode', 'allow-list', 'server-port', 'server-portv6', 'server-ip', 'server-udp-ports',
  'view-distance', 'ticks-per-second', 'level-name', 'level-seed', 'default-player-permission',
  'texturepack-required', 'content-log-file-enabled', 'content-log-console-output-enabled',
  'content-log-levels', 'content-log-stdout', 'player-data-dir', 'default-player-permission-level',
];

module.exports = { parse, serialize, load, get, getMap, setMany, save, KNOWN_KEYS };
