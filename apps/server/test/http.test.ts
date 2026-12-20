/**
 * HTTP foundation: routing from the contract table, validation, error bodies,
 * body limits, security headers, CORS and CSRF.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ApiErrorBodySchema, MAX_REQUEST_BODY_BYTES, ROUTES, type RouteDef, type RouteName } from '@ft/api-contract';
import { createApp } from '../src/app';
import { ApiRouter } from '../src/http/router';
import { ApiError } from '../src/http/errors';
import { buildApiRouter } from '../src/routes';
import { signDownloadToken } from '../src/media';
import { APP_ORIGIN, BASE, call, EVIL_ORIGIN, randomIp, raw, SELF_ORIGIN, signIn, uniqueEmail } from './helpers';

function expectSecurityHeaders(h: Headers, opts: { json?: boolean } = {}) {
  expect(h.get('X-Content-Type-Options')).toBe('nosniff');
  expect(h.get('Content-Security-Policy') ?? '').toContain("frame-ancestors 'none'");
  expect(h.get('X-Frame-Options')).toBe('DENY');
  expect(h.get('Referrer-Policy')).toBe('no-referrer');
  if (opts.json !== false) expect(h.get('Cache-Control')).toBe('no-store');
}

/** An app with the production middleware and a custom set of handlers. */
function testApp(register: (api: ApiRouter) => void) {
  const api = new ApiRouter();
  register(api);
  return createApp(api);
}
const fetchApp = (app: ReturnType<typeof createApp>, path: string, init: RequestInit = {}) =>
  app.request(`${BASE}${path}`, { ...init, headers: { 'CF-Connecting-IP': '10.9.9.9', ...(init.headers as Record<string, string>) } }, env);

describe('routing', () => {
  it('answers unknown routes with the contract not-found body', async () => {
    for (const [method, path] of [
      ['GET', '/nope'],
      ['GET', '/'],
      ['PUT', '/me'],
      ['PATCH', '/trees'],
      ['GET', '/auth/email/start'],
      ['POST', '/me/extra'],
    ] as const) {
      const r = await raw(path, { method, headers: { Origin: APP_ORIGIN } });
      r.error('not-found');
      expectSecurityHeaders(r.headers);
    }
  });

  it('answers contract routes that have no handler yet with not-found', async () => {
    const s = await signIn();
    const r = await call('getTree', { params: { id: 'tree-1' }, auth: s.web });
    r.error('not-found');
  });

  it('ignores a trailing slash, as the contract matcher does', async () => {
    const s = await signIn();
    const r = await raw('/me/', { headers: { Cookie: s.cookie, Origin: APP_ORIGIN } });
    expect(r.status).toBe(200);
  });

  it('keeps the health check', async () => {
    const r = await raw('/health');
    expect(r.json).toEqual({ ok: true });
    expectSecurityHeaders(r.headers);
  });

  it('checks authentication before validating the body', async () => {
    let ran = false;
    const app = testApp((api) => {
      api.on('createTree', () => {
        ran = true;
        return { treeId: 't1' };
      });
    });
    const post = (headers: Record<string, string>) =>
      fetchApp(app, '/trees', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, ...headers }, body: JSON.stringify({ nope: true }) });
    const anonymous = await post({});
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ error: { code: 'unauthorized' } });
    const s = await signIn();
    const invalid = await post({ Cookie: s.cookie });
    expect(invalid.status).toBe(422);
    expect(ran).toBe(false);
  });
});

