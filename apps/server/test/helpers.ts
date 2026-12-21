/**
 * Test helpers shared by every server test file (and later stages):
 * - `call(name, opts)`: a typed request to a contract route (method, path and
 *   body from ROUTES), returning a result whose `ok()` validates the body against
 *   the route's response schema and whose `error(code)` checks the error body;
 * - `raw(path, init)`: an untyped request for unknown routes, preflights …;
 * - `signIn(email)`: the real email-code flow, giving a web session (cookie) and
 *   a native session (bearer token) of the same user;
 * - `latestCode(email)`: the last code the 'test' email sender recorded;
 * - a frozen clock (`freezeTime`, `advanceTime`, `restoreTime`) — the Worker
 *   runs in the test isolate, so mocking Date moves its clock too.
 *
 * Storage is shared by the tests of one file, so every test should use fresh
 * emails (`uniqueEmail`) and client IPs (`randomIp`) to stay independent.
 */
import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test';
import { expect, vi } from 'vitest';
import {
  API_ERROR_STATUS,
  ApiErrorBodySchema,
  buildPath,
  CLIENT_KIND_HEADER,
  NATIVE_CLIENT_KIND,
  ROUTES,
  SESSION_COOKIE_NAME,
  type ApiErrorBody,
  type ApiErrorCode,
  type MeUser,
  type PathParams,
  type RouteDef,
  type RouteName,
  type RouteRequest,
  type RouteResponse,
  type Routes,
} from '@ft/api-contract';
import type { Env } from '../src/env';
import worker from '../src/index';

/** The Worker's own origin in tests (a loopback host, as the dev-only email modes require). */
export const BASE = 'http://localhost:8787';
export const SELF_ORIGIN = new URL(BASE).origin;
/** The web app's origin (wrangler.jsonc `vars.APP_ORIGIN`). */
export const APP_ORIGIN: string = new URL(env.APP_ORIGIN).origin;
export const EVIL_ORIGIN = 'https://evil.example';

/** How a request authenticates. */
export type Auth = { cookie: string } | { bearer: string };

export interface CallOptions<N extends RouteName> {
  params?: PathParams<Routes[N]['path']>;
  query?: Record<string, string>;
  /** JSON body (typed); use `rawBody` for malformed or ill-typed bodies. */
  body?: RouteRequest<N>;
  /** Sent as is instead of `body`; any value but a BodyInit is JSON-encoded. */
  rawBody?: unknown;
  auth?: Auth | null;
  /**
   * Origin header. Default: none for bearer requests (native apps), the app's
   * origin otherwise (a browser on the web app). `null` sends none.
   */
  origin?: string | null;
  /** Content-Type for a body (default application/json); `null` sends none. */
  contentType?: string | null;
  headers?: Record<string, string>;
  /** CF-Connecting-IP (default: a random address, so per-IP limits do not leak between tests). */
  ip?: string;
  base?: string;
  /** request.cf (e.g. `{ country: 'IN' }`). */
  cf?: Record<string, unknown>;
}

export interface CallResult<N extends RouteName> {
  status: number;
  headers: Headers;
  /** Parsed JSON body (undefined when there was none or it was not JSON). */
  json: unknown;
  text: string;
  /** Asserts a 2xx JSON response and returns its body, validated against the route's response schema. */
  ok(): RouteResponse<N>;
  /** Asserts an error response with this code (status from API_ERROR_STATUS) and returns its body. */
  error(code: ApiErrorCode): ApiErrorBody;
}

