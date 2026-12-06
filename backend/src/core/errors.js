/**
 * errors.js — Errores de API uniformes con explicación para el usuario.
 * Cada error expone qué ocurrió, por qué puede ocurrir y cómo solucionarlo (sección 29 del producto).
 */
'use strict';

class ApiError extends Error {
  constructor(message, { status = 400, code = 'bad_request', why = null, fix = null, details = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.why = why;
    this.fix = fix;
    this.details = details;
  }
  toJSON() {
    return { error: { message: this.message, code: this.code, why: this.why, fix: this.fix, details: this.details } };
  }
}

const badRequest = (m, o = {}) => new ApiError(m, { status: 400, code: 'bad_request', ...o });
const unauthorized = (m = 'Sesión no válida o expirada', o = {}) => new ApiError(m, { status: 401, code: 'unauthorized', fix: 'Vuelve a iniciar sesión en el panel.', ...o });
const forbidden = (m = 'No tienes permiso para esta acción', o = {}) => new ApiError(m, { status: 403, code: 'forbidden', ...o });
const notFound = (m = 'Recurso no encontrado', o = {}) => new ApiError(m, { status: 404, code: 'not_found', ...o });
const conflict = (m, o = {}) => new ApiError(m, { status: 409, code: 'conflict', ...o });
const tooMany = (m = 'Demasiadas solicitudes', o = {}) => new ApiError(m, { status: 429, code: 'rate_limited', fix: 'Espera unos segundos e inténtalo de nuevo.', ...o });
const internal = (m = 'Error interno del panel', o = {}) => new ApiError(m, { status: 500, code: 'internal', ...o });

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict, tooMany, internal };
