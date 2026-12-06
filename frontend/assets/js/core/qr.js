/**
 * qr.js — Generador de códigos QR nativo (byte-mode, ECC nivel M, versiones 1-16).
 * SIN CDN ni servicios externos. Las tablas (bloques Reed-Solomon, alineación y
 * polinomios generadores) se extraen de la librería de referencia `qrcode` de
 * Python durante el desarrollo y la matriz final se verifica contra ella en las
 * pruebas del proyecto, de modo que el resultado es idéntico al estándar ISO/IEC 18004.
 */
'use strict';

const ECC_M = 0;            // indicador de nivel M en los bits de formato
const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

/* Aritmética GF(256) */
const EXP = new Uint8Array(256);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
})();
const gexp = (n) => EXP[((n % 255) + 255) % 255];
const glog = (n) => { if (n === 0) throw new Error('glog(0)'); return LOG[n]; };

/* Polinomios (port exacto de qrcode.base.Polynomial) */
function polyNew(num, shift) {
  let offset = 0;
  while (offset < num.length && num[offset] === 0) offset++;
  return num.slice(offset).concat(new Array(shift).fill(0));
}
function polyMod(a, b) {
  let p = a;
  for (;;) {
    const diff = p.length - b.length;
    if (diff < 0) return p;
    const ratio = glog(p[0]) - glog(b[0]);
    const num = [];
    for (let i = 0; i < b.length; i++) num.push(p[i] ^ gexp(glog(b[i]) + ratio));
    if (diff) for (const t of p.slice(b.length)) num.push(t);
    p = polyNew(num, 0);
    if (p.every((x) => x === 0)) return p; // resto cero
  }
}

/* TABLAS VERIFICADAS: extraídas de la librería `qrcode` (Python) por el proceso de build. */
const BLOCKS = {"1": [[26, 16]], "2": [[44, 28]], "3": [[70, 44]], "4": [[50, 32], [50, 32]], "5": [[67, 43], [67, 43]], "6": [[43, 27], [43, 27], [43, 27], [43, 27]], "7": [[49, 31], [49, 31], [49, 31], [49, 31]], "8": [[60, 38], [60, 38], [61, 39], [61, 39]], "9": [[58, 36], [58, 36], [58, 36], [59, 37], [59, 37]], "10": [[69, 43], [69, 43], [69, 43], [69, 43], [70, 44]], "11": [[80, 50], [81, 51], [81, 51], [81, 51], [81, 51]], "12": [[58, 36], [58, 36], [58, 36], [58, 36], [58, 36], [58, 36], [59, 37], [59, 37]], "13": [[59, 37], [59, 37], [59, 37], [59, 37], [59, 37], [59, 37], [59, 37], [59, 37], [60, 38]], "14": [[64, 40], [64, 40], [64, 40], [64, 40], [65, 41], [65, 41], [65, 41], [65, 41], [65, 41]], "15": [[65, 41], [65, 41], [65, 41], [65, 41], [65, 41], [66, 42], [66, 42], [66, 42], [66, 42], [66, 42]], "16": [[73, 45], [73, 45], [73, 45], [73, 45], [73, 45], [73, 45], [73, 45], [74, 46], [74, 46], [74, 46]]};
const ALIGN = {"1": [], "2": [6, 18], "3": [6, 22], "4": [6, 26], "5": [6, 30], "6": [6, 34], "7": [6, 22, 38], "8": [6, 24, 42], "9": [6, 26, 46], "10": [6, 28, 50], "11": [6, 30, 54], "12": [6, 32, 58], "13": [6, 34, 62], "14": [6, 26, 46, 66], "15": [6, 26, 48, 70], "16": [6, 26, 50, 74]};
const RS_POLY = {"7": [1, 127, 122, 154, 164, 11, 68, 117], "10": [1, 216, 194, 159, 111, 199, 94, 95, 113, 157, 193], "13": [1, 137, 73, 227, 17, 177, 17, 52, 13, 46, 43, 83, 132, 120], "15": [1, 29, 196, 111, 163, 112, 74, 10, 105, 105, 139, 132, 151, 32, 134, 26], "16": [1, 59, 13, 104, 189, 68, 209, 30, 8, 163, 65, 41, 229, 98, 50, 36, 59], "17": [1, 119, 66, 83, 120, 119, 22, 197, 83, 249, 41, 143, 134, 85, 53, 125, 99, 79], "18": [1, 239, 251, 183, 113, 149, 175, 199, 215, 240, 220, 73, 82, 173, 75, 32, 67, 217, 146], "20": [1, 152, 185, 240, 5, 111, 99, 6, 220, 112, 150, 69, 36, 187, 22, 228, 198, 121, 121, 165, 174], "22": [1, 89, 179, 131, 176, 182, 244, 19, 189, 69, 40, 28, 137, 29, 123, 67, 253, 86, 218, 230, 26, 145, 245], "24": [1, 122, 118, 169, 70, 178, 237, 216, 102, 115, 150, 229, 73, 130, 72, 61, 43, 206, 1, 237, 247, 127, 217, 144, 117], "26": [1, 246, 51, 183, 4, 136, 98, 199, 152, 77, 56, 206, 24, 145, 40, 209, 117, 233, 42, 135, 68, 70, 144, 146, 77, 43, 94], "28": [1, 252, 9, 28, 13, 18, 251, 208, 150, 103, 174, 100, 41, 167, 12, 247, 56, 117, 119, 233, 127, 181, 100, 121, 147, 176, 74, 58, 197], "30": [1, 212, 246, 77, 73, 195, 192, 75, 98, 5, 70, 103, 177, 22, 217, 138, 51, 181, 246, 72, 25, 18, 46, 228, 74, 216, 195, 11, 106, 130, 150]};