let counter = 0;
/** A fresh, fictional email address. */
export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}.${counter}.${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** A random private IPv4 address. */
export function randomIp(): string {
  const b = () => Math.floor(Math.random() * 256);
  return `10.${b()}.${b()}.${b()}`;
}

function isBodyInit(v: unknown): v is BodyInit {
  return typeof v === 'string' || v instanceof ArrayBuffer || ArrayBuffer.isView(v) || v instanceof ReadableStream || v instanceof Blob || v instanceof FormData || v instanceof URLSearchParams;
}

function authHeaders(auth: Auth | null | undefined): Record<string, string> {
  if (!auth) return {};
  return 'cookie' in auth ? { Cookie: auth.cookie } : { Authorization: `Bearer ${auth.bearer}` };
}

async function wrap<N extends RouteName>(name: N | null, res: Response): Promise<CallResult<N>> {
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return {
    status: res.status,
    headers: res.headers,
    json,
    text,
    ok() {
      expect(res.status, `${name ?? 'request'} failed: ${text.slice(0, 500)}`).toBeGreaterThanOrEqual(200);
      expect(res.status, `${name ?? 'request'} failed: ${text.slice(0, 500)}`).toBeLessThan(300);
      if (name === null) return json as RouteResponse<N>;
      const route: RouteDef = ROUTES[name];
      if (!route.response) throw new Error(`${name} has no JSON response`);
      const parsed = route.response.safeParse(json);
      expect(parsed.success, `${name} response does not match the contract: ${text.slice(0, 500)}`).toBe(true);
      return (parsed.success ? parsed.data : json) as RouteResponse<N>;
    },
    error(code) {
      expect({ status: res.status, body: json }).toMatchObject({ status: API_ERROR_STATUS[code], body: { error: { code } } });
      const parsed = ApiErrorBodySchema.safeParse(json);
      expect(parsed.success, `not a contract error body: ${text.slice(0, 500)}`).toBe(true);
      expect(res.headers.get('Content-Type') ?? '').toMatch(/^application\/json/);
      return json as ApiErrorBody;
    },
  };
}

/** A typed request to a contract route. */
export async function call<N extends RouteName>(name: N, opts: CallOptions<N> = {}): Promise<CallResult<N>> {
  const route: RouteDef = ROUTES[name];
  let path = buildPath(route.path, (opts.params ?? {}) as never);
  if (opts.query) path += `?${new URLSearchParams(opts.query).toString()}`;
  const headers: Record<string, string> = { 'CF-Connecting-IP': opts.ip ?? randomIp(), ...authHeaders(opts.auth) };
  const isBearer = !!opts.auth && 'bearer' in opts.auth;
  const origin = opts.origin === undefined ? (isBearer ? null : APP_ORIGIN) : opts.origin;
  if (origin !== null) headers.Origin = origin;
  let body: BodyInit | undefined;
  const payload = opts.rawBody !== undefined ? opts.rawBody : opts.body;
  if (payload !== undefined) {
    body = isBodyInit(payload) ? payload : JSON.stringify(payload);
    const ct = opts.contentType === undefined ? 'application/json' : opts.contentType;
    if (ct !== null) headers['Content-Type'] = ct;
  }
  Object.assign(headers, opts.headers);
  const init: RequestInit & { cf?: Record<string, unknown> } = { method: route.method, headers, body };
  if (opts.cf) init.cf = opts.cf;
  const res = await SELF.fetch(`${opts.base ?? BASE}${path}`, init as RequestInit);
  return wrap(name, res);
}

/** An untyped request (unknown routes, preflights, odd methods). */
export async function raw(path: string, init: RequestInit & { ip?: string; base?: string } = {}): Promise<CallResult<never>> {
  const headers = new Headers(init.headers);
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', init.ip ?? randomIp());
  const res = await SELF.fetch(`${init.base ?? BASE}${path}`, { ...init, headers });
  return wrap<never>(null, res);
}

// ───────────── email codes ─────────────

/** Rows the 'test' email sender recorded for an address, oldest first. */
export async function sentEmails(email: string): Promise<{ to_email: string; subject: string; text: string; sent_at: number }[]> {
  try {
    const r = await env.DB.prepare('SELECT to_email, subject, text, sent_at FROM test_email_outbox WHERE to_email = ? ORDER BY id').bind(email).all<{ to_email: string; subject: string; text: string; sent_at: number }>();
    return r.results;
  } catch (e) {
    if (String(e).includes('no such table')) return [];
    throw e;
  }
}

/** The code in the last sign-in email sent to `email`, or null. */
export async function latestCode(email: string): Promise<string | null> {
  const mails = await sentEmails(email);
  const last = mails[mails.length - 1];
  if (!last) return null;
  const m = /\b(\d{6})\b/.exec(last.text);
  return m ? (m[1] as string) : null;
}

/** Requests a code and returns it. */
export async function requestCode(email: string, opts: { ip?: string } = {}): Promise<string> {
  (await call('authEmailStart', { body: { email }, ip: opts.ip })).ok();
  const code = await latestCode(email);
  if (!code) throw new Error(`no code was sent to ${email}`);
  return code;
}

// ───────────── cookies ─────────────

export interface SetCookie {
  name: string;
  value: string;
  /** Attribute names lower-cased; flags map to true. */
  attributes: Record<string, string | true>;
}

export function parseSetCookie(header: string): SetCookie {
  const [pair, ...attrs] = header.split(';').map((s) => s.trim());
  const eq = (pair ?? '').indexOf('=');
  const attributes: Record<string, string | true> = {};
  for (const a of attrs) {
    if (!a) continue;
    const i = a.indexOf('=');
    if (i < 0) attributes[a.toLowerCase()] = true;
    else attributes[a.slice(0, i).trim().toLowerCase()] = a.slice(i + 1).trim();
  }
  return { name: (pair ?? '').slice(0, eq), value: (pair ?? '').slice(eq + 1), attributes };
}

/** The session cookie a response sets, or null. */
export function sessionCookieOf(headers: Headers): SetCookie | null {
  for (const h of headers.getSetCookie()) {
    const c = parseSetCookie(h);
    if (c.name === SESSION_COOKIE_NAME) return c;
  }
  return null;
}

/** A Cookie request header carrying a session token. */
export function cookieHeader(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}`;
}

// ───────────── sign-in ─────────────

export interface SignedIn {
  email: string;
  user: MeUser;
  /** Web session: the Cookie header value ("__Host-ft_session=<token>"). */
  cookie: string;
  /** The web session's token (what the cookie carries). */
  cookieToken: string;
  /** Native session of the same user: a bearer token. */
  token: string;
  /** Request auth for the web session (send with an Origin, as `call` does by default). */
  web: Auth;
  /** Request auth for the native session. */
  native: Auth;
}

/** Signs in through the real flow: one web sign-in (cookie) and one native sign-in (bearer token). */
export async function signIn(email: string = uniqueEmail(), opts: { headers?: Record<string, string>; cf?: Record<string, unknown> } = {}): Promise<SignedIn> {
  const webCode = await requestCode(email);
  const web = await call('authEmailVerify', { body: { email, code: webCode }, headers: opts.headers, cf: opts.cf });
  const user = web.ok().user;
  const cookie = sessionCookieOf(web.headers);
  if (!cookie?.value) throw new Error('sign-in set no session cookie');
  const nativeCode = await requestCode(email);
  const native = await call('authEmailVerify', {
    body: { email, code: nativeCode },
    origin: null,
    headers: { ...opts.headers, [CLIENT_KIND_HEADER]: NATIVE_CLIENT_KIND },
    cf: opts.cf,
  });
  const body = native.ok();
  if (!body.session) throw new Error('native sign-in returned no session token');
  expect(body.user.id).toBe(user.id);
  return {
    email,
    user,
    cookie: cookieHeader(cookie.value),
    cookieToken: cookie.value,
    token: body.session.token,
    web: { cookie: cookieHeader(cookie.value) },
    native: { bearer: body.session.token },
  };
}

// ───────────── clock ─────────────

/** Freezes Date (for the tests and the Worker alike) at `at`. Call restoreTime() afterwards. */
export function freezeTime(at: number | Date = Date.now()): number {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  return Date.now();
}

/** Moves the frozen clock forward. */
export function advanceTime(ms: number): number {
  vi.setSystemTime(Date.now() + ms);
  return Date.now();
}

export function restoreTime(): void {
  vi.useRealTimers();
}

// ───────────── storage ─────────────

/** SHA-256 of a string as lower-case hex (how session ids are derived from tokens). */
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ───────────── other configurations ─────────────

/**
 * A request to the Worker running with some variables or secrets overridden
 * (e.g. EMAIL_MODE, GOOGLE_CLIENT_ID): calls its fetch handler directly with
 * the test bindings plus `overrides`. Storage (D1, R2, Durable Objects) is the
 * same as SELF's. The response is returned as is (redirects are not followed).
 */
export async function fetchWithEnv(
  overrides: Partial<Record<keyof Env, string>>,
  pathOrUrl: string,
  init: RequestInit & { ip?: string; base?: string; cf?: Record<string, unknown> } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', init.ip ?? randomIp());
  const url = /^https?:/.test(pathOrUrl) ? pathOrUrl : `${init.base ?? BASE}${pathOrUrl}`;
  const req = new Request(url, { ...init, headers, ...(init.cf ? { cf: init.cf } : {}) } as RequestInit);
  const ctx = createExecutionContext();
  const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, { ...env, ...overrides } as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
