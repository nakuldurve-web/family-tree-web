/**
 * The D1 accounts schema (migrations/): tables, constraints, and an index for
 * every lookup the server makes.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { uniqueEmail } from './helpers';

const TABLES = [
  'admin_messages',
  'audit_log',
  'consents',
  'email_codes',
  'invites',
  'memberships',
  'rate_limits',
  'removal_requests',
  'sessions',
  'subscriptions',
  'trees',
  'user_identities',
  'users',
];

async function plan(sql: string, ...binds: unknown[]): Promise<string> {
  const r = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...binds)
    .all<{ detail: string }>();
  return r.results.map((x) => x.detail).join(' | ');
}

async function fails(sql: string, ...binds: unknown[]): Promise<boolean> {
  try {
    await env.DB.prepare(sql)
      .bind(...binds)
      .run();
    return false;
  } catch {
    return true;
  }
}

let n = 0;
const id = (p: string) => `${p}-${++n}-${Math.random().toString(36).slice(2, 7)}`;

async function user(email = uniqueEmail()): Promise<string> {
  const uid = id('u');
  await env.DB.prepare('INSERT INTO users (id, email, display_name, locale, created_at) VALUES (?, ?, ?, ?, ?)').bind(uid, email, 'Fictional', 'en', 1).run();
  return uid;
}

describe('accounts schema', () => {
  it('has the tables, all STRICT', async () => {
    const r = await env.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name <> 'test_email_outbox'").all<{ name: string; sql: string }>();
    expect(r.results.map((t) => t.name).sort()).toEqual(TABLES);
    for (const t of r.results) expect(t.sql, t.name).toMatch(/\)\s*STRICT/i);
  });

  it('keeps emails lower-case and unique among live accounts', async () => {
    const email = uniqueEmail();
    await user(email);
    expect(await fails('INSERT INTO users (id, email, display_name, locale, created_at) VALUES (?, ?, ?, ?, ?)', id('u'), email, 'Dup', 'en', 1)).toBe(true);
    expect(await fails('INSERT INTO users (id, email, display_name, locale, created_at) VALUES (?, ?, ?, ?, ?)', id('u'), 'Upper@Example.com', 'X', 'en', 1)).toBe(true);
    expect(await fails('INSERT INTO users (id, email, display_name, locale, created_at) VALUES (?, ?, ?, ?, ?)', id('u'), ' pad@example.com', 'X', 'en', 1)).toBe(true);
    // Once the account is deleted, the address can sign up again.
    await env.DB.prepare('UPDATE users SET deleted_at = 5 WHERE email = ?').bind(email).run();
    await user(email);
  });

  it('checks roles, plans, statuses and counters', async () => {
    const uid = await user();
    const tid = id('t');
    expect(await fails('INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', tid, 'T', uid, 'gold', 'active', 1)).toBe(true);
    expect(await fails('INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', tid, 'T', uid, 'free', 'gone', 1)).toBe(true);
    await env.DB.prepare('INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(tid, 'T', uid, 'free', 'active', 1).run();
    expect(await fails('INSERT INTO memberships (tree_id, user_id, role) VALUES (?, ?, ?)', tid, uid, 'member')).toBe(true);
    await env.DB.prepare('INSERT INTO memberships (tree_id, user_id, role) VALUES (?, ?, ?)').bind(tid, uid, 'owner').run();
    expect(await fails('INSERT INTO memberships (tree_id, user_id, role) VALUES (?, ?, ?)', tid, uid, 'viewer')).toBe(true);
    // Invites never grant ownership, and uses stay within max_uses.
    const invite = 'INSERT INTO invites (code_hash, tree_id, role, created_by, expires_at, max_uses, uses, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
    expect(await fails(invite, id('i'), tid, 'owner', uid, 10, 1, 0, 1)).toBe(true);
    expect(await fails(invite, id('i'), tid, 'viewer', uid, 10, 1, 2, 1)).toBe(true);
    await env.DB.prepare(invite).bind(id('i'), tid, 'viewer', uid, 10, 1, 0, 1).run();
    // STRICT: no text in integer columns.
    expect(await fails('INSERT INTO email_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, ?)', uniqueEmail(), 'h', 'soon', 0, 1)).toBe(true);
    expect(await fails("INSERT INTO audit_log (at, action, detail_json) VALUES (1, 'x', 'not json')")).toBe(true);
  });

  it('keeps mirror writes ordered and repeatable (tombstones, mirror_seq, audit dedupe keys)', async () => {
    const uid = await user();
    const tid = id('t');
    await env.DB.prepare('INSERT INTO trees (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').bind(tid, 'T', uid, 1).run();
    expect(await env.DB.prepare('SELECT mirror_seq, deleted_at FROM trees WHERE id = ?').bind(tid).first()).toEqual({ mirror_seq: 0, deleted_at: null });
    expect(await fails('UPDATE trees SET mirror_seq = -1 WHERE id = ?', tid)).toBe(true);
    await env.DB.prepare('INSERT INTO memberships (tree_id, user_id, role, updated_seq, removed_at) VALUES (?, ?, ?, ?, ?)').bind(tid, uid, 'viewer', 3, 5).run();
    const audit = 'INSERT INTO audit_log (at, tree_id, action, dedupe_key) VALUES (1, ?, ?, ?)';
    await env.DB.prepare(audit).bind(tid, 'member.added', `${tid}:1:0`).run();
    expect(await fails(audit, tid, 'member.added', `${tid}:1:0`)).toBe(true);
    // Rows without a key (written by the Worker) never collide.
    await env.DB.prepare(audit).bind(tid, 'tree.created', null).run();
    await env.DB.prepare(audit).bind(tid, 'tree.created', null).run();
  });

  it('keeps one account per external identity', async () => {
    const uid = await user();
    const ins = 'INSERT INTO user_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)';
    const sub = id('sub');
    await env.DB.prepare(ins).bind('google', sub, uid, 'a@example.com', 1).run();
    expect(await fails(ins, 'google', sub, await user(), null, 1)).toBe(true);
    expect(await fails(ins, 'github', id('sub'), uid, null, 1)).toBe(true);
    expect(await fails(ins, 'google', '', uid, null, 1)).toBe(true);
    expect(await fails(ins, 'google', id('sub'), 'no-such-user', null, 1)).toBe(true);
  });

  it('uses an index for every lookup the server makes', async () => {
    const lookups: [string, string, unknown[]][] = [
      ['users by live email', 'SELECT id FROM users WHERE email = ? AND deleted_at IS NULL', ['a@example.com']],
      ['session with its user', 'SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ? AND u.deleted_at IS NULL', ['x', 1]],
      ['sessions of a user', 'SELECT id FROM sessions WHERE user_id = ?', ['u']],
      ['expired sessions', 'SELECT id FROM sessions WHERE expires_at <= ?', [1]],
      ['code by email', 'SELECT code_hash FROM email_codes WHERE email = ?', ['a@example.com']],
      ['expired codes', 'SELECT email FROM email_codes WHERE expires_at <= ?', [1]],
      ['rate limit by key', 'SELECT count FROM rate_limits WHERE key = ?', ['k']],
      ['stale rate limits', 'SELECT key FROM rate_limits WHERE window_start < ?', [1]],
      ['trees of a user', "SELECT t.id FROM memberships m JOIN trees t ON t.id = m.tree_id WHERE m.user_id = ? AND t.status <> 'deleted'", ['u']],
      ['members of a tree', 'SELECT count(*) FROM memberships WHERE tree_id = ?', ['t']],
      ['live members of a tree', 'SELECT count(*) FROM memberships WHERE tree_id = ? AND removed_at IS NULL', ['t']],
      ['a membership', 'SELECT updated_seq FROM memberships WHERE tree_id = ? AND user_id = ?', ['t', 'u']],
      ['a tree in the directory', 'SELECT status, owner_user_id FROM trees WHERE id = ?', ['t']],
      ['audit row by dedupe key', 'SELECT id FROM audit_log WHERE dedupe_key = ?', ['t:1:0']],
      ['trees owned by a user', 'SELECT id FROM trees WHERE owner_user_id = ?', ['u']],
      ['invites of a tree', 'SELECT code_hash FROM invites WHERE tree_id = ?', ['t']],
      ['consents of a user', 'SELECT * FROM consents WHERE user_id = ? AND purpose = ? ORDER BY at DESC', ['u', 'terms']],
      ['open removal requests', "SELECT id FROM removal_requests WHERE status = 'open' ORDER BY created_at", []],
      ['removal requests of a tree', 'SELECT id FROM removal_requests WHERE tree_id = ?', ['t']],
      ['audit log of a tree', 'SELECT id FROM audit_log WHERE tree_id = ? ORDER BY at DESC', ['t']],
      ['subscriptions of a tree', 'SELECT id FROM subscriptions WHERE tree_id = ?', ['t']],
      ['invite by code hash', 'SELECT i.id FROM invites i JOIN trees t ON t.id = i.tree_id LEFT JOIN users u ON u.id = i.created_by WHERE i.code_hash = ?', ['h']],
      ['taking an invite use', 'UPDATE invites SET uses = uses + 1 WHERE code_hash = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses', ['h', 1]],
      ['invite by id in a tree', 'SELECT 1 FROM invites WHERE id = ? AND tree_id = ?', ['i', 't']],
      ['live invites of a tree', 'SELECT id FROM invites WHERE tree_id = ? AND revoked_at IS NULL AND id IS NOT NULL ORDER BY created_at DESC LIMIT 100', ['t']],
      ['invites a user created', 'UPDATE invites SET revoked_at = 1 WHERE created_by = ?', ['u']],
      ['admins of a tree', "SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tree_id = ? AND m.role IN ('owner', 'admin') AND m.removed_at IS NULL", ['t']],
      ['memberships of a user', 'DELETE FROM memberships WHERE user_id = ?', ['u']],
      ['identity by provider subject', "SELECT u.id FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = 'google' AND i.subject = ? AND u.deleted_at IS NULL", ['s']],
      ['identities of a user', 'DELETE FROM user_identities WHERE user_id = ?', ['u']],
    ];
    for (const [label, sql, binds] of lookups) {
      const p = await plan(sql, ...binds);
      // A SEARCH uses an index or key; a SCAN reads the whole table (or index).
      expect(p, `${label}: ${p}`).not.toMatch(/(^|\| )SCAN /);
    }
  });
});
