/**
 * Google sign-in (OpenID Connect authorization code flow with PKCE and a nonce):
 * GET /auth/google/start and GET /auth/google/callback. Google's token endpoint
 * is replaced by a fetch stub.
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DISPLAY_NAME, GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, SESSION_COOKIE_NAME } from '@ft/api-contract';
import { GOOGLE_AUTH_URL, GOOGLE_STATE_COOKIE, GOOGLE_TOKEN_URL } from '../src/auth/google';
import { RATE_LIMITS } from '../src/auth/policy';
import type { Env } from '../src/env';
import { advanceTime, call, cookieHeader, fetchWithEnv, freezeTime, parseSetCookie, randomIp, restoreTime, sha256Hex, signIn, uniqueEmail, type SetCookie } from './helpers';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-client-secret';
const GOOGLE: Partial<Record<keyof Env, string>> = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET };
const APP = new URL(env.APP_ORIGIN).origin;
const REDIRECT_URI = `${APP}${GOOGLE_CALLBACK_PATH}`;

afterEach(() => {
  vi.restoreAllMocks();
  restoreTime();
});

function b64url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function s256(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let bin = '';
  for (const b of d) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function idToken(claims: Record<string, unknown>): string {
  return `${b64url(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}.c2lnbmF0dXJl`;
}

function stateCookieOf(res: Response): SetCookie | null {
  for (const h of res.headers.getSetCookie()) {
    const c = parseSetCookie(h);
    if (c.name === GOOGLE_STATE_COOKIE) return c;
  }
  return null;
}

function sessionCookie(res: Response): SetCookie | null {
  for (const h of res.headers.getSetCookie()) {
    const c = parseSetCookie(h);
    if (c.name === SESSION_COOKIE_NAME) return c;
  }
  return null;
}

interface Started {
  authUrl: URL;
  state: string;
  nonce: string;
  challenge: string;
  /** Cookie request header carrying the state cookie. */
  cookie: string;
  setCookie: SetCookie;
}

async function start(next?: string, overrides = GOOGLE): Promise<Started> {
  const res = await fetchWithEnv(overrides, `${APP}${GOOGLE_START_PATH}${next !== undefined ? `?next=${encodeURIComponent(next)}` : ''}`);
  expect(res.status).toBe(302);
  const authUrl = new URL(res.headers.get('Location') ?? '');
  const setCookie = stateCookieOf(res);
  if (!setCookie) throw new Error('start set no state cookie');
  return {
    authUrl,
    state: authUrl.searchParams.get('state') ?? '',
    nonce: authUrl.searchParams.get('nonce') ?? '',
    challenge: authUrl.searchParams.get('code_challenge') ?? '',
    cookie: `${setCookie.name}=${setCookie.value}`,
    setCookie,
  };
}

interface TokenStub {
  calls: { url: string; body: URLSearchParams }[];
}

/** Stubs Google's token endpoint: answers with `claims` as the id_token (or with `respond`). */
function stubToken(claims: Record<string, unknown> | ((s: Started) => Record<string, unknown>), started: Started | null, respond?: () => Response | Promise<Response>): TokenStub {
  const stub: TokenStub = { calls: [] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url !== GOOGLE_TOKEN_URL) throw new Error(`unexpected fetch to ${req.url}`);
    stub.calls.push({ url: req.url, body: new URLSearchParams(await req.text()) });
    if (respond) return respond();
    const c = typeof claims === 'function' ? claims(started!) : claims;
    return Response.json({ access_token: 'ya29.fake', expires_in: 3599, token_type: 'Bearer', scope: 'openid email profile', id_token: idToken(c) });
  });
  return stub;
}

function goodClaims(s: Started, over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    azp: CLIENT_ID,
    aud: CLIENT_ID,
    sub: `1${Math.floor(Math.random() * 1e15)}`,
    email: uniqueEmail('g'),
    email_verified: true,
    name: 'Asha Fictional',
    nonce: s.nonce,
    iat: now,
    exp: now + 3600,
    ...over,
  };
}

