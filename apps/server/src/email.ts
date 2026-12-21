/**
 * Outgoing email, behind the EmailSender interface. EMAIL_MODE (a Worker
 * variable, never anything a request can influence) picks the sender:
 *
 * - 'log': prints each message to the console (local development).
 * - 'test': records each message in the D1 table TEST_OUTBOX_TABLE, which is
 *   created on first use and is not part of the schema (tests read codes from it).
 * - 'screen': test sign-in (src/auth/screen-codes.ts). Sign-in codes are shown
 *   on the page to invited testers instead of being emailed; any other email
 *   fails closed like an unconfigured provider.
 * - anything else: a provider that is not implemented yet; sending fails with
 *   'unavailable' (fail closed: no code is ever shown or stored in the clear).
 *
 * Both dev modes run only when the request arrived on a loopback host
 * (localhost, 127.0.0.0/8, [::1]); on any other host they fail closed as
 * well, so a deployment that forgets to set EMAIL_MODE never leaks codes into
 * logs or storage.
 *
 * Plugging in a real provider (e.g. Cloudflare Email Service, Resend, Postmark):
 * 1. implement EmailSender, e.g. `class ResendSender { constructor(private apiKey: string) {}
 *    async send(m) { const r = await fetch('https://api.resend.com/emails', { method: 'POST',
 *    headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
 *    body: JSON.stringify({ from, to: m.to, subject: m.subject, text: m.text }) });
 *    if (!r.ok) throw new ApiError('unavailable', 'email delivery failed'); } }`;
 * 2. add its key to Env and set it with `wrangler secret put` (never in vars);
 * 3. add a case for its EMAIL_MODE value (e.g. 'resend') in createEmailSender;
 * 4. set EMAIL_MODE to that value in the deployed environment's vars.
 * A sender must throw (ideally ApiError 'unavailable') when delivery fails, and
 * must not log message bodies: they contain sign-in codes.
 */
import type { Env } from './env';
import { CODE_TTL_MS } from './auth/policy';
import { ApiError } from './http/errors';

export interface EmailMessage {
  to: string;
  subject: string;
  /** Plain-text body. */
  text: string;
}

export interface EmailSender {
  /** The mode this sender implements ('log', 'test', or the provider's name). */
  readonly mode: string;
  send(message: EmailMessage): Promise<void>;
}

/** D1 table of the 'test' sender. */
export const TEST_OUTBOX_TABLE = 'test_email_outbox';

/** True for hosts that can only be reached from the same machine. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

class LogSender implements EmailSender {
  readonly mode = 'log';
  async send(m: EmailMessage): Promise<void> {
    console.log(`[email:log] to: ${m.to}\nsubject: ${m.subject}\n\n${m.text}`);
  }
}

class TestOutboxSender implements EmailSender {
  readonly mode = 'test';
  constructor(private readonly db: D1Database) {}
  async send(m: EmailMessage): Promise<void> {
    await this.db
      .prepare(`CREATE TABLE IF NOT EXISTS ${TEST_OUTBOX_TABLE} (id INTEGER PRIMARY KEY, to_email TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER NOT NULL)`)
      .run();
    await this.db.prepare(`INSERT INTO ${TEST_OUTBOX_TABLE} (to_email, subject, text, sent_at) VALUES (?, ?, ?, ?)`).bind(m.to, m.subject, m.text, Date.now()).run();
  }
}

class UnavailableSender implements EmailSender {
  constructor(
    readonly mode: string,
    private readonly reason: string,
  ) {}
  async send(): Promise<void> {
    console.error(`[email] not sent: ${this.reason}`);
    throw new ApiError('unavailable', 'email delivery is not available, try again later');
  }
}

/** The sender for this deployment and request (see the module comment). */
export function createEmailSender(env: Pick<Env, 'EMAIL_MODE' | 'DB'>, requestUrl: string): EmailSender {
  const mode = env.EMAIL_MODE;
  if (mode === 'log' || mode === 'test') {
    const host = new URL(requestUrl).hostname;
    if (!isLoopbackHost(host)) return new UnavailableSender(mode, `EMAIL_MODE "${mode}" is for local development and is refused on a public host`);
    return mode === 'log' ? new LogSender() : new TestOutboxSender(env.DB);
  }
  if (mode === 'screen') return new UnavailableSender(mode, 'EMAIL_MODE "screen" (test sign-in) delivers no email');
  return new UnavailableSender(String(mode), `no email provider is implemented for EMAIL_MODE "${String(mode)}"`);
}

/**
 * True when sign-in codes can actually be emailed for this deployment and request
 * (a provider is configured, or 'log'/'test' on a loopback host): what GET
 * /auth/methods reports as `email`.
 */
export function emailDeliveryAvailable(env: Pick<Env, 'EMAIL_MODE' | 'DB'>, requestUrl: string): boolean {
  return !(createEmailSender(env, requestUrl) instanceof UnavailableSender);
}

/**
 * The sign-in email. It is the same for new and existing accounts (no account
 * lookup happens before it is sent), so it reveals nothing about the address.
 */
export function signInCodeEmail(code: string): { subject: string; text: string } {
  const minutes = Math.round(CODE_TTL_MS / 60_000);
  return {
    subject: `Your sign-in code is ${code}`,
    text: [
      `Your sign-in code is ${code}`,
      '',
      `Enter it in the app to sign in. It expires in ${minutes} minutes and works once.`,
      'If you did not ask for this code, you can ignore this email: nobody can sign in without it.',
    ].join('\n'),
  };
}
