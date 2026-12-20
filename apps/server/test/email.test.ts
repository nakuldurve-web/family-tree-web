/**
 * Email delivery modes: 'log' (dev console), 'test' (D1 outbox for tests) and
 * anything else (a provider that is not configured yet: fails closed).
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { createEmailSender, isLoopbackHost, signInCodeEmail, TEST_OUTBOX_TABLE } from '../src/email';
import { ApiError } from '../src/http/errors';
import { call, sentEmails, uniqueEmail } from './helpers';

const LOCAL = 'http://localhost:8787/auth/email/start';
const PUBLIC = 'https://family.example/auth/email/start';

async function expectUnavailable(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).code).toBe('unavailable');
}

describe('email senders', () => {
  it("'test' records messages in a test-only table", async () => {
    const to = uniqueEmail();
    const sender = createEmailSender({ EMAIL_MODE: 'test', DB: env.DB }, LOCAL);
    await sender.send({ to, subject: 'Subject', text: 'Body 123456' });
    expect(await sentEmails(to)).toEqual([{ to_email: to, subject: 'Subject', text: 'Body 123456', sent_at: expect.any(Number) }]);
  });

  it("'log' prints the message to the console and stores nothing", async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const to = uniqueEmail();
      const sender = createEmailSender({ EMAIL_MODE: 'log', DB: env.DB }, LOCAL);
      await sender.send({ to, subject: 'Your code', text: 'Code 654321' });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]?.join(' '))).toContain('654321');
      expect(await sentEmails(to)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('the dev modes refuse to run on a public host', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const mode of ['log', 'test']) {
        const to = uniqueEmail();
        await expectUnavailable(createEmailSender({ EMAIL_MODE: mode, DB: env.DB }, PUBLIC).send({ to, subject: 's', text: 'Code 111111' }));
        expect(await sentEmails(to)).toEqual([]);
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      err.mockRestore();
    }
  });

  it('any other mode is a provider that is not configured: it fails closed', async () => {
    for (const mode of ['', 'TEST', 'resend', 'smtp', 'log ']) {
      await expectUnavailable(createEmailSender({ EMAIL_MODE: mode, DB: env.DB }, LOCAL).send({ to: uniqueEmail(), subject: 's', text: 't' }));
    }
  });

  it('recognises loopback hosts only', () => {
    for (const h of ['localhost', '127.0.0.1', '127.1.2.3', '[::1]', 'app.localhost']) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ['family.example', 'localhost.example.com', '10.0.0.1', '128.0.0.1', '[::2]', 'evil-localhost']) expect(isLoopbackHost(h), h).toBe(false);
  });

  it('the test outbox is not part of the schema; it appears only when the test mode sends', () => {
    const sql = env.TEST_MIGRATIONS.flatMap((m) => m.queries).join('\n');
    expect(sql).not.toContain(TEST_OUTBOX_TABLE);
    expect(sql).toContain('CREATE TABLE users');
  });
});

describe('sign-in email', () => {
  it('carries the code and its lifetime, and nothing about the account', () => {
    const m = signInCodeEmail('042137');
    expect(m.subject).toContain('042137');
    expect(m.text).toContain('042137');
    expect(m.text).toMatch(/10 minutes/);
  });

  it('start fails closed (503) when email cannot be delivered, and sends nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const email = uniqueEmail();
      // A public host: the configured 'test' mode refuses to run there, whatever the request says.
      const r = await call('authEmailStart', { body: { email }, base: 'https://family.example', origin: 'https://family.example', headers: { 'X-Email-Mode': 'test' } });
      r.error('unavailable');
      expect(await sentEmails(email)).toEqual([]);
    } finally {
      err.mockRestore();
    }
  });
});