async function callback(query: Record<string, string>, cookie: string | null, opts: { overrides?: typeof GOOGLE; ip?: string; extraCookie?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const cookies = [cookie, opts.extraCookie].filter((x): x is string => !!x).join('; ');
  return fetchWithEnv(opts.overrides ?? GOOGLE, `${APP}${GOOGLE_CALLBACK_PATH}?${new URLSearchParams(query).toString()}`, {
    headers: { ...(cookies ? { Cookie: cookies } : {}), 'Accept-Language': 'hi-IN,hi;q=0.9', ...opts.headers },
    ip: opts.ip ?? randomIp(),
    cf: { country: 'IN' },
  });
}

function expectError(res: Response, code: string): void {
  expect(res.status).toBe(302);
  expect(res.headers.get('Location')).toBe(`/?signin-error=${code}`);
  expect(sessionCookie(res)).toBeNull();
  // The state cookie is cleared on every outcome.
  const cleared = stateCookieOf(res);
  expect(cleared?.attributes['max-age']).toBe('0');
}

/** The target of the signed-in page's meta refresh. */
function refreshTarget(html: string): string {
  const m = /<meta http-equiv="refresh" content="0;url=([^"]*)">/.exec(html);
  if (!m) throw new Error(`no meta refresh in ${html.slice(0, 300)}`);
  return (m[1] as string).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

async function signInWithGoogle(claims: (s: Started) => Record<string, unknown>, next?: string, opts: { extraCookie?: string } = {}) {
  const s = await start(next);
  const stub = stubToken(claims, s);
  const res = await callback({ state: s.state, code: 'auth-code-123' }, s.cookie, opts);
  vi.restoreAllMocks();
  return { s, res, stub };
}

async function identities(userId: string) {
  return (await env.DB.prepare('SELECT provider, subject, user_id, email FROM user_identities WHERE user_id = ?').bind(userId).all<{ provider: string; subject: string; user_id: string; email: string | null }>()).results;
}

describe('unconfigured', () => {
  it('redirects to the app with signin-error=unavailable', async () => {
    for (const overrides of [{}, { GOOGLE_CLIENT_ID: CLIENT_ID }, { GOOGLE_CLIENT_SECRET: CLIENT_SECRET }, { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }]) {
      const res = await fetchWithEnv(overrides, `${APP}${GOOGLE_START_PATH}`);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/?signin-error=unavailable');
      expect(stateCookieOf(res)).toBeNull();
      const cb = await fetchWithEnv(overrides, `${APP}${GOOGLE_CALLBACK_PATH}?state=x&code=y`);
      expect(cb.headers.get('Location')).toBe('/?signin-error=unavailable');
    }
  });
});

