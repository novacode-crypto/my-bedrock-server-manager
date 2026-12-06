/**
 * api.js — Cliente HTTP del panel con sesión, CSRF y manejo de errores.
 */

let csrfToken = null;

export function setCsrf(token) { csrfToken = token; }
export function getCsrf() { return csrfToken; }

export class ApiError extends Error {
  constructor(payload, status) {
    super(payload && payload.error ? payload.error.message : 'Error de red');
    this.status = status;
    this.code = payload && payload.error ? payload.error.code : null;
    this.why = payload && payload.error ? payload.error.why : null;
    this.fix = payload && payload.error ? payload.error.fix : null;
    this.details = payload && payload.error ? payload.error.details : null;
  }
}

async function request(method, path, body, opts = {}) {
  const headers = {};
  let payload;
  if (body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  } else if (body !== undefined) {
    payload = body;
    if (body instanceof Uint8Array) headers['Content-Type'] = opts.contentType || 'application/octet-stream';
  }
  if (csrfToken && method !== 'GET') headers['X-CSRF-Token'] = csrfToken;

  const res = await fetch(path, { method, headers, credentials: 'same-origin', body: payload });
  if (res.status === 401 && !opts.on401) {
    // Aviso sin importación circular: main.js escucha este evento
    window.dispatchEvent(new CustomEvent('mbs-session-expired'));
    throw new ApiError({ error: { message: 'Sesión expirada' } }, 401);
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const buf = await res.arrayBuffer();
    return { status: res.status, buf, headers: res.headers, __raw: true };
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json, res.status);
  return json;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, body) => request('POST', p, body),
  put: (p, body, opts) => request('PUT', p, body, opts),
  patch: (p, body) => request('PATCH', p, body),
  del: (p, body) => request('DELETE', p, body || {}),
  rawPut: (p, bytes, contentType) => request('PUT', p, bytes, { contentType }),
  rawPost: (p, bytes, contentType, filename, extraHeaders = {}) => {
    csrfToken = csrfToken || '';
    return fetch(p, {
      method: 'POST',
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'X-Filename': filename || 'upload.bin',
        'X-CSRF-Token': csrfToken,
        ...extraHeaders,
      },
      credentials: 'same-origin',
      body: bytes,
    }).then(async (res) => {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(json, res.status);
      return json;
    });
  },
};
