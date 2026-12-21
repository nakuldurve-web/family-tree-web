/**
 * The Worker's cron trigger (scheduled handler): sweeps of D1 rows nobody
 * needs any more - expired sessions (past their sliding or absolute lifetime),
 * expired sign-in codes, rate-limit counters whose window has passed, and
 * invites expired or revoked long enough ago - in bounded batches. Live rows
 * stay. All data is fictional.
 */
import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { SESSION_MAX_AGE_MS } from '../src/auth/policy';
import { INVITE_RETENTION_MS, RATE_LIMIT_RETENTION_MS, sweepAccounts, SWEEP_BATCH } from '../src/scheduled';
import { call, freezeTime, restoreTime, signIn, uniqueEmail } from './helpers';
import { parseJsonc } from './jsonc';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

async function runCron(at: number): Promise<void> {
  const controller = createScheduledController({ scheduledTime: new Date(at), cron: '23 * * * *' });
  const ctx = createExecutionContext();
  await worker.scheduled(controller, env, ctx);
  await waitOnExecutionContext(ctx);
}

async function count(sql: string, ...binds: unknown[]): Promise<number> {
  return (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;
}

describe('scheduled cleanup', () => {
  it('is wired as a cron trigger in wrangler.jsonc', () => {
    const files = import.meta.glob('../wrangler.jsonc', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const config = parseJsonc(files['../wrangler.jsonc'] ?? '') as { triggers?: { crons?: string[] }; env?: Record<string, { triggers?: unknown }> };
    expect(config.triggers?.crons?.length).toBeGreaterThan(0);
    // Environments inherit triggers; none overrides them with an empty list.
    for (const e of Object.values(config.env ?? {})) expect(e.triggers).toBeUndefined();
    expect(typeof worker.scheduled).toBe('function');
  });

  it('deletes expired sessions and codes, stale counters and long-dead invites, and keeps live ones', async () => {
    const now = freezeTime(Date.UTC(2029, 2, 1, 12));
    const owner = await signIn();
    const userId = owner.user.id;
    const tree = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, 'Fictional sweep', ?, 'free', 'active', ?)").bind(tree, userId, now).run();
    const ins = (id: string, created: number, expires: number) =>
      env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind(id, userId, created, expires, created);
    const invite = (hash: string, expires: number, revoked: number | null) =>
      env.DB.prepare("INSERT INTO invites (code_hash, id, tree_id, role, created_by, expires_at, max_uses, uses, created_at, revoked_at) VALUES (?, ?, ?, 'viewer', ?, ?, 1, 0, ?, ?)").bind(
        hash,
        `inv-${hash}`,
        tree,
        userId,
        expires,
        now - 100 * DAY,
        revoked,
      );
    const codes = [uniqueEmail(), uniqueEmail()];
    await env.DB.batch([
      ins('s-expired', now - 40 * DAY, now - 1),
      ins('s-too-old', now - SESSION_MAX_AGE_MS - 1, now + 5 * DAY),
      ins('s-live', now - DAY, now + 29 * DAY),
      env.DB.prepare('INSERT INTO email_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)').bind(codes[0], 'x', now - 1, now - 11 * 60_000),
      env.DB.prepare('INSERT INTO email_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)').bind(codes[1], 'y', now + 60_000, now),
      env.DB.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 3)').bind('test-stale', now - RATE_LIMIT_RETENTION_MS - 1),
      env.DB.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 3)').bind('test-live', now - 60_000),
      invite('i-long-expired', now - INVITE_RETENTION_MS - 1, null),
      invite('i-recently-expired', now - DAY, null),
      invite('i-long-revoked', now + 10 * DAY, now - INVITE_RETENTION_MS - 1),
      invite('i-recently-revoked', now + 10 * DAY, now - DAY),
      invite('i-live', now + 10 * DAY, null),
    ]);

    await runCron(now);

    const sessions = await env.DB.prepare("SELECT id FROM sessions WHERE id LIKE 's-%' ORDER BY id").all<{ id: string }>();
    expect(sessions.results.map((r) => r.id)).toEqual(['s-live']);
    expect(await count('SELECT count(*) AS n FROM email_codes WHERE email = ?', codes[0])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM email_codes WHERE email = ?', codes[1])).toBe(1);
    expect(await count("SELECT count(*) AS n FROM rate_limits WHERE key = 'test-stale'")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM rate_limits WHERE key = 'test-live'")).toBe(1);
    const invites = await env.DB.prepare('SELECT code_hash FROM invites WHERE tree_id = ? ORDER BY code_hash').bind(tree).all<{ code_hash: string }>();
    expect(invites.results.map((r) => r.code_hash)).toEqual(['i-live', 'i-recently-expired', 'i-recently-revoked']);
    // The real sessions of the signed-in user are untouched.
    (await call('me', { auth: owner.web })).ok();
    const audit = await env.DB.prepare("SELECT detail_json FROM audit_log WHERE action = 'cleanup.swept' ORDER BY id DESC LIMIT 1").first<{ detail_json: string }>();
    expect(JSON.parse(audit?.detail_json ?? '{}')).toMatchObject({ sessions: 2, emailCodes: expect.any(Number) as number, rateLimits: expect.any(Number) as number, invites: 2 });
  });

  it('works in bounded batches, so one run never deletes more than its budget', async () => {
    const now = freezeTime(Date.UTC(2029, 4, 1, 12));
    // Leftovers of earlier tests are swept first so only this test's rows are counted.
    await sweepAccounts(env.DB, now, { batch: SWEEP_BATCH, maxBatches: 1000 });
    const rows = Array.from({ length: 25 }, (_, i) => env.DB.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)').bind(`bulk-${i}`, now - 2 * RATE_LIMIT_RETENTION_MS));
    await env.DB.batch(rows);
    const first = await sweepAccounts(env.DB, now, { batch: 10, maxBatches: 2 });
    expect(first.rateLimits).toBe(20);
    expect(first.complete).toBe(false);
    expect(await count("SELECT count(*) AS n FROM rate_limits WHERE key LIKE 'bulk-%'")).toBe(5);
    const second = await sweepAccounts(env.DB, now, { batch: 10, maxBatches: 2 });
    expect(second.rateLimits).toBe(5);
    expect(second.complete).toBe(true);
    expect(await count("SELECT count(*) AS n FROM rate_limits WHERE key LIKE 'bulk-%'")).toBe(0);
  });

  it('a failing table does not stop the others, and the run reports it', async () => {
    const now = freezeTime(Date.UTC(2029, 5, 1, 12));
    const email = uniqueEmail();
    await env.DB.prepare('INSERT INTO email_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)').bind(email, 'z', now - 1, now - 1000).run();
    const broken = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('FROM sessions')) throw new Error('simulated D1 failure');
            return target.prepare(sql);
          };
        }
        const v: unknown = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const r = await sweepAccounts(broken, now);
    expect(r.failed).toContain('sessions');
    expect(await count('SELECT count(*) AS n FROM email_codes WHERE email = ?', email)).toBe(0);
  });
});
