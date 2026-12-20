/**
 * One-time sign-in codes: CODE_DIGITS random digits, stored only as
 * HMAC-SHA256(SESSION_SECRET, "<email>|<code>"), valid CODE_TTL_MS, at most
 * CODE_MAX_ATTEMPTS verify attempts each; a new code replaces the old one.
 */
import { hexToBytes, hmacSha256, randomDigits, timingSafeEqual, toHex } from './crypto';
import { CODE_DIGITS, CODE_MAX_ATTEMPTS, CODE_TTL_MS } from './policy';

async function codeMac(secret: string, email: string, code: string): Promise<Uint8Array> {
  return hmacSha256(secret, `${email}|${code}`);
}

/** Creates (or replaces) the code for `email` and returns it, for sending. */
export async function issueCode(db: D1Database, secret: string, email: string, now: number): Promise<string> {
  const code = randomDigits(CODE_DIGITS);
  const hash = toHex(await codeMac(secret, email, code));
  await db.batch([
    // Expired codes of any address go (they hold an email address).
    db.prepare('DELETE FROM email_codes WHERE expires_at <= ?').bind(now),
    db
      .prepare(
        `INSERT INTO email_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)
         ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, created_at = excluded.created_at`,
      )
      .bind(email, hash, now + CODE_TTL_MS, now),
  ]);
  return code;
}

/**
 * Checks a code and consumes it on success. Every attempt is counted first
 * (atomically), so concurrent guesses cannot exceed the attempt limit; the
 * comparison is constant-time; deleting the row on success makes the code
 * single-use even under concurrent verifies.
 */
export async function consumeCode(db: D1Database, secret: string, email: string, code: string, now: number): Promise<boolean> {
  const row = await db
    .prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE email = ? AND expires_at > ? AND attempts < ? RETURNING code_hash')
    .bind(email, now, CODE_MAX_ATTEMPTS)
    .first<{ code_hash: string }>();
  // Compute the MAC either way, so a missing code costs the same as a wrong one.
  const actual = await codeMac(secret, email, code);
  if (!row) return false;
  if (!timingSafeEqual(hexToBytes(row.code_hash), actual)) return false;
  const consumed = await db.prepare('DELETE FROM email_codes WHERE email = ? AND code_hash = ? RETURNING email').bind(email, row.code_hash).first();
  return consumed !== null;
}
