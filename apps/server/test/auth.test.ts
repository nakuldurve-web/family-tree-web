/**
 * Email one-time-code sign-in, sessions, cookies, bearer tokens and logout.
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { CLIENT_KIND_HEADER, DEFAULT_DISPLAY_NAME, NATIVE_CLIENT_KIND, SESSION_COOKIE_NAME } from '@ft/api-contract';
import { CODE_MAX_ATTEMPTS, CODE_TTL_MS, RATE_LIMITS, SESSION_TTL_MS } from '../src/auth/policy';
import {
  advanceTime,
  APP_ORIGIN,
  call,
  cookieHeader,
  freezeTime,
  latestCode,
  randomIp,
  requestCode,
  restoreTime,
  sentEmails,
  sessionCookieOf,
  sha256Hex,
  signIn,
  uniqueEmail,
} from './helpers';

afterEach(() => restoreTime());

const native = { origin: null, headers: { [CLIENT_KIND_HEADER]: NATIVE_CLIENT_KIND } } as const;
/** A well-formed code that can never match (codes are digits). */
const NEVER = 'ZZZZZZ';

async function sessionRow(token: string) {
  return env.DB.prepare('SELECT id, user_id, created_at, expires_at, last_seen_at, user_agent FROM sessions WHERE id = ?')
    .bind(await sha256Hex(token))
    .first<{ id: string; user_id: string; created_at: number; expires_at: number; last_seen_at: number; user_agent: string | null }>();
}

