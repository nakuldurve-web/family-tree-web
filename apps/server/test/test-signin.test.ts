/**
 * Test sign-in (EMAIL_MODE "screen"): codes shown on the page, for allowlisted
 * addresses that also give the testers' key; and GET /auth/methods.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { API_ERROR_STATUS, ApiErrorBodySchema, AuthMethodsResponseSchema, EmailStartResponseSchema } from '@ft/api-contract';
import { RATE_LIMITS } from '../src/auth/policy';
import { MIN_SCREEN_KEY_LENGTH, parseScreenCodeEmails } from '../src/auth/screen-codes';
import { createEmailSender } from '../src/email';
import type { Env } from '../src/env';
import { ApiError } from '../src/http/errors';
import { call, fetchWithEnv, randomIp, sentEmails, sessionCookieOf, uniqueEmail } from './helpers';

const KEY = 'tester-key-0123456789';
const PUBLIC_ORIGIN = 'https://family-tree-staging.someone.workers.dev';

type Overrides = Partial<Record<keyof Env, string>>;

function screenEnv(emails: string[], extra: Overrides = {}): Overrides {
  return { EMAIL_MODE: 'screen', SCREEN_CODE_EMAILS: emails.join(', '), SCREEN_CODE_KEY: KEY, ...extra };
}

async function start(overrides: Overrides, body: unknown, opts: { origin?: string; ip?: string } = {}) {
  const origin = opts.origin ?? env.APP_ORIGIN;
  const res = await fetchWithEnv(overrides, `${origin}/auth/email/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
    ip: opts.ip,
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

async function methods(overrides: Overrides, origin = 'http://localhost:8787') {
  const res = await fetchWithEnv(overrides, `${origin}/auth/methods`);
  expect(res.status).toBe(200);
  return AuthMethodsResponseSchema.parse(await res.json());
}

async function pendingCode(email: string): Promise<boolean> {
  return (await env.DB.prepare('SELECT 1 AS x FROM email_codes WHERE email = ?').bind(email).first()) !== null;
}

function expectError(r: { status: number; json: unknown }, code: keyof typeof API_ERROR_STATUS): string {
  expect(r.status).toBe(API_ERROR_STATUS[code]);
  const body = ApiErrorBodySchema.parse(r.json);
  expect(body.error.code).toBe(code);
  return body.error.message;
}

describe('test sign-in (EMAIL_MODE "screen")', () => {
  it('returns the code for an allowlisted address with the right key, and the code signs in', async () => {
    const email = uniqueEmail('tester');
    const r = await start(screenEnv([email]), { email, testKey: KEY });
    expect(r.status).toBe(200);
    const body = EmailStartResponseSchema.parse(r.json);
    expect(body.testCode).toMatch(/^\d{6}$/);
    expect(await sentEmails(email)).toEqual([]);

    // Verifying does not depend on the mode: the code was issued exactly as an emailed one.
    const verify = await call('authEmailVerify', { body: { email, code: body.testCode! } });
    expect(verify.ok().user.email).toBe(email);
    expect(sessionCookieOf(verify.headers)).not.toBeNull();
  });

  it('works on a public host (that is what it is for)', async () => {
    const email = uniqueEmail('tester');
    const r = await start(screenEnv([email], { APP_ORIGIN: PUBLIC_ORIGIN }), { email, testKey: KEY }, { origin: PUBLIC_ORIGIN });
    expect(r.status).toBe(200);
    expect(EmailStartResponseSchema.parse(r.json).testCode).toMatch(/^\d{6}$/);
    expect((await methods(screenEnv([email], { APP_ORIGIN: PUBLIC_ORIGIN }), PUBLIC_ORIGIN)).testCodes).toBe(true);
  });

  it('matches the allowlist case-insensitively, after trimming, with commas or whitespace between entries', async () => {
    const email = uniqueEmail('tester');
    const list = `  other@example.com,\n ${email.toUpperCase()}\tthird@example.com ,, `;
    const r = await start({ EMAIL_MODE: 'screen', SCREEN_CODE_EMAILS: list, SCREEN_CODE_KEY: KEY }, { email: ` ${email.replace(/^./, (c) => c.toUpperCase())} `, testKey: KEY });
    expect(r.status).toBe(200);
    expect(EmailStartResponseSchema.parse(r.json).testCode).toMatch(/^\d{6}$/);
    expect(parseScreenCodeEmails(list)).toEqual(new Set(['other@example.com', email, 'third@example.com']));
    expect(parseScreenCodeEmails('not-an-address, ok@example.com')).toEqual(new Set(['ok@example.com']));
  });

  it('refuses a wrong or missing key, and an address not on the list, with the same answer and no code issued', async () => {
    const invited = uniqueEmail('tester');
    const outsider = uniqueEmail('outsider');
    const conf = screenEnv([invited]);
    const messages = new Set<string>();
    for (const [email, testKey] of [
      [invited, 'wrong-key-0123456789'],
      [invited, undefined],
      [invited, KEY.slice(0, -1)],
      [invited, `${KEY}x`],
      [outsider, KEY],
    ] as const) {
      const r = await start(conf, testKey === undefined ? { email } : { email, testKey });
      messages.add(expectError(r, 'forbidden'));
      expect(JSON.stringify(r.json)).not.toMatch(/\d{6}/);
    }
    expect([...messages]).toEqual([expect.stringMatching(/invited testers/)]);
    expect(await pendingCode(invited)).toBe(false);
    expect(await pendingCode(outsider)).toBe(false);
  });

  it('applies the sign-in rate limits before the key check', async () => {
    const email = uniqueEmail('tester');
    const conf = screenEnv([email]);
    for (let i = 0; i < RATE_LIMITS.startPerEmail.limit; i++) expectError(await start(conf, { email, testKey: 'wrong-key-0123456789' }), 'forbidden');
    expectError(await start(conf, { email, testKey: KEY }), 'rate-limited');
    expect(await pendingCode(email)).toBe(false);
  });

  it('is unavailable without a long enough key or a non-empty allowlist', async () => {
    const email = uniqueEmail('tester');
    const short = 'k'.repeat(MIN_SCREEN_KEY_LENGTH - 1);
    for (const conf of [
      { EMAIL_MODE: 'screen', SCREEN_CODE_EMAILS: email, SCREEN_CODE_KEY: short },
      { EMAIL_MODE: 'screen', SCREEN_CODE_EMAILS: email },
      { EMAIL_MODE: 'screen', SCREEN_CODE_EMAILS: ' , ', SCREEN_CODE_KEY: KEY },
      { EMAIL_MODE: 'screen', SCREEN_CODE_KEY: KEY },
    ]) {
      expectError(await start(conf, { email, testKey: conf.SCREEN_CODE_KEY ?? KEY }, { ip: randomIp() }), 'unavailable');
      expect((await methods(conf)).testCodes).toBe(false);
    }
    expect(await pendingCode(email)).toBe(false);
  });

  it('never returns a code in any other mode, even with the key', async () => {
    const email = uniqueEmail('tester');
    const r = await start({ EMAIL_MODE: 'test', SCREEN_CODE_EMAILS: email, SCREEN_CODE_KEY: KEY }, { email, testKey: KEY });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect(await sentEmails(email)).toHaveLength(1);
  });

  it('sends no other email in screen mode (it has no email provider)', async () => {
    // A removal request would email the tree's admins; screen mode delivers nothing.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const sender = createEmailSender({ EMAIL_MODE: 'screen', DB: env.DB }, 'http://localhost:8787/');
      await expect(sender.send({ to: uniqueEmail(), subject: 's', text: 't' })).rejects.toThrow(ApiError);
    } finally {
      err.mockRestore();
    }
  });
});

describe('GET /auth/methods', () => {
  it('offers email codes in local log/test mode on a loopback host only', async () => {
    expect((await call('authMethods')).ok()).toEqual({ email: true, testCodes: false, google: false });
    expect(await methods({ EMAIL_MODE: 'log' })).toEqual({ email: true, testCodes: false, google: false });
    expect(await methods({ EMAIL_MODE: 'test', APP_ORIGIN: PUBLIC_ORIGIN }, PUBLIC_ORIGIN)).toEqual({ email: false, testCodes: false, google: false });
    expect(await methods({ EMAIL_MODE: 'unconfigured' })).toEqual({ email: false, testCodes: false, google: false });
  });

  it('offers test codes when screen mode is configured', async () => {
    expect(await methods(screenEnv([uniqueEmail()]))).toEqual({ email: false, testCodes: true, google: false });
  });

  it('offers Google when both the client id and secret are set', async () => {
    expect((await methods({ GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret' })).google).toBe(true);
    expect((await methods({ GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com' })).google).toBe(false);
    expect((await methods({ GOOGLE_CLIENT_SECRET: 'secret' })).google).toBe(false);
    expect((await methods({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: 'secret' })).google).toBe(false);
    expect((await methods({ GOOGLE_CLIENT_ID: ' ', GOOGLE_CLIENT_SECRET: ' ' })).google).toBe(false);
  });
});
