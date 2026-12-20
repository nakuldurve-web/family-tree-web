/**
 * Fixed-window rate limits on D1 counters. Each (rule, subject) pair is one row
 * keyed by "<rule>:<HMAC of the subject>" (no plain emails or IPs in storage);
 * an atomic upsert counts the request and restarts the window in place when it
 * has passed. Stale rows are harmless (the next hit restarts them) and can be
 * swept with `DELETE FROM rate_limits WHERE window_start < ?`.
 */
import { ApiError } from '../http/errors';
import { hmacSha256Hex } from './crypto';
import type { RateRule } from './policy';

export interface RateHit {
  rule: RateRule;
  /** What is being limited: a normalised email, an ipBucket() … */
  subject: string;
}

const UPSERT = `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
ON CONFLICT (key) DO UPDATE SET
  count = CASE WHEN excluded.window_start > rate_limits.window_start THEN 1 ELSE rate_limits.count + 1 END,
  window_start = max(rate_limits.window_start, excluded.window_start)
RETURNING count, window_start`;

/**
 * Counts one request against every rule (in one transaction) and throws
 * 'rate-limited' with Retry-After (seconds) when any of them is over its limit.
 */
export async function enforceRateLimits(db: D1Database, secret: string, hits: readonly RateHit[], now: number): Promise<void> {
  if (hits.length === 0) return;
  const statements = await Promise.all(
    hits.map(async ({ rule, subject }) => {
      const key = `${rule.name}:${await hmacSha256Hex(secret, `rate|${rule.name}|${subject}`)}`;
      const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
      return db.prepare(UPSERT).bind(key, windowStart);
    }),
  );
  const results = await db.batch<{ count: number; window_start: number }>(statements);
  let retryAfter = 0;
  results.forEach((r, i) => {
    const row = r.results[0];
    const rule = (hits[i] as RateHit).rule;
    if (row && row.count > rule.limit) retryAfter = Math.max(retryAfter, Math.ceil((row.window_start + rule.windowMs - now) / 1000));
  });
  if (retryAfter > 0) {
    throw new ApiError('rate-limited', 'too many requests, try again later', { headers: { 'Retry-After': String(Math.max(1, retryAfter)) } });
  }
}

function ipv4(s: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts.join('.') : null;
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function ipv6Groups(s: string): number[] | null {
  let addr = s.toLowerCase();
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  // An embedded IPv4 tail ("::ffff:203.0.113.7") becomes two groups.
  const lastColon = addr.lastIndexOf(':');
  const tail = addr.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4(tail);
    if (!v4) return null;
    const [a, b, c, d] = v4.split('.').map(Number) as [number, number, number, number];
    addr = `${addr.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parse = (h: string | undefined) => (h ? h.split(':') : []);
  const left = parse(halves[0]);
  const right = parse(halves[1]);
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/**
 * The client bucket for per-IP limits: an IPv4 address as is, an IPv6 address
 * by its /64 (one subscriber's prefix: addresses inside it are free to rotate),
 * IPv4-mapped IPv6 as IPv4, and "unknown" when there is no usable address.
 */
export function ipBucket(ip: string): string {
  const s = ip.trim();
  if (!s) return 'unknown';
  const v4 = ipv4(s);
  if (v4) return v4;
  if (!s.includes(':')) return 'unknown';
  const g = ipv6Groups(s);
  if (!g) return 'unknown';
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const hi = g[6] as number;
    const lo = g[7] as number;
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(':')}::/64`;
}