describe('request validation', () => {
  it('refuses bodies that do not match the schema with field issues', async () => {
    const r = await call('authEmailStart', { rawBody: { email: 'not-an-email' } });
    const body = r.error('validation-failed');
    expect(body.error.issues?.[0]?.path).toEqual(['email']);
  });

  it('refuses unknown keys (strict schemas)', async () => {
    const r = await call('authEmailStart', { rawBody: { email: uniqueEmail(), admin: true } });
    r.error('validation-failed');
  });

  it('refuses a missing body', async () => {
    const r = await raw('/auth/email/start', { method: 'POST', headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json' } });
    r.error('bad-request');
  });

  it('refuses malformed JSON and invalid UTF-8', async () => {
    (await call('authEmailStart', { rawBody: '{"email": ' })).error('bad-request');
    (await call('authEmailStart', { rawBody: new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]) })).error('bad-request');
    (await call('authEmailStart', { rawBody: 'null' })).error('validation-failed');
    (await call('authEmailStart', { rawBody: '[]' })).error('validation-failed');
  });

  it('requires application/json for bodies', async () => {
    (await call('authEmailStart', { rawBody: JSON.stringify({ email: uniqueEmail() }), contentType: 'text/plain' })).error('unsupported-media-type');
    (await call('authEmailStart', { rawBody: JSON.stringify({ email: uniqueEmail() }), contentType: null })).error('unsupported-media-type');
    (await call('authEmailStart', { rawBody: `email=${uniqueEmail()}`, contentType: 'application/x-www-form-urlencoded' })).error('unsupported-media-type');
    (await call('authEmailStart', { body: { email: uniqueEmail() }, contentType: 'application/json; charset=utf-8' })).ok();
    (await call('authEmailStart', { body: { email: uniqueEmail() }, contentType: 'Application/JSON' })).ok();
  });

  it('validates path parameters and queries before the handler runs, and passes parsed values', async () => {
    const s = await signIn();
    const seen: unknown[] = [];
    const app = testApp((api) => {
      api.on('getTree', ({ params, auth }) => {
        seen.push({ params, user: auth.user.id });
        return { id: params.id, name: 'Fictional family', role: 'owner', plan: 'free' };
      });
      api.on('exportTree', ({ params, query }) => {
        seen.push({ params, query });
        return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
      });
    });
    const get = (path: string) => fetchApp(app, path, { headers: { Cookie: s.cookie, Origin: APP_ORIGIN } });
    for (const bad of ['/trees/__proto__', `/trees/${'x'.repeat(65)}`, '/trees/a%20b']) {
      const res = await get(bad);
      expect(res.status, bad).toBe(422);
      expect((await res.json()) as unknown).toMatchObject({ error: { code: 'validation-failed' } });
    }
    expect(seen).toEqual([]);
    expect((await get('/trees/tree-1')).status).toBe(200);
    expect((await get('/trees/tree-1/export?format=xml')).status).toBe(422);
    expect((await get('/trees/tree-1/export?utm=1')).status).toBe(200);
    expect(seen).toEqual([
      { params: { id: 'tree-1' }, user: s.user.id },
      { params: { id: 'tree-1' }, query: { format: 'json' } },
    ]);
  });
});

describe('body limits', () => {
  it('refuses a declared Content-Length over the limit before reading', async () => {
    const big = JSON.stringify({ email: `${'a'.repeat(MAX_REQUEST_BODY_BYTES)}@example.com` });
    const r = await call('authEmailStart', { rawBody: big });
    r.error('payload-too-large');
    expectSecurityHeaders(r.headers);
  });

  it('refuses an oversized streamed body without Content-Length', async () => {
    const chunk = new TextEncoder().encode('a'.repeat(64 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_REQUEST_BODY_BYTES + chunk.length) controller.close();
        else {
          sent += chunk.length;
          controller.enqueue(chunk);
        }
      },
    });
    const r = await call('authEmailStart', { rawBody: stream });
    r.error('payload-too-large');
  });

  it('refuses oversized bodies on routes that take none, and on unknown routes', async () => {
    const big = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1);
    const s = await signIn();
    (await call('authLogout', { auth: s.web, rawBody: big, contentType: 'application/json' })).error('payload-too-large');
    (await raw('/nope', { method: 'POST', body: big, headers: { Origin: APP_ORIGIN } })).error('payload-too-large');
  });

  it('accepts a body just under the limit (and then validates it)', async () => {
    const pad = 'a'.repeat(MAX_REQUEST_BODY_BYTES - 100);
    const r = await call('authEmailStart', { rawBody: JSON.stringify({ email: uniqueEmail(), pad }) });
    r.error('validation-failed');
  });
});

