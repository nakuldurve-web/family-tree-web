/**
 * Test sign-in (EMAIL_MODE 'screen'): for trying a deployment that has no email
 * provider (e.g. a free `*.workers.dev` staging Worker). authEmailStart issues
 * the sign-in code exactly as usual, but returns it in the response
 * (`testCode`) instead of emailing it, and only when the address is on the
 * SCREEN_CODE_EMAILS allowlist AND the request carries the testers' shared key
 * SCREEN_CODE_KEY (`testKey`). Both are secrets, never committed.
 *
 * WARNING: anyone holding the key can sign in as ANY allowlisted address
 * without access to its mailbox. This is for private testing among people who
 * trust each other, never for real users: switch to an email provider (or Google
 * sign-in) before inviting anyone else, and rotate the key if it leaks.
 *
 * Unlike 'log' and 'test' it works on public hosts (that is its purpose), and
 * locally too.
 */
import { EmailSchema } from '@ft/api-contract';
import type { Env } from '../env';
import { timingSafeEqual } from './crypto';

export const SCREEN_MODE = 'screen';
/** Shortest SCREEN_CODE_KEY accepted; a shorter key leaves test sign-in unavailable. */
export const MIN_SCREEN_KEY_LENGTH = 12;

export interface ScreenCodeConfig {
  /** Normalised (trimmed, lower-case) addresses. */
  emails: ReadonlySet<string>;
  key: string;
}

/** The allowlist: entries separated by commas or whitespace, normalised like every address; invalid entries are dropped. */
export function parseScreenCodeEmails(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const entry of (raw ?? '').split(/[\s,]+/)) {
    if (!entry) continue;
    const r = EmailSchema.safeParse(entry);
    if (r.success) out.add(r.data);
  }
  return out;
}

/** Test sign-in's configuration, or null when EMAIL_MODE is not 'screen' or it is incomplete. */
export function screenCodeConfig(env: Pick<Env, 'EMAIL_MODE' | 'SCREEN_CODE_EMAILS' | 'SCREEN_CODE_KEY'>): ScreenCodeConfig | null {
  if (env.EMAIL_MODE !== SCREEN_MODE) return null;
  const key = typeof env.SCREEN_CODE_KEY === 'string' ? env.SCREEN_CODE_KEY.trim() : '';
  if (key.length < MIN_SCREEN_KEY_LENGTH) return null;
  const emails = parseScreenCodeEmails(env.SCREEN_CODE_EMAILS);
  if (emails.size === 0) return null;
  return { emails, key };
}

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/**
 * True when `email` (already normalised) may get a code on screen with `testKey`.
 * The key is compared in constant time (as SHA-256 digests, so not even its length leaks).
 */
export async function screenCodeAllowed(config: ScreenCodeConfig, email: string, testKey: string | undefined): Promise<boolean> {
  const keyOk = timingSafeEqual(await digest((testKey ?? '').trim()), await digest(config.key));
  return keyOk && testKey !== undefined && config.emails.has(email);
}