/* Codewords de datos + Reed-Solomon (port de create_data/create_bytes) */
function makeBuffer(bytes, version, totalDataBits) {
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  for (let i = 0; i < Math.min(totalDataBits - bits.length, 4); i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const pads = [0xEC, 0x11];
  let i = 0;
  while (bits.length < totalDataBits) push(pads[i++ % 2], 8);
  const out = [];
  for (let k = 0; k < bits.length; k += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[k + j];
    out.push(b);
  }
  return out;
}

function createBytes(buffer, blocks) {
  const dcdata = [];
  const ecdata = [];
  let offset = 0;
  let maxDc = 0;
  let maxEc = 0;
  for (const [total, data] of blocks) {
    const dcCount = data;
    const ecCount = total - data;
    maxDc = Math.max(maxDc, dcCount);
    maxEc = Math.max(maxEc, ecCount);
    const dc = [];
    for (let i = 0; i < dcCount; i++) dc.push(buffer[offset + i] & 0xFF);
    offset += dcCount;
    const rawPoly = polyNew(dc.slice(), ecCount);
    const modPoly = polyMod(rawPoly, RS_POLY[ecCount].slice());
    const modOffset = modPoly.length - ecCount;
    const ec = [];
    for (let i = 0; i < ecCount; i++) {
      const idx = i + modOffset;
      ec.push(idx >= 0 ? modPoly[idx] : 0);
    }
    dcdata.push(dc);
    ecdata.push(ec);
  }
  const data = [];
  for (let i = 0; i < maxDc; i++) for (const dc of dcdata) if (i < dc.length) data.push(dc[i]);
  for (let i = 0; i < maxEc; i++) for (const ec of ecdata) if (i < ec.length) data.push(ec[i]);
  return data;
}

function bchDigit(d) { let digit = 0; while (d) { digit++; d >>>= 1; } return digit; }
function bchTypeInfo(data) {
  let d = data << 10;
  while (bchDigit(d) - bchDigit(G15) >= 0) d ^= G15 << (bchDigit(d) - bchDigit(G15));
  return ((data << 10) | d) ^ G15_MASK;
}
function bchTypeNumber(data) {
  let d = data << 12;
  while (bchDigit(d) - bchDigit(G18) >= 0) d ^= G18 << (bchDigit(d) - bchDigit(G18));
  return (data << 12) | d;
}

/* Construcción de la matriz */
export function encode(text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  let version = 0;
  for (let v = 1; v <= 16; v++) {
    const cap = BLOCKS[String(v)].reduce((a, b) => a + b[1], 0);
    const header = version < 10 ? 12 : 20; // bits de modo+contador (aprox con margen)
    if (4 + (version < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) { version = v; break; }
    void header;
  }
  if (!version) throw new Error('Cadena demasiado larga para el QR');
  const blocks = BLOCKS[String(version)];
  const totalDataBits = blocks.reduce((a, b) => a + b[1], 0) * 8;
  const buffer = makeBuffer(bytes, version, totalDataBits);
  const codewords = createBytes(buffer, blocks);

  const size = 17 + version * 4;
  const m = Array.from({ length: size }, () => new Array(size).fill(null));

  const setFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = r0 + r; const cc = c0 + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const dark = (r >= 0 && r <= 6 && c >= 0 && c <= 6) &&
        (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      m[rr][cc] = dark;
    }
  };
  setFinder(0, 0);
  setFinder(0, size - 7);
  setFinder(size - 7, 0);

  // IMPORTANTE (orden de makeImpl): finders → ALINEACIÓN → TIMING.
  // La alineación va antes del timing y sobrescribe sin condición,
  // como hace la implementación de referencia.
  const centers = ALIGN[String(version)];
  for (const rowC of centers) {
    for (const colC of centers) {
      if (m[rowC][colC] !== null) continue; // centro ocupado (finder): patrón omitido
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        m[rowC + dr][colC + dc] = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0));
      }
    }
  }
  for (let i = 8; i < size - 8; i++) {
    if (m[i][6] === null) m[i][6] = i % 2 === 0;
    if (m[6][i] === null) m[6][i] = i % 2 === 0;
  }

  // Bits de formato ANTES de los datos (orden exacto de makeImpl: los datos
  // solo se colocan en celdas aún libres)
  const fmtBits = bchTypeInfo((ECC_M << 3) | 6);
  for (let i = 0; i < 15; i++) {
    const mod = ((fmtBits >> i) & 1) === 1;
    if (i < 6) m[i][8] = mod;
    else if (i < 8) m[i + 1][8] = mod;
    else m[size - 15 + i][8] = mod;
    if (i < 8) m[8][size - i - 1] = mod;
    else if (i === 8) m[8][7] = mod;
    else m[8][14 - i] = mod;
  }
  m[size - 8][8] = true; // módulo oscuro fijo

  // Bits de versión (v7+), también antes de los datos
  if (version >= 7) {
    const bits = bchTypeNumber(version);
    for (let i = 0; i < 18; i++) {
      const mod = ((bits >> i) & 1) === 1;
      m[Math.floor(i / 3)][i % 3 + size - 8 - 3] = mod;
      m[i % 3 + size - 8 - 3][Math.floor(i / 3)] = mod;
    }
  }

  // Datos en zigzag con máscara 6 aplicada en línea (port de map_data).
  // Nota: python itera una lista pregenerada; aquí el par de columnas se calcula
  // ANTES de usarlo para no alterar el paso del bucle.
  const mask = (r, c) => (((r * c) % 2 + (r * c) % 3) % 2) === 0;
  let bitIndex = 7;
  let byteIndex = 0;
  const dataLen = codewords.length;
  let inc = -1;
  let row = size - 1;
  for (let col0 = size - 1; col0 > 0; col0 -= 2) {
    const col = col0 <= 6 ? col0 - 1 : col0;
    for (;;) {
      for (const c of [col, col - 1]) {
        if (m[row][c] === null) {
          let dark = false;
          if (byteIndex < dataLen) dark = ((codewords[byteIndex] >>> bitIndex) & 1) === 1;
          if (mask(row, c)) dark = !dark;
          m[row][c] = dark;
          bitIndex -= 1;
          if (bitIndex === -1) { byteIndex += 1; bitIndex = 7; }
        }
      }
      row += inc;
      if (row < 0 || row >= size) { row -= inc; inc = -inc; break; }
    }
  }

  return m;
}

/** Devuelve el SVG del código QR (sin dependencias externas). */
export function toSvg(text, modulePx = 6, dark = '#101820', light = '#ffffff') {
  const m = encode(text);
  const n = m.length;
  const pad = 4;
  const w = (n + pad * 2) * modulePx;
  const rects = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (m[r][c] === true) rects.push(`<rect x="${(c + pad) * modulePx}" y="${(r + pad) * modulePx}" width="${modulePx}" height="${modulePx}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}" viewBox="0 0 ${w} ${w}" shape-rendering="crispEdges"><rect width="${w}" height="${w}" fill="${light}"/><g fill="${dark}">${rects.join('')}</g></svg>`;
}