describe('error handling', () => {
  it('maps unexpected errors to an internal error without leaking details', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = testApp((api) => {
        api.on('authEmailStart', () => {
          throw new Error('SQLITE_ERROR: secret table users_private at /src/db.ts:42');
        });
      });
      const res = await fetchApp(app, '/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN }, body: JSON.stringify({ email: 'x@example.com' }) });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(ApiErrorBodySchema.parse(JSON.parse(text))).toEqual({ error: { code: 'internal', message: 'internal error' } });
      expect(text).not.toMatch(/SQLITE|secret|db\.ts|stack/i);
      expectSecurityHeaders(res.headers);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('never writes credentials from the URL (invite codes, media tokens) to the log', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = testApp((api) => {
        api.on('previewInvite', () => {
          throw new Error('boom');
        });
      });
      const code = 'Fictional-Invite-Code-0123';
      const res = await fetchApp(app, `/invites/${code}`);
      expect(res.status).toBe(500);
      // Non-contract routes carry credentials in the path too.
      const token = await signDownloadToken(env.SESSION_SECRET, { t: 'tree-1', m: 'media-1', mime: 'image/png', exp: Date.now() + 60_000 });
      const broken = { ...env, MEDIA: undefined as unknown as R2Bucket };
      const failed = await createApp(new ApiRouter()).request(`${BASE}/media/file/${token}`, { headers: { 'CF-Connecting-IP': '10.9.9.9' } }, broken);
      expect(failed.status).toBe(500);
      const logged = spy.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('[internal]');
      expect(logged).not.toContain(code);
      expect(logged).not.toContain(token);
    } finally {
      spy.mockRestore();
    }
  });

  it('maps thrown ApiErrors to their status, body and headers', async () => {
    const app = testApp((api) => {
      api.on('authEmailStart', () => {
        throw new ApiError('rate-limited', 'slow down', { headers: { 'Retry-After': '7' } });
      });
    });
    const res = await fetchApp(app, '/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN }, body: JSON.stringify({ email: 'x@example.com' }) });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('7');
    expect(await res.json()).toEqual({ error: { code: 'rate-limited', message: 'slow down' } });
  });

  it('refuses to send a response that does not match the route schema', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = testApp((api) => {
        api.on('authEmailStart', () => ({ ok: true, debug: 'internal state' }) as never);
      });
      const res = await fetchApp(app, '/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN }, body: JSON.stringify({ email: 'x@example.com' }) });
      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain('internal state');
    } finally {
      spy.mockRestore();
    }
  });

  it('passes parsed, typed values to handlers (defaults applied, email normalised)', async () => {
    let seen: unknown;
    const app = testApp((api) => {
      api.on('authEmailStart', ({ body }) => {
        seen = body;
        return { ok: true };
      });
    });
    const res = await fetchApp(app, '/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN }, body: JSON.stringify({ email: '  Mixed.Case@Example.COM ' }) });
    expect(res.status).toBe(200);
    expect(seen).toEqual({ email: 'mixed.case@example.com' });
  });

  it('refuses to register a handler twice', () => {
    const api = new ApiRouter();
    api.on('me', () => {
      throw new Error('unused');
    });
    expect(() =>
      api.on('me', () => {
        throw new Error('unused');
      }),
    ).toThrow(/me/);
  });

  it('the production router handles every route it registers through the contract table', async () => {
    const { apiRouter } = await import('../src/routes');
    const names = Object.keys(ROUTES) as RouteName[];
    for (const n of apiRouter.registered()) expect(names).toContain(n);
    expect(apiRouter.registered().sort()).toEqual(expect.arrayContaining(['authEmailStart', 'authEmailVerify', 'authLogout', 'me']));
    for (const n of apiRouter.registered()) {
      const route: RouteDef = ROUTES[n];
      expect(['public', 'session']).toContain(route.auth);
    }
  });
});

describe('configuration fails closed', () => {
  it('refuses to sign in without a usable SESSION_SECRET', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = createApp(buildApiRouter());
      for (const secret of ['', 'too-short']) {
        const res = await app.request(
          `${BASE}/auth/email/start`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, 'CF-Connecting-IP': randomIp() }, body: JSON.stringify({ email: uniqueEmail() }) },
          { ...env, SESSION_SECRET: secret },
        );
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ error: { code: 'unavailable' } });
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses to send codes when no email provider is configured', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = createApp(buildApiRouter());
      const res = await app.request(
        `${BASE}/auth/email/start`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, 'CF-Connecting-IP': randomIp() }, body: JSON.stringify({ email: uniqueEmail() }) },
        { ...env, EMAIL_MODE: 'resend' },
      );
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: { code: 'unavailable' } });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('security headers', () => {
  it('are on successes, errors and preflights', async () => {
    const s = await signIn();
    const me = await call('me', { auth: s.web });
    expect(me.status).toBe(200);
    expectSecurityHeaders(me.headers);
    expect(me.headers.get('Content-Type')).toMatch(/^application\/json/);
    const unauth = await call('me');
    unauth.error('unauthorized');
    expectSecurityHeaders(unauth.headers);
    const pre = await raw('/me', { method: 'OPTIONS', headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'GET' } });
    expectSecurityHeaders(pre.headers);
  });

  it('send HSTS over https only', async () => {
    const plain = await raw('/health');
    expect(plain.headers.get('Strict-Transport-Security')).toBeNull();
    const tls = await raw('/health', { base: 'https://family.example' });
    expect(tls.headers.get('Strict-Transport-Security')).toMatch(/max-age=\d+/);
  });
});