describe('start', () => {
  it('redirects to Google with PKCE, state, nonce and the APP_ORIGIN callback, and sets a short-lived state cookie', async () => {
    const s = await start('/t/abc');
    expect(`${s.authUrl.origin}${s.authUrl.pathname}`).toBe(GOOGLE_AUTH_URL);
    const p = s.authUrl.searchParams;
    expect(p.get('client_id')).toBe(CLIENT_ID);
    expect(p.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(p.get('response_type')).toBe('code');
    expect(p.get('scope')).toBe('openid email profile');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('prompt')).toBe('select_account');
    expect(s.state).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(s.nonce).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(s.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.has('client_secret')).toBe(false);

    expect(s.setCookie.name).toBe(GOOGLE_STATE_COOKIE);
    expect(GOOGLE_STATE_COOKIE.startsWith('__Host-')).toBe(true);
    expect(s.setCookie.attributes).toMatchObject({ path: '/', httponly: true, secure: true, samesite: 'Lax', 'max-age': '600' });
    expect(s.setCookie.attributes).not.toHaveProperty('domain');

    // Two starts never share a state, nonce or verifier.
    const t = await start();
    expect(t.state).not.toBe(s.state);
    expect(t.nonce).not.toBe(s.nonce);
    expect(t.challenge).not.toBe(s.challenge);
  });

  it('uses APP_ORIGIN for the redirect URI whatever host the request reached', async () => {
    const res = await fetchWithEnv(GOOGLE, `http://localhost:8787${GOOGLE_START_PATH}`);
    expect(new URL(res.headers.get('Location')!).searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
  });
});

describe('callback refusals', () => {
  it("answers 'state' for a missing, tampered, expired or mismatched state", async () => {
    const s = await start();
    const stub = stubToken((x) => goodClaims(x), s);
    expectError(await callback({ state: s.state, code: 'c' }, null), 'state');
    expectError(await callback({ state: 'other-state', code: 'c' }, s.cookie), 'state');
    expectError(await callback({ code: 'c' }, s.cookie), 'state');
    // Tampered: another start's payload with this one's signature, and a flipped character.
    const t = await start();
    const [payloadT] = t.setCookie.value.split('.');
    const [, sigS] = s.setCookie.value.split('.');
    expectError(await callback({ state: t.state, code: 'c' }, `${GOOGLE_STATE_COOKIE}=${payloadT}.${sigS}`), 'state');
    const flipped = s.setCookie.value.replace(/.$/, (ch) => (ch === 'a' ? 'b' : 'a'));
    expectError(await callback({ state: s.state, code: 'c' }, `${GOOGLE_STATE_COOKIE}=${flipped}`), 'state');
    expectError(await callback({ state: s.state, code: 'c' }, `${GOOGLE_STATE_COOKIE}=garbage`), 'state');
    expect(stub.calls).toHaveLength(0);

    freezeTime();
    const u = await start();
    advanceTime(10 * 60_000 + 1000);
    expectError(await callback({ state: u.state, code: 'c' }, u.cookie), 'state');
    expect(stub.calls).toHaveLength(0);
  });

  it("answers 'cancelled' when the user declines at Google, without calling Google", async () => {
    const s = await start();
    const stub = stubToken((x) => goodClaims(x), s);
    expectError(await callback({ error: 'access_denied', state: s.state }, s.cookie), 'cancelled');
    expectError(await callback({ error: 'server_error', state: s.state }, s.cookie), 'failed');
    expect(stub.calls).toHaveLength(0);
  });

  it("answers 'unverified-email' when Google has not verified the address, and creates nothing", async () => {
    for (const email_verified of [false, 'true', undefined]) {
      const email = uniqueEmail('unverified');
      const { res } = await signInWithGoogle((s) => goodClaims(s, { email, email_verified }));
      expectError(res, 'unverified-email');
      expect(await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()).toBeNull();
    }
  });

  it("answers 'failed' for a wrong audience, issuer or nonce, an expired token, or missing claims", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad: Record<string, unknown>[] = [
      { aud: 'someone-else.apps.googleusercontent.com' },
      { aud: [CLIENT_ID, 'other'], azp: 'other' },
      { iss: 'https://evil.example' },
      { iss: 'https://accounts.google.com.evil.example' },
      { nonce: 'not-the-nonce' },
      { nonce: undefined },
      { exp: now - 600 },
      { exp: undefined },
      { sub: undefined },
      { sub: '' },
      { email: undefined },
      { email: 'not an address' },
    ];
    for (const over of bad) {
      const email = uniqueEmail('bad');
      const { res } = await signInWithGoogle((s) => goodClaims(s, { email, ...over }));
      expectError(res, 'failed');
      expect(await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first(), JSON.stringify(over)).toBeNull();
    }
  });

  it("answers 'failed' when the token exchange fails or answers nonsense", async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const responses: (() => Response | Promise<Response>)[] = [
      () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
      () => new Response('not json', { status: 200 }),
      () => Response.json({ access_token: 'x' }),
      () => Response.json({ id_token: 'not.a.jwt' }),
      () => Response.json({ id_token: 'only-one-part' }),
      () => Promise.reject(new TypeError('network down')),
    ];
    for (const respond of responses) {
      const s = await start();
      stubToken({}, s, respond);
      expectError(await callback({ state: s.state, code: 'c' }, s.cookie), 'failed');
      vi.mocked(globalThis.fetch).mockRestore();
    }
    err.mockRestore();
  });

  it('rate-limits callbacks per client address', async () => {
    const ip = randomIp();
    const stub = stubToken({}, null);
    for (let i = 0; i < RATE_LIMITS.googleCallbackPerIp.limit; i++) expectError(await callback({ error: 'access_denied' }, null, { ip }), 'cancelled');
    const s = await start();
    expectError(await callback({ state: s.state, code: 'c' }, s.cookie, { ip }), 'failed');
    expect(stub.calls).toHaveLength(0);
  });
});

