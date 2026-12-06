#!/usr/bin/env node
/**
 * emulator-bds.js — Emulador de consola de Bedrock Dedicated Server SOLO para
 * pruebas automatizadas del panel (unit tests y E2E). NO es parte del producto:
 * replica el formato real de salida de BDS para verificar el gestor de procesos,
 * el parser de consola y el ciclo de vida sin necesidad del binario oficial.
 *
 * Protocolo de prueba (comandos por stdin que empiezan con "#test:"):
 *   #test:join <Nombre> <xuid>   → simula conexión de jugador
 *   #test:leave <Nombre> <xuid>  → simula desconexión
 *   #test:crash                  → termina con código 1 (crash)
 * Comandos reales emulados: stop, list, say <msg>, kick <nombre>, difficulty, gamerule...
 */
'use strict';

process.stdout.setEncoding('utf8');
const startedAt = Date.now();

function line(text) { process.stdout.write(`[2026-12-02 10:00:00:000 INFO] ${text}\n`); }

function banner() {
  process.stdout.write('NO LOG FILE! - setting up server logging...\n');
  line('Starting Server');
  line('Version 1.26.66.1');
  line('Session ID abc123');
  line('Level Name: ' + (process.env.MBS_EMU_LEVEL || 'mundo-pruebas'));
  line('Game mode: 0 Survival');
  line('Difficulty: 2 Normal');
  line('IPv4 supported, port: 19132: Used 19132');
  setTimeout(() => {
    line('Server started.');
    // Simulación determinista de conexiones de jugadores (solo pruebas)
    setTimeout(() => {
      players.set('Steve', '12345678901234567');
      line('Player connected: Steve, xuid: 12345678901234567');
    }, 1200);
    setTimeout(() => {
      players.set('Alex', '22345678901234568');
      line('Player connected: Alex, xuid: 22345678901234568');
    }, 1600);
  }, 300);
}

const players = new Map();

function handle(raw) {
  const cmd = raw.replace(/\s+$/, '');
  if (!cmd) return;
  if (cmd.startsWith('#test:')) {
    const [t, a, b] = cmd.slice(6).split(' ');
    if (t === 'join') {
      players.set(a, b);
      line(`Player connected: ${a}, xuid: ${b}`);
    } else if (t === 'leave') {
      players.delete(a);
      line(`Player disconnected: ${a}, xuid: ${b}`);
    } else if (t === 'chat') {
      // Formato real de BDS: el chat del jugador se repite en la consola.
      // Se toma TODO lo que sigue al nombre para soportar mensajes con espacios.
      const rest = cmd.slice(6).split(' ').slice(1);
      const name = rest[0] || '';
      const msg = rest.slice(1).join(' ');
      line(`${name}: ${msg}`);
    } else if (t === 'crash') {
      line('FATAL] simulated crash');
      process.exit(1);
    }
    return;
  }
  const name = cmd.split(' ')[0].toLowerCase();
  if (name === 'stop') {
    line('Stopping server...');
    line('Server stopped.');
    setTimeout(() => process.exit(0), 150);
  } else if (name === 'list') {
    const names = [...players.keys()];
    line(`There are ${names.length}/10 players online${names.length ? ': ' + names.join(', ') : ''}`);
  } else if (name === 'say') {
    line(`[Server] ${cmd.slice(4)}`);
  } else if (name === 'kick') {
    const target = cmd.slice(5).replace(/"/g, '').split(' ')[0];
    line(`Kicked ${target} from the game`);
    const xuid = players.get(target);
    if (xuid) {
      players.delete(target);
      line(`Player disconnected: ${target}, xuid: ${xuid}`);
    }
  } else if (name === 'chat') {
    // SOLO pruebas automatizadas: repite el argumento tal cual, para simular
    // la línea de chat real que BDS imprime en consola ("Steve: hola a todos").
    line(cmd.slice(5).trim());
  } else if (name === 'difficulty' || name === 'gamerule' || name === 'time' || name === 'weather') {
    line(`Command executed: ${cmd}`);
  } else {
    line(`Unknown command: ${cmd}. Type "help" for a list of commands.`);
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let idx;
  while ((idx = buf.indexOf('\n')) !== -1) {
    const l = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    handle(l);
  }
});

banner();
setInterval(() => {
  line(`Telemetry: uptime=${Math.floor((Date.now() - startedAt) / 1000)}s players=${players.size}`);
}, 15000).unref();