describe('CORS', () => {
  it('allows only the app origin, with credentials', async () => {
    const s = await signIn();
    const ok = await call('me', { auth: s.web, origin: APP_ORIGIN });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(APP_ORIGIN);
    expect(ok.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(ok.headers.get('Vary') ?? '').toMatch(/Origin/);
    const evil = await call('me', { auth: s.web, origin: EVIL_ORIGIN });
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(evil.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('answers preflights from the app origin and refuses others', async () => {
    const ok = await raw('/auth/email/verify', {
      method: 'OPTIONS',
      headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(APP_ORIGIN);
    expect(ok.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(ok.headers.get('Access-Control-Allow-Methods')).toMatch(/POST/);
    expect((ok.headers.get('Access-Control-Allow-Headers') ?? '').toLowerCase()).toContain('content-type');
    // Browsers may not send the native-client header: only native apps get tokens in the body.
    expect((ok.headers.get('Access-Control-Allow-Headers') ?? '').toLowerCase()).not.toContain('x-client');
    const evil = await raw('/auth/email/verify', { method: 'OPTIONS', headers: { Origin: EVIL_ORIGIN, 'Access-Control-Request-Method': 'POST' } });
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull();
    evil.error('forbidden');
  });
});

describe('CSRF', () => {
  it('refuses a cross-origin state-changing request that carries the session cookie', async () => {
    const s = await signIn();
    (await call('authLogout', { auth: s.web, origin: EVIL_ORIGIN })).error('forbidden');
    (await call('authLogout', { auth: s.web, origin: 'null' })).error('forbidden');
    (await call('authLogout', { auth: s.web, origin: `${APP_ORIGIN}.evil.example` })).error('forbidden');
    // The session survived.
    (await call('me', { auth: s.web })).ok();
  });

  it('refuses a cookie-authenticated state-changing request without Origin', async () => {
    const s = await signIn();
    (await call('authLogout', { auth: s.web, origin: null })).error('forbidden');
    (await call('me', { auth: s.web })).ok();
  });

  it('allows the app origin and the Worker origin', async () => {
    const a = await signIn();
    (await call('authLogout', { auth: a.web, origin: APP_ORIGIN })).ok();
    const b = await signIn();
    (await call('authLogout', { auth: b.web, origin: SELF_ORIGIN })).ok();
  });

  it('needs no Origin for bearer-token requests, and ignores cookies on them', async () => {
    const s = await signIn();
    (await call('authLogout', { auth: s.native, origin: null })).ok();
    const t = await signIn();
    // An Authorization header decides alone: a valid cookie next to a bad token does not authenticate.
    (await call('me', { auth: { bearer: 'x'.repeat(43) }, headers: { Cookie: t.cookie } })).error('unauthorized');
  });

  it('refuses cross-origin sign-in attempts (login CSRF) but allows native apps without Origin', async () => {
    const email = uniqueEmail();
    (await call('authEmailStart', { body: { email }, origin: EVIL_ORIGIN })).error('forbidden');
    (await call('authEmailStart', { body: { email }, origin: null })).ok();
    (await call('authEmailVerify', { body: { email, code: '123456' }, origin: EVIL_ORIGIN })).error('forbidden');
  });

  it('safe methods are not refused for a foreign Origin (CORS keeps the answer from the page)', async () => {
    const s = await signIn();
    (await call('me', { auth: s.web, origin: EVIL_ORIGIN })).ok();
  });
});