describe('callback success', () => {
  it('exchanges the code with the PKCE verifier, creates the account, its identity and a session, and sends the browser to next', async () => {
    let sub = '';
    let email = '';
    const { s, res, stub } = await signInWithGoogle((x) => {
      const c = goodClaims(x);
      sub = c.sub as string;
      email = c.email as string;
      return c;
    }, '/t/tree-1?view=hourglass#p');

    // The token request.
    expect(stub.calls).toHaveLength(1);
    const body = stub.calls[0]!.body;
    expect(Object.fromEntries(body)).toEqual({
      code: 'auth-code-123',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code',
      code_verifier: expect.any(String),
    });
    expect(await s256(body.get('code_verifier')!)).toBe(s.challenge);

    // The answer: a tiny page that moves on to `next`, with the session cookie set and the state cookie cleared.
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/^text\/html/);
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    const html = await res.text();
    expect(refreshTarget(html)).toBe('/t/tree-1?view=hourglass#p');
    expect(html).toContain('href="/t/tree-1?view=hourglass#p"');
    expect(html).not.toContain('<script');
    expect(stateCookieOf(res)?.attributes['max-age']).toBe('0');
    const cookie = sessionCookie(res)!;
    expect(cookie.attributes).toMatchObject({ httponly: true, secure: true, samesite: 'Lax', path: '/' });

    const me = (await call('me', { auth: { cookie: cookieHeader(cookie.value) } })).ok();
    expect(me.user).toEqual({ id: expect.any(String), email, displayName: 'Asha Fictional', locale: 'hi-IN', country: 'IN' });
    expect(await identities(me.user.id)).toEqual([{ provider: 'google', subject: sub, user_id: me.user.id, email }]);
  });

  it('keeps the Google profile picture with the identity, up to date at every sign-in, and only a Google photo address', async () => {
    const sub = `8${Math.floor(Math.random() * 1e15)}`;
    const PIC = 'https://lh3.googleusercontent.com/a/fictional-photo=s96-c';
    const picture = async () => (await env.DB.prepare('SELECT picture_url FROM user_identities WHERE subject = ?').bind(sub).first<{ picture_url: string | null }>())?.picture_url;
    const signInWith = async (pic: unknown) => {
      const { res } = await signInWithGoogle((s) => goodClaims(s, { sub, picture: pic }));
      return (await call('me', { auth: { cookie: cookieHeader(sessionCookie(res)!.value) } })).ok();
    };
    const first = await signInWith(PIC);
    expect(first.hasGooglePhoto).toBe(true);
    expect(JSON.stringify(first)).not.toContain('googleusercontent');
    expect(await picture()).toBe(PIC);
    // A known account that changed its picture.
    await signInWith(PIC.replace('fictional', 'newer'));
    expect(await picture()).toBe(PIC.replace('fictional', 'newer'));
    for (const bad of [undefined, 42, '', 'http://lh3.googleusercontent.com/a/x', 'https://evil.example/a.jpg', 'https://drive.google.com/uc?id=x', 'https://lh3.googleusercontent.com.evil.example/a', 'https://u:p@lh3.googleusercontent.com/a']) {
      const me = await signInWith(bad);
      expect(me, String(bad)).not.toHaveProperty('hasGooglePhoto');
      expect(await picture()).toBeNull();
    }
  });

  it('defaults next to "/"', async () => {
    const { res } = await signInWithGoogle((s) => goodClaims(s));
    expect(res.status).toBe(200);
    expect(refreshTarget(await res.text())).toBe('/');
  });

  it('neutralises open-redirect attempts in next', async () => {
    const attempts = ['//evil.example', '//evil.example/path', 'https://evil.example', '/\\evil.example', '\\\\evil.example', 'javascript:alert(1)', 'evil', '/ok\nLocation: x', `/${'a'.repeat(600)}`, '/"><script>x</script>', "/a'b", ' /x'];
    for (const next of attempts) {
      const { res } = await signInWithGoogle((s) => goodClaims(s), next);
      expect(res.status, next).toBe(200);
      expect(refreshTarget(await res.text()), next).toBe('/');
    }
    // A plain same-origin path survives.
    const { res } = await signInWithGoogle((s) => goodClaims(s), '/join/abc-DEF_1?x=%2F%2Fy');
    expect(refreshTarget(await res.text())).toBe('/join/abc-DEF_1?x=%2F%2Fy');
  });

  it('accepts the issuer without https:// and a name it cannot use falls back to the default', async () => {
    for (const name of ['Bad\u202Ename', '   ', undefined, 'x'.repeat(201)]) {
      const { res } = await signInWithGoogle((s) => goodClaims(s, { iss: 'accounts.google.com', name }));
      expect(res.status).toBe(200);
      const me = (await call('me', { auth: { cookie: cookieHeader(sessionCookie(res)!.value) } })).ok();
      expect(me.user.displayName).toBe(DEFAULT_DISPLAY_NAME);
    }
  });

  it('signs the same Google account into the same user even after its email changed', async () => {
    const sub = `9${Math.floor(Math.random() * 1e15)}`;
    const first = await signInWithGoogle((s) => goodClaims(s, { sub }));
    const firstMe = (await call('me', { auth: { cookie: cookieHeader(sessionCookie(first.res)!.value) } })).ok();
    const newEmail = uniqueEmail('changed');
    const second = await signInWithGoogle((s) => goodClaims(s, { sub, email: newEmail, name: 'Other Name' }));
    const secondMe = (await call('me', { auth: { cookie: cookieHeader(sessionCookie(second.res)!.value) } })).ok();
    expect(secondMe.user.id).toBe(firstMe.user.id);
    // The account keeps its own address and name; the identity row records the latest Google address.
    expect(secondMe.user.email).toBe(firstMe.user.email);
    expect(secondMe.user.displayName).toBe('Asha Fictional');
    expect(await identities(firstMe.user.id)).toEqual([{ provider: 'google', subject: sub, user_id: firstMe.user.id, email: newEmail }]);
    expect(await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(newEmail).first()).toBeNull();
  });

  it('links an existing email-code account with the same verified address', async () => {
    const existing = await signIn(uniqueEmail('linked'));
    const { res } = await signInWithGoogle((s) => goodClaims(s, { email: existing.email.toUpperCase() }));
    const me = (await call('me', { auth: { cookie: cookieHeader(sessionCookie(res)!.value) } })).ok();
    expect(me.user.id).toBe(existing.user.id);
    expect(me.user.displayName).toBe(existing.user.displayName);
    expect(await identities(existing.user.id)).toHaveLength(1);
    const n = await env.DB.prepare('SELECT count(*) AS n FROM users WHERE email = ?').bind(existing.email).first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("replaces the browser's previous session", async () => {
    const existing = await signIn(uniqueEmail('replace'));
    const { res } = await signInWithGoogle((s) => goodClaims(s, { email: existing.email }), '/', { extraCookie: existing.cookie });
    expect(sessionCookie(res)?.value).not.toBe(existing.cookieToken);
    expect(await env.DB.prepare('SELECT 1 FROM sessions WHERE id = ?').bind(await sha256Hex(existing.cookieToken)).first()).toBeNull();
    // The native session of the same user is untouched.
    expect((await call('me', { auth: existing.native })).status).toBe(200);
  });

  it('account deletion removes the identity; the Google account then signs up afresh', async () => {
    const sub = `7${Math.floor(Math.random() * 1e15)}`;
    const email = uniqueEmail('deleted');
    const first = await signInWithGoogle((s) => goodClaims(s, { sub, email }));
    const auth = { cookie: cookieHeader(sessionCookie(first.res)!.value) };
    const me = (await call('me', { auth })).ok();
    expect(await identities(me.user.id)).toHaveLength(1);
    (await call('deleteAccount', { auth })).ok();
    expect(await identities(me.user.id)).toEqual([]);
    expect(await env.DB.prepare('SELECT 1 FROM user_identities WHERE subject = ?').bind(sub).first()).toBeNull();

    const again = await signInWithGoogle((s) => goodClaims(s, { sub, email }));
    const meAgain = (await call('me', { auth: { cookie: cookieHeader(sessionCookie(again.res)!.value) } })).ok();
    expect(meAgain.user.id).not.toBe(me.user.id);
    expect(meAgain.user.email).toBe(email);
  });

  it('never logs tokens or addresses', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const email = uniqueEmail('quiet');
    const s = await start();
    stubToken(goodClaims(s, { email }), s);
    await callback({ state: s.state, code: 'auth-code-secret' }, s.cookie);
    vi.mocked(globalThis.fetch).mockRestore();
    const s2 = await start();
    stubToken(goodClaims(s2, { email, nonce: 'wrong' }), s2);
    await callback({ state: s2.state, code: 'auth-code-secret' }, s2.cookie);
    const logged = spies.flatMap((spy) => spy.mock.calls.map((c) => c.map(String).join(' '))).join('\n');
    expect(logged).not.toContain(email);
    expect(logged).not.toContain('auth-code-secret');
    expect(logged).not.toContain('ya29');
    expect(logged).not.toContain(s.state);
  });
});
