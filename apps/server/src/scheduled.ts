/**
 * The Worker's cron trigger (wrangler.jsonc `triggers.crons`): sweeps the D1
 * accounts database of rows nobody needs any more.
 *
 * - sessions past their sliding expiry or SESSION_MAX_AGE_MS after sign-in
 *   (they no longer authenticate; their sync sockets are closed by each
 *   tree's alarm, which checks socket sessions in D1);
 * - sign-in codes past their expiry (they hold an email address);
 * - rate-limit counters whose window ended more than RATE_LIMIT_RETENTION_MS
 *   ago (the longest window: such a row would restart on its next hit anyway);
 * - invites that expired, or were revoked, more than INVITE_RETENTION_MS ago
 *   (until then the landing page can still say "expired" rather than "not found");
 * - messages to a tree's admins older than ADMIN_MESSAGE_RETENTION_MS.
 *
 * Each table is swept in batches of at most `batch` rows, at most
 * `maxBatches` per run, so a run stays short; whatever is left waits for the
 * next run. A failing table is logged and the others are still swept. Per-tree
 * work (backups, media cleanup, history pruning) runs on each TreeDO's alarm.
 */
import { RATE_LIMITS, SESSION_MAX_AGE_MS } from './auth/policy';
import type { Env } from './env';

const DAY = 24 * 3600_000;

/** Rows deleted per statement. */
export const SWEEP_BATCH = 500;
/** Statements per table per run (so at most SWEEP_BATCH × SWEEP_MAX_BATCHES rows a table). */
export const SWEEP_MAX_BATCHES = 20;
/** How long an expired or revoked invite is kept. */
export const INVITE_RETENTION_MS = 30 * DAY;
/** How long a message nobody marked done is kept. */
export const ADMIN_MESSAGE_RETENTION_MS = 180 * DAY;
/** Rate-limit rows are stale once the longest window has passed. */
export const RATE_LIMIT_RETENTION_MS = Math.max(...Object.values(RATE_LIMITS).map((r) => r.windowMs));

export interface SweepResult {
  sessions: number;
  emailCodes: number;
  rateLimits: number;
  invites: number;
  adminMessages: number;
  /** False when some table still had rows to sweep at the end of its budget. */
  complete: boolean;
  /** Tables whose sweep failed. */
  failed: string[];
}

interface Sweep {
  table: string;
  key: keyof Omit<SweepResult, 'complete' | 'failed'>;
  /** DELETE … WHERE <key> IN (SELECT <key> … LIMIT ?n): bound with the values, then the batch size. */
  sql: string;
  binds: unknown[];
}

function sweeps(now: number): Sweep[] {
  const del = (table: string, key: string, where: string) => `DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} WHERE ${where} LIMIT ?)`;
  return [
    // Two statements so each can use its index (sessions_expires, sessions_created).
    { table: 'sessions', key: 'sessions', sql: del('sessions', 'id', 'expires_at <= ?'), binds: [now] },
    { table: 'sessions', key: 'sessions', sql: del('sessions', 'id', 'created_at <= ?'), binds: [now - SESSION_MAX_AGE_MS] },
    { table: 'email_codes', key: 'emailCodes', sql: del('email_codes', 'email', 'expires_at <= ?'), binds: [now] },
    { table: 'rate_limits', key: 'rateLimits', sql: del('rate_limits', 'key', 'window_start < ?'), binds: [now - RATE_LIMIT_RETENTION_MS] },
    { table: 'invites', key: 'invites', sql: del('invites', 'code_hash', 'expires_at <= ?'), binds: [now - INVITE_RETENTION_MS] },
    { table: 'invites', key: 'invites', sql: del('invites', 'code_hash', 'revoked_at <= ?'), binds: [now - INVITE_RETENTION_MS] },
    { table: 'admin_messages', key: 'adminMessages', sql: del('admin_messages', 'id', 'created_at <= ?'), binds: [now - ADMIN_MESSAGE_RETENTION_MS] },
  ];
}

/** One sweep run over the accounts database at `now`. */
export async function sweepAccounts(db: D1Database, now: number, opts: { batch?: number; maxBatches?: number } = {}): Promise<SweepResult> {
  const batch = opts.batch ?? SWEEP_BATCH;
  const maxBatches = opts.maxBatches ?? SWEEP_MAX_BATCHES;
  const result: SweepResult = { sessions: 0, emailCodes: 0, rateLimits: 0, invites: 0, adminMessages: 0, complete: true, failed: [] };
  for (const s of sweeps(now)) {
    try {
      let done = false;
      for (let i = 0; i < maxBatches; i++) {
        const r = await db.prepare(s.sql).bind(...s.binds, batch).run();
        const n = r.meta.changes ?? 0;
        result[s.key] += n;
        if (n < batch) {
          done = true;
          break;
        }
      }
      if (!done) result.complete = false;
    } catch (err) {
      console.error(`[cleanup] sweeping ${s.table} failed:`, err);
      if (!result.failed.includes(s.table)) result.failed.push(s.table);
      result.complete = false;
    }
  }
  return result;
}

/** The scheduled handler: one sweep, audited (counts only). */
export async function runScheduled(env: Env, now: number): Promise<SweepResult> {
  const r = await sweepAccounts(env.DB, now);
  const total = r.sessions + r.emailCodes + r.rateLimits + r.invites + r.adminMessages;
  if (total > 0 || r.failed.length > 0) {
    try {
      await env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, NULL, NULL, 'cleanup.swept', ?)").bind(now, JSON.stringify(r)).run();
    } catch (err) {
      console.error('[cleanup] could not audit the sweep:', err);
    }
  }
  if (!r.complete) console.warn('[cleanup] the sweep stopped at its budget or a failure; the next run continues');
  return r;
}
