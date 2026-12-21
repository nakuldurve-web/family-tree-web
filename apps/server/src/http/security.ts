/**
 * Response hardening, CORS and CSRF.
 *
 * - Every response gets nosniff, a CSP that forbids framing (and, for API
 *   responses, everything else), X-Frame-Options, Referrer-Policy no-referrer
 *   (invite links carry codes), Cache-Control no-store unless the handler set a
 *   cache policy, and HSTS over https.
 * - CORS: only APP_ORIGIN, with credentials. Allowed request headers are
 *   Content-Type and Authorization; CLIENT_KIND_HEADER is deliberately not
 *   allowed, so no browser page can ask for a session token in a body.
 * - CSRF: a state-changing request (POST, PUT, PATCH, DELETE) without an
 *   Authorization header must not come from a foreign Origin, and when it
 *   carries the session cookie it must carry an Origin header naming APP_ORIGIN
 *   or the Worker's own origin. Requests with an Authorization header are
 *   exempt: browsers never attach one by themselves, a cross-origin page cannot
 *   send one without a preflight (which only APP_ORIGIN passes), and such a
 *   request is judged by that header alone, never by a cookie.
 * - Bodies whose declared length exceeds MAX_REQUEST_BODY_BYTES are refused
 *   before anything reads them (streamed bodies are capped while reading).
 *   A contract route with its own `maxBodyBytes` (importTree, up to
 *   MAX_IMPORT_BODY_BYTES) is held to that instead. Media uploads
 *   (PUT /media/upload/…) are exempt: their limit is the size their signed URL
 *   allows, enforced by the upload route.
 */
import type { MiddlewareHandler } from 'hono';
import { findRoute, MAX_REQUEST_BODY_BYTES, maxBodyBytesOf } from '@ft/api-contract';
import { appOrigin } from '../config';
import type { AppEnv } from '../env';
import { hasSessionCookie } from '../auth/sessions';
import { ApiError } from './errors';

export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
export const CORS_ALLOW_METHODS = 'GET, POST, PUT, DELETE';
export const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';
export const CORS_EXPOSE_HEADERS = 'Retry-After';
export const CORS_MAX_AGE_SECONDS = 600;
const HSTS = 'max-age=63072000; includeSubDomains';
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Adds the security (and, for an allowed origin, CORS) headers. Returns the
 * same response, or a copy when its headers are immutable (e.g. a fetched one).
 * WebSocket upgrades are returned untouched.
 */
export function withSecurityHeaders(res: Response, requestUrl: string, corsOrigin: string | null): Response {
  if (res.status === 101 || res.webSocket) return res;
  let out = res;
  try {
    out.headers.set('X-Content-Type-Options', 'nosniff');
  } catch {
    out = new Response(res.body, res);
    out.headers.set('X-Content-Type-Options', 'nosniff');
  }
  const h = out.headers;
  if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', API_CSP);
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'no-referrer');
  if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
  if (requestUrl.startsWith('https:')) h.set('Strict-Transport-Security', HSTS);
  h.append('Vary', 'Origin');
  if (corsOrigin !== null) {
    h.set('Access-Control-Allow-Origin', corsOrigin);
    h.set('Access-Control-Allow-Credentials', 'true');
    h.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
  }
  return out;
}

function corsOriginOf(origin: string | undefined, env: AppEnv['Bindings']): string | null {
  return origin !== undefined && origin === appOrigin(env) ? origin : null;
}

/** Outermost middleware: decorates every response, errors included. */
export const responseHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const out = withSecurityHeaders(c.res, c.req.url, corsOriginOf(c.req.header('Origin'), c.env));
  if (out !== c.res) c.res = out;
};

/** CORS preflights: answered for APP_ORIGIN, refused for everyone else. */
export const preflight: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== 'OPTIONS') return next();
  if (corsOriginOf(c.req.header('Origin'), c.env) === null) throw new ApiError('forbidden', 'cross-origin requests from this origin are not allowed');
  return c.body(null, 204, {
    'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Max-Age': String(CORS_MAX_AGE_SECONDS),
  });
};

/** Path prefix of media uploads, which carry files larger than JSON bodies. */
export const MEDIA_UPLOAD_PREFIX = '/media/upload/';

/** The body cap of a request: its contract route's (importTree has a larger one), else MAX_REQUEST_BODY_BYTES. */
export function bodyCapOf(method: string, pathname: string): number {
  const match = findRoute(method, pathname);
  return match ? maxBodyBytesOf(match.route) : MAX_REQUEST_BODY_BYTES;
}

/** Refuses a declared body size over the limit before anything reads the body (media uploads excepted). */
export const bodyLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const pathname = new URL(c.req.url).pathname;
  if (c.req.method === 'PUT' && pathname.startsWith(MEDIA_UPLOAD_PREFIX)) return next();
  const declared = c.req.header('Content-Length');
  if (declared !== undefined) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) throw new ApiError('bad-request', 'invalid Content-Length');
    const cap = n > MAX_REQUEST_BODY_BYTES ? bodyCapOf(c.req.method, pathname) : MAX_REQUEST_BODY_BYTES;
    if (n > cap) throw new ApiError('payload-too-large', `request bodies are limited to ${cap} bytes`);
  }
  await next();
};

/** True when `origin` may make credentialed state-changing requests. */
export function isTrustedOrigin(origin: string, requestUrl: string, env: AppEnv['Bindings']): boolean {
  return origin === appOrigin(env) || origin === new URL(requestUrl).origin;
}

/** CSRF protection (see the module comment). */
export const csrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (STATE_CHANGING.has(c.req.method) && c.req.header('Authorization') === undefined) {
    const origin = c.req.header('Origin');
    if (origin !== undefined) {
      if (!isTrustedOrigin(origin, c.req.url, c.env)) throw new ApiError('forbidden', 'cross-origin request refused');
    } else if (hasSessionCookie(c.req.raw)) {
      throw new ApiError('forbidden', 'requests with the session cookie must send an Origin header');
    }
  }
  await next();
};