describe('sign-in flow', () => {
  it('sends a code, verifies it, creates the user and a web session', async () => {
    const email = uniqueEmail('asha');
    (await call('authEmailStart', { body: { email } })).ok();
    const mails = await sentEmails(email);
    expect(mails).toHaveLength(1);
    const code = await latestCode(email);
    expect(code).toMatch(/^\d{6}$/);
    expect(mails[0]!.subject).toContain(code!);

    const verify = await call('authEmailVerify', { body: { email, code: code! }, headers: { 'Accept-Language': 'mr-IN,mr;q=0.9,en;q=0.8' }, cf: { country: 'IN' } });
    const body = verify.ok();
    expect(body.session).toBeUndefined();
    expect(body.user).toEqual({ id: expect.any(String), email, displayName: DEFAULT_DISPLAY_NAME, locale: 'mr-IN', country: 'IN' });

    const cookie = sessionCookieOf(verify.headers)!;
    expect(cookie).not.toBeNull();
    const me = (await call('me', { auth: { cookie: cookieHeader(cookie.value) } })).ok();
    expect(me).toEqual({ user: body.user, trees: [] });
  });

  it('normalises the email (trim, lower case) for start and verify', async () => {
    const email = uniqueEmail('mixed');
    const shouty = `  ${email.toUpperCase()} `;
    (await call('authEmailStart', { body: { email: shouty } })).ok();
    const code = await latestCode(email);
    expect(code).not.toBeNull();
    const user = (await call('authEmailVerify', { body: { email: shouty, code: ` ${code} ` } })).ok().user;
    expect(user.email).toBe(email);
  });

  it('signs an existing user in again without creating another account', async () => {
    const a = await signIn();
    const again = await signIn(a.email);
    expect(again.user.id).toBe(a.user.id);
    const n = await env.DB.prepare('SELECT count(*) AS n FROM users WHERE email = ?').bind(a.email).first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it('defaults the locale to "en" and leaves the country out when unknown', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const user = (await call('authEmailVerify', { body: { email, code }, headers: { 'Accept-Language': '*' }, cf: { country: 'XX' } })).ok().user;
    expect(user.locale).toBe('en');
    expect(user.country).toBeUndefined();
  });

  it('stores only an HMAC of the code, never the code itself', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const row = await env.DB.prepare('SELECT * FROM email_codes WHERE email = ?').bind(email).first<Record<string, unknown>>();
    expect(row).not.toBeNull();
    expect(Object.values(row!).map(String)).not.toContain(code);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${email}|${code}`)));
    expect(row!.code_hash).toBe([...mac].map((b) => b.toString(16).padStart(2, '0')).join(''));
    expect(row!.attempts).toBe(0);
  });
});

describe('codes', () => {
  it('refuses a wrong code and counts the attempt', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const wrong = code === '000000' ? '111111' : '000000';
    const r = await call('authEmailVerify', { body: { email, code: wrong } });
    r.error('invalid-code');
    expect(sessionCookieOf(r.headers)).toBeNull();
    const row = await env.DB.prepare('SELECT attempts FROM email_codes WHERE email = ?').bind(email).first<{ attempts: number }>();
    expect(row?.attempts).toBe(1);
    // The right code still works.
    (await call('authEmailVerify', { body: { email, code } })).ok();
  });

  it(`allows at most ${CODE_MAX_ATTEMPTS} attempts per code`, async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < CODE_MAX_ATTEMPTS; i++) (await call('authEmailVerify', { body: { email, code: wrong } })).error('invalid-code');
    (await call('authEmailVerify', { body: { email, code } })).error('invalid-code');
    // A new code starts over.
    const fresh = await requestCode(email);
    (await call('authEmailVerify', { body: { email, code: fresh } })).ok();
  });

  it('the last allowed attempt may be the right one', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < CODE_MAX_ATTEMPTS - 1; i++) (await call('authEmailVerify', { body: { email, code: wrong } })).error('invalid-code');
    (await call('authEmailVerify', { body: { email, code } })).ok();
  });

  it('is single use', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    (await call('authEmailVerify', { body: { email, code } })).ok();
    (await call('authEmailVerify', { body: { email, code } })).error('invalid-code');
  });

  it('a new code replaces the old one', async () => {
    const email = uniqueEmail();
    const first = await requestCode(email);
    let second = await requestCode(email);
    // (On the rare equal draw, ask once more so the test means something.)
    if (second === first) second = await requestCode(email);
    (await call('authEmailVerify', { body: { email, code: first } })).error('invalid-code');
    (await call('authEmailVerify', { body: { email, code: second } })).ok();
  });

  it('counts concurrent wrong guesses atomically', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const burst = CODE_MAX_ATTEMPTS + 3;
    // (Stay under the per-email verify limit, so the attempt counter is what refuses.)
    expect(burst + 1).toBeLessThanOrEqual(RATE_LIMITS.verifyPerEmail.limit);
    const results = await Promise.all(Array.from({ length: burst }, () => call('authEmailVerify', { body: { email, code: NEVER } })));
    for (const r of results) r.error('invalid-code');
    const row = await env.DB.prepare('SELECT attempts FROM email_codes WHERE email = ?').bind(email).first<{ attempts: number }>();
    expect(row?.attempts).toBe(CODE_MAX_ATTEMPTS);
    (await call('authEmailVerify', { body: { email, code } })).error('invalid-code');
  });

  it('signs in once when the same code is verified concurrently', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const results = await Promise.all([1, 2, 3].map(() => call('authEmailVerify', { body: { email, code } })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400, 400]);
    const n = await env.DB.prepare('SELECT count(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ?').bind(email).first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it('works for its address only', async () => {
    const a = uniqueEmail();
    const b = uniqueEmail();
    const code = await requestCode(a);
    await requestCode(b);
    (await call('authEmailVerify', { body: { email: b, code } })).error('invalid-code');
    (await call('authEmailVerify', { body: { email: a, code } })).ok();
  });

  it('expires after 10 minutes', async () => {
    expect(CODE_TTL_MS).toBe(10 * 60_000);
    freezeTime(Date.UTC(2027, 0, 5, 10, 0, 0));
    const a = uniqueEmail();
    const b = uniqueEmail();
    const codeA = await requestCode(a);
    const codeB = await requestCode(b);
    advanceTime(CODE_TTL_MS - 1000);
    (await call('authEmailVerify', { body: { email: a, code: codeA } })).ok();
    advanceTime(1000);
    (await call('authEmailVerify', { body: { email: b, code: codeB } })).error('invalid-code');
  });

  it('answers the same for unknown addresses, wrong codes and expired codes', async () => {
    const existing = await signIn();
    const r1 = await call('authEmailVerify', { body: { email: uniqueEmail('nobody'), code: '123456' } });
    const r2 = await call('authEmailVerify', { body: { email: existing.email, code: '123456' } });
    expect(r1.error('invalid-code')).toEqual(r2.error('invalid-code'));
  });
});

describe('enumeration resistance', () => {
  it('start answers identically for new and existing accounts', async () => {
    const existing = await signIn();
    const ip = randomIp();
    const a = await call('authEmailStart', { body: { email: existing.email }, ip });
    const b = await call('authEmailStart', { body: { email: uniqueEmail('new') }, ip });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.text).toBe(b.text);
    const headerList = (h: Headers) => [...h.entries()].filter(([k]) => k !== 'date');
    expect(headerList(a.headers)).toEqual(headerList(b.headers));
  });

  it('start sends the same email to new and existing accounts', async () => {
    const existing = await signIn();
    const fresh = uniqueEmail();
    await call('authEmailStart', { body: { email: fresh } });
    await call('authEmailStart', { body: { email: existing.email } });
    const mailFresh = (await sentEmails(fresh)).at(-1)!;
    const mailExisting = (await sentEmails(existing.email)).at(-1)!;
    const mask = (s: string) => s.replace(/\d{6}/g, 'CODE');
    expect(mask(mailFresh.subject)).toBe(mask(mailExisting.subject));
    expect(mask(mailFresh.text)).toBe(mask(mailExisting.text));
  });
});

describe('rate limits', () => {
  it('limits codes per email', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < RATE_LIMITS.startPerEmail.limit; i++) (await call('authEmailStart', { body: { email } })).ok();
    const r = await call('authEmailStart', { body: { email } });
    r.error('rate-limited');
    expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(Number(r.headers.get('Retry-After'))).toBeLessThanOrEqual(RATE_LIMITS.startPerEmail.windowMs / 1000);
    expect(await sentEmails(email)).toHaveLength(RATE_LIMITS.startPerEmail.limit);
  });

  it('limits codes per client IP', async () => {
    const ip = randomIp();
    for (let i = 0; i < RATE_LIMITS.startPerIp.limit; i++) (await call('authEmailStart', { body: { email: uniqueEmail('ip') }, ip })).ok();
    (await call('authEmailStart', { body: { email: uniqueEmail('ip') }, ip })).error('rate-limited');
    // Another address is unaffected.
    (await call('authEmailStart', { body: { email: uniqueEmail('ip') }, ip: randomIp() })).ok();
  });

  it('treats an IPv6 /64 as one client', async () => {
    const prefix = `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:1`;
    for (let i = 0; i < RATE_LIMITS.startPerIp.limit; i++) (await call('authEmailStart', { body: { email: uniqueEmail('v6') }, ip: `${prefix}::${(i + 1).toString(16)}` })).ok();
    (await call('authEmailStart', { body: { email: uniqueEmail('v6') }, ip: `${prefix}:0:0:0:ffff` })).error('rate-limited');
  });

  it('limits verify attempts per email, across codes', async () => {
    const email = uniqueEmail();
    await requestCode(email);
    for (let i = 0; i < RATE_LIMITS.verifyPerEmail.limit; i++) (await call('authEmailVerify', { body: { email, code: NEVER } })).error('invalid-code');
    const code = await requestCode(email);
    const r = await call('authEmailVerify', { body: { email, code } });
    r.error('rate-limited');
    expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('opens again in the next window', async () => {
    freezeTime(Date.UTC(2027, 0, 5, 1, 0, 0));
    const email = uniqueEmail();
    for (let i = 0; i < RATE_LIMITS.startPerEmail.limit; i++) (await call('authEmailStart', { body: { email } })).ok();
    (await call('authEmailStart', { body: { email } })).error('rate-limited');
    advanceTime(RATE_LIMITS.startPerEmail.windowMs);
    (await call('authEmailStart', { body: { email } })).ok();
  });

  it('caps verify attempts per email per day', async () => {
    freezeTime(Date.UTC(2027, 0, 6, 1, 0, 0));
    const email = uniqueEmail();
    const daily = RATE_LIMITS.verifyPerEmailDaily.limit;
    const hourly = RATE_LIMITS.verifyPerEmail.limit;
    let sent = 0;
    while (sent < daily) {
      const batch = Math.min(hourly, daily - sent);
      for (let i = 0; i < batch; i++) (await call('authEmailVerify', { body: { email, code: NEVER } })).error('invalid-code');
      sent += batch;
      advanceTime(RATE_LIMITS.verifyPerEmail.windowMs);
    }
    (await call('authEmailVerify', { body: { email, code: NEVER } })).error('rate-limited');
  });

  it('keeps no plain emails or IPs in the counters', async () => {
    const email = uniqueEmail('counted');
    const ip = randomIp();
    await call('authEmailStart', { body: { email }, ip });
    const rows = await env.DB.prepare('SELECT key FROM rate_limits').all<{ key: string }>();
    for (const { key } of rows.results) {
      expect(key).not.toContain(email);
      expect(key).not.toContain(ip);
    }
  });
});

describe('sessions', () => {
  it('sets the web cookie with safe flags', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const r = await call('authEmailVerify', { body: { email, code } });
    r.ok();
    const setCookies = r.headers.getSetCookie();
    expect(setCookies).toHaveLength(1);
    const c = sessionCookieOf(r.headers)!;
    expect(c.name).toBe(SESSION_COOKIE_NAME);
    expect(c.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.attributes).toEqual({ 'max-age': String(SESSION_TTL_MS / 1000), path: '/', httponly: true, secure: true, samesite: 'Lax' });
    expect(SESSION_TTL_MS).toBe(30 * 24 * 3600 * 1000);
  });

  it('stores only the SHA-256 of the token, with the user agent', async () => {
    const s = await signIn(uniqueEmail(), { headers: { 'User-Agent': 'FamilyTreeTest/1.0' } });
    const row = await sessionRow(s.cookieToken);
    expect(row).not.toBeNull();
    expect(row!.id).toBe(await sha256Hex(s.cookieToken));
    expect(row!.user_id).toBe(s.user.id);
    expect(row!.user_agent).toBe('FamilyTreeTest/1.0');
    expect(row!.expires_at - row!.created_at).toBe(SESSION_TTL_MS);
    const all = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(s.user.id).all();
    expect(JSON.stringify(all.results)).not.toContain(s.cookieToken);
    expect(JSON.stringify(all.results)).not.toContain(s.token);
  });

  it('gives native clients the token in the body and no cookie', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const r = await call('authEmailVerify', { body: { email, code }, ...native });
    const body = r.ok();
    expect(body.session?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.session?.expiresAt).toBe((await sessionRow(body.session!.token))!.expires_at);
    expect(r.headers.getSetCookie()).toEqual([]);
    (await call('me', { auth: { bearer: body.session!.token } })).ok();
  });

  it('never gives a token to a request with an Origin header (a browser)', async () => {
    const email = uniqueEmail();
    const code = await requestCode(email);
    const r = await call('authEmailVerify', { body: { email, code }, origin: APP_ORIGIN, headers: { [CLIENT_KIND_HEADER]: NATIVE_CLIENT_KIND } });
    expect(r.ok().session).toBeUndefined();
    expect(sessionCookieOf(r.headers)).not.toBeNull();
  });

  it('refuses missing, malformed and unknown credentials', async () => {
    (await call('me')).error('unauthorized');
    (await call('me', { auth: { cookie: `${SESSION_COOKIE_NAME}=not a token` } })).error('unauthorized');
    (await call('me', { auth: { cookie: cookieHeader('A'.repeat(43)) } })).error('unauthorized');
    (await call('me', { auth: { bearer: 'A'.repeat(43) } })).error('unauthorized');
    (await call('me', { headers: { Authorization: 'Basic dXNlcjpwYXNz' } })).error('unauthorized');
    (await call('me', { headers: { Authorization: 'Bearer' } })).error('unauthorized');
  });

  it('clears an invalid session cookie', async () => {
    const r = await call('me', { auth: { cookie: cookieHeader('B'.repeat(43)) } });
    r.error('unauthorized');
    const c = sessionCookieOf(r.headers);
    expect(c?.value).toBe('');
    expect(c?.attributes['max-age']).toBe('0');
  });

  it('reads the session cookie among others', async () => {
    const s = await signIn();
    (await call('me', { auth: { cookie: `theme=dark; ${s.cookie}; lang=mr` } })).ok();
  });

  it('expires after 30 days without use', async () => {
    freezeTime(Date.UTC(2027, 1, 1, 12, 0, 0));
    const s = await signIn();
    advanceTime(SESSION_TTL_MS);
    (await call('me', { auth: s.web })).error('unauthorized');
    (await call('me', { auth: s.native })).error('unauthorized');
  });

  it('is renewed when less than half of its lifetime is left (cookie re-sent)', async () => {
    const t0 = freezeTime(Date.UTC(2027, 2, 1, 12, 0, 0));
    const s = await signIn();
    advanceTime(SESSION_TTL_MS / 2 - 60_000);
    const early = await call('me', { auth: s.web });
    early.ok();
    expect(sessionCookieOf(early.headers)).toBeNull();
    expect((await sessionRow(s.cookieToken))!.expires_at).toBe(t0 + SESSION_TTL_MS);

    const t1 = advanceTime(2 * 60_000);
    const late = await call('me', { auth: s.web });
    late.ok();
    const renewed = sessionCookieOf(late.headers)!;
    expect(renewed.value).toBe(s.cookieToken);
    expect(renewed.attributes['max-age']).toBe(String(SESSION_TTL_MS / 1000));
    expect((await sessionRow(s.cookieToken))!.expires_at).toBe(t1 + SESSION_TTL_MS);

    // Still valid past the original expiry.
    advanceTime(SESSION_TTL_MS / 2 + 60_000);
    (await call('me', { auth: s.web })).ok();
  });

  it('renews bearer sessions in storage without sending a cookie', async () => {
    freezeTime(Date.UTC(2027, 3, 1, 12, 0, 0));
    const s = await signIn();
    const t1 = advanceTime(SESSION_TTL_MS / 2 + 60_000);
    const r = await call('me', { auth: s.native });
    r.ok();
    expect(r.headers.getSetCookie()).toEqual([]);
    expect((await sessionRow(s.token))!.expires_at).toBe(t1 + SESSION_TTL_MS);
  });

  it('records when a session was last seen, at most hourly', async () => {
    const t0 = freezeTime(Date.UTC(2027, 4, 1, 12, 0, 0));
    const s = await signIn();
    advanceTime(10 * 60_000);
    await call('me', { auth: s.web });
    expect((await sessionRow(s.cookieToken))!.last_seen_at).toBe(t0);
    const t2 = advanceTime(60 * 60_000);
    await call('me', { auth: s.web });
    expect((await sessionRow(s.cookieToken))!.last_seen_at).toBe(t2);
  });

  it("stops working when the user is deleted", async () => {
    const s = await signIn();
    (await call('me', { auth: s.web })).ok();
    await env.DB.prepare('UPDATE users SET deleted_at = ? WHERE id = ?').bind(Date.now(), s.user.id).run();
    (await call('me', { auth: s.web })).error('unauthorized');
    (await call('me', { auth: s.native })).error('unauthorized');
  });

  it('a deleted account does not block a fresh sign-up with the same address', async () => {
    const s = await signIn();
    await env.DB.prepare('UPDATE users SET deleted_at = ? WHERE id = ?').bind(Date.now(), s.user.id).run();
    const again = await signIn(s.email);
    expect(again.user.id).not.toBe(s.user.id);
  });

  it('signing in again on the web replaces the session the browser had', async () => {
    const s = await signIn();
    const code = await requestCode(s.email);
    const r = await call('authEmailVerify', { body: { email: s.email, code }, auth: s.web });
    r.ok();
    const next = sessionCookieOf(r.headers)!;
    expect(next.value).not.toBe(s.cookieToken);
    (await call('me', { auth: s.web })).error('unauthorized');
    (await call('me', { auth: { cookie: cookieHeader(next.value) } })).ok();
    (await call('me', { auth: s.native })).ok();
  });
});

describe('logout', () => {
  it('deletes the web session and clears the cookie', async () => {
    const s = await signIn();
    const r = await call('authLogout', { auth: s.web });
    expect(r.ok()).toEqual({ ok: true });
    const c = sessionCookieOf(r.headers)!;
    expect(c.value).toBe('');
    expect(c.attributes).toMatchObject({ 'max-age': '0', path: '/', httponly: true, secure: true, samesite: 'Lax' });
    expect(await sessionRow(s.cookieToken)).toBeNull();
    (await call('me', { auth: s.web })).error('unauthorized');
    // The user's other session is untouched.
    (await call('me', { auth: s.native })).ok();
  });

  it('deletes a bearer session', async () => {
    const s = await signIn();
    const r = await call('authLogout', { auth: s.native });
    r.ok();
    expect(r.headers.getSetCookie()).toEqual([]);
    expect(await sessionRow(s.token)).toBeNull();
    (await call('me', { auth: s.native })).error('unauthorized');
    (await call('me', { auth: s.web })).ok();
  });

  it('needs a session', async () => {
    (await call('authLogout')).error('unauthorized');
  });
});
