/**
 * Tree routes: create, list, get, delete (with R2 and Durable Object cleanup),
 * probing by non-members, CSRF and validation. All data is fictional.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { RouteRequest } from '@ft/api-contract';
import { DO_SYNC_URL, INTERNAL_USER_HEADER, TREE_NOT_FOUND_MESSAGE } from '../src/tree/types';
import { EVIL_ORIGIN, call, signIn } from './helpers';
import { RawSocket, WAIT, addMember, createTree, engineOf, inside, membershipRow, serverOp, stubOf } from './tree-helpers';

async function treeRow(id: string) {
  return env.DB.prepare('SELECT id, name, owner_user_id, plan, status, deleted_at FROM trees WHERE id = ?')
    .bind(id)
    .first<{ id: string; name: string; owner_user_id: string; plan: string; status: string; deleted_at: number | null }>();
}

async function r2Keys(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

describe('createTree', () => {
  it('creates the tree in its Durable Object and lists it for the owner only after that', async () => {
    const owner = await signIn();
    const res = (
      await call('createTree', {
        auth: owner.web,
        body: { name: '  Fictional Deshpande family ', packs: ['india'], defaultVariant: 'india/hi', referenceLocation: { lat: 18.52, lng: 73.86, tz: 'Asia/Kolkata' } },
      })
    ).ok();
    const id = res.treeId;
    const row = await treeRow(id);
    expect(row).toMatchObject({ name: 'Fictional Deshpande family', owner_user_id: owner.user.id, plan: 'free', status: 'active' });
    expect(await membershipRow(id, owner.user.id)).toMatchObject({ role: 'owner', updated_seq: 0, removed_at: null });

    const settings = await engineOf(id, (e) => ({ seq: e.seq, settings: e.state.settings, members: e.state.members }));
    expect(settings.seq).toBe(0);
    expect(settings.settings).toMatchObject({ name: 'Fictional Deshpande family', packs: ['india'], defaultVariant: 'india/hi', referenceLocation: { lat: 18.52, lng: 73.86, tz: 'Asia/Kolkata' } });
    expect(settings.members[owner.user.id]).toMatchObject({ userId: owner.user.id, role: 'owner', displayName: owner.user.displayName });

    const summary = { id, name: 'Fictional Deshpande family', role: 'owner', plan: 'free', memberCount: 1 };
    expect((await call('listTrees', { auth: owner.web })).ok()).toEqual([summary]);
    expect((await call('getTree', { auth: owner.native, params: { id } })).ok()).toEqual(summary);
    expect((await call('me', { auth: owner.web })).ok().trees).toEqual([summary]);
    expect(await stubOf(id).roleOf(owner.user.id)).toBe('owner');
  });

  it('accepts a tree without packs', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { packs: [], defaultVariant: '' });
    expect(await engineOf(id, (e) => e.state.settings.packs)).toEqual([]);
  });

  it('refuses unknown packs and variants', async () => {
    const owner = await signIn();
    const unknownPack = await call('createTree', { auth: owner.web, body: { name: 'T', packs: ['atlantis'], defaultVariant: 'atlantis/x' } });
    expect(unknownPack.error('validation-failed').error.issues?.[0]?.path).toEqual(['packs', 0]);
    const unknownVariant = await call('createTree', { auth: owner.web, body: { name: 'T', packs: ['india'], defaultVariant: 'india/xx' } });
    expect(unknownVariant.error('validation-failed').error.issues?.[0]?.path).toEqual(['defaultVariant']);
    (await call('createTree', { auth: owner.web, body: { name: '', packs: [], defaultVariant: '' } })).error('validation-failed');
    expect((await call('listTrees', { auth: owner.web })).ok()).toEqual([]);
  });

  it('needs a session and, with the cookie, the app origin', async () => {
    const owner = await signIn();
    const body: RouteRequest<'createTree'> = { name: 'T', packs: [], defaultVariant: '' };
    (await call('createTree', { body })).error('unauthorized');
    (await call('createTree', { auth: owner.web, body, origin: EVIL_ORIGIN })).error('forbidden');
    (await call('createTree', { auth: owner.web, body, origin: null })).error('forbidden');
    (await call('createTree', { auth: owner.native, body })).ok();
    expect((await call('listTrees', { auth: owner.web })).ok()).toHaveLength(1);
  });

  it('limits how many trees one user creates per day', async () => {
    const owner = await signIn();
    for (let i = 0; i < 20; i++) await createTree(owner, { packs: [], defaultVariant: '' });
    const res = await call('createTree', { auth: owner.web, body: { name: 'One too many', packs: [], defaultVariant: '' } });
    res.error('rate-limited');
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await call('listTrees', { auth: owner.web })).ok()).toHaveLength(20);
  });
});

describe('getTree and listTrees', () => {
  it('shows a tree to its members, with their own role, and to nobody else (same answer as a missing tree)', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const outsider = await signIn();
    const id = await createTree(owner, { name: 'Fictional Patil family' });
    await addMember(id, viewer, 'viewer');

    expect((await call('getTree', { auth: viewer.web, params: { id } })).ok()).toEqual({ id, name: 'Fictional Patil family', role: 'viewer', plan: 'free', memberCount: 2 });
    expect((await call('listTrees', { auth: viewer.web })).ok()).toEqual([{ id, name: 'Fictional Patil family', role: 'viewer', plan: 'free', memberCount: 2 }]);

    const probe = await call('getTree', { auth: outsider.web, params: { id } });
    const missing = await call('getTree', { auth: outsider.web, params: { id: crypto.randomUUID() } });
    expect(probe.error('not-found')).toEqual(missing.error('not-found'));
    expect((await call('listTrees', { auth: outsider.web })).ok()).toEqual([]);
    (await call('getTree', { params: { id } })).error('unauthorized');
    (await call('getTree', { auth: owner.web, params: { id: 'bad id!' } })).error('validation-failed');
  });
});

describe('leaveTree', () => {
  it('any member but the owner can leave; their person stays, unclaimed, and only a newer invite lets them back in', async () => {
    const owner = await signIn();
    const member = await signIn();
    const outsider = await signIn();
    const id = await createTree(owner);
    await serverOp(id, owner.user.id, { type: 'entity.put', entity: 'person', value: { id: 'p-m', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } });
    const group = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', maxUses: 5 } })).ok();
    const own = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer', personId: 'p-m', autoApprove: true } })).ok();
    (await call('acceptInvite', { auth: member.web, params: { code: own.code } })).ok();
    expect(await engineOf(id, (e) => e.state.persons['p-m']?.claimedBy)).toBe(member.user.id);

    (await call('leaveTree', { auth: owner.web, params: { id } })).error('conflict');
    (await call('leaveTree', { auth: outsider.web, params: { id } })).error('not-found');
    (await call('leaveTree', { params: { id } })).error('unauthorized');
    (await call('leaveTree', { auth: member.web, params: { id }, origin: EVIL_ORIGIN })).error('forbidden');

    const sock = await RawSocket.open(id, member);
    await sock.hello();
    (await call('leaveTree', { auth: member.web, params: { id } })).ok();
    expect((await sock.waitClosed()).code).toBeGreaterThanOrEqual(4000);
    const s = await engineOf(id, (e) => ({ m: e.state.members[member.user.id], p: e.state.persons['p-m'] }));
    expect(s.m?.removedAt).toBeGreaterThan(0);
    expect(s.p).toBeDefined();
    expect(s.p?.deletedAt).toBeUndefined();
    expect(s.p?.claimedBy).toBeUndefined();
    expect((await call('me', { auth: member.web })).ok().trees).toEqual([]);
    (await call('leaveTree', { auth: member.web, params: { id } })).error('not-found');

    (await call('acceptInvite', { auth: member.web, params: { code: group.code } })).error('forbidden');
    const again = (await call('createInvite', { auth: owner.web, params: { id }, body: { role: 'viewer' } })).ok();
    (await call('acceptInvite', { auth: member.web, params: { code: again.code } })).ok();
    expect((await call('me', { auth: member.web })).ok().trees.map((t) => t.id)).toEqual([id]);
  });

  it('withdraws a claim still waiting for an admin', async () => {
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addMember(id, member, 'viewer');
    await serverOp(id, owner.user.id, { type: 'entity.put', entity: 'person', value: { id: 'p-m', sex: 'female', living: 'living', createdBy: owner.user.id, createdAt: Date.now() } });
    await serverOp(id, member.user.id, { type: 'claim.request', claim: { id: 'c-m', personId: 'p-m', userId: member.user.id, status: 'pending', requestedAt: Date.now() } });
    (await call('leaveTree', { auth: member.web, params: { id } })).ok();
    expect(await engineOf(id, (e) => e.state.claims['c-m']?.status)).toBe('rejected');
  });
});

describe('deleteTree', () => {
  it('lets only the owner delete; others get forbidden (members) or not-found (everyone else)', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const outsider = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    (await call('deleteTree', { auth: admin.web, params: { id } })).error('forbidden');
    const probe = await call('deleteTree', { auth: outsider.web, params: { id } });
    expect(probe.error('not-found')).toEqual((await call('deleteTree', { auth: outsider.web, params: { id: crypto.randomUUID() } })).error('not-found'));
    expect((await treeRow(id))?.status).toBe('active');
    // CSRF: the cookie needs the app's Origin.
    (await call('deleteTree', { auth: owner.web, params: { id }, origin: EVIL_ORIGIN })).error('forbidden');
    (await call('deleteTree', { auth: owner.web, params: { id }, origin: null })).error('forbidden');
    expect((await treeRow(id))?.status).toBe('active');
  });

  it('deletes the tree everywhere: D1, the Durable Object (storage, alarm, sockets) and R2; idempotently', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    const other = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    for (const key of [`trees/${id}/media/a.jpg`, `trees/${id}/media/b.jpg`, `backups/${id}/2026-12-01.json`, `trees/${other}/media/keep.jpg`, `backups/${other}/2026-12-01.json`]) {
      await env.MEDIA.put(key, 'fictional bytes');
    }
    const sock = await RawSocket.open(id, viewer);
    await sock.hello();
    expect(await inside(id, (d) => d.ctx.storage.getAlarm())).not.toBeNull();

    (await call('deleteTree', { auth: owner.web, params: { id } })).ok();

    const row = await treeRow(id);
    expect(row).toMatchObject({ status: 'deleted', owner_user_id: owner.user.id });
    expect(row?.name).not.toMatch(/Fictional/);
    expect(row?.deleted_at).toBeGreaterThan(0);
    expect(await membershipRow(id, owner.user.id)).toBeNull();
    expect(await membershipRow(id, viewer.user.id)).toBeNull();
    const audit = await env.DB.prepare("SELECT action, actor_user_id FROM audit_log WHERE tree_id = ? AND action = 'tree.deleted'").bind(id).all();
    expect(audit.results).toEqual([{ action: 'tree.deleted', actor_user_id: owner.user.id }]);

    // Open sockets are told and closed.
    expect(await sock.next((m) => m.t === 'error')).toMatchObject({ t: 'error', code: 'not-found' });
    expect((await sock.waitClosed()).code).toBe(4404);

    // The Durable Object holds nothing and schedules nothing.
    const left = await inside(id, async (d) => ({
      engine: d.engine,
      alarm: await d.ctx.storage.getAlarm(),
      tables: d.ctx.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").toArray(),
    }));
    expect(left).toEqual({ engine: null, alarm: null, tables: [] });
    expect(await stubOf(id).roleOf(owner.user.id)).toBeNull();

    expect(await r2Keys(`trees/${id}/`)).toEqual([]);
    expect(await r2Keys(`backups/${id}/`)).toEqual([]);
    expect(await r2Keys(`trees/${other}/`)).toEqual([`trees/${other}/media/keep.jpg`]);
    expect(await r2Keys(`backups/${other}/`)).toEqual([`backups/${other}/2026-12-01.json`]);

    expect((await call('listTrees', { auth: owner.web })).ok().map((t) => t.id)).toEqual([other]);
    (await call('getTree', { auth: owner.web, params: { id } })).error('not-found');
    (await call('getTree', { auth: viewer.web, params: { id } })).error('not-found');
    expect((await call('me', { auth: viewer.web })).ok().trees).toEqual([]);

    // Again: still fine for the owner, still not-found for anyone else.
    (await call('deleteTree', { auth: owner.web, params: { id } })).ok();
    (await call('deleteTree', { auth: viewer.web, params: { id } })).error('not-found');
  });

  it('finishes a deletion whose Durable Object cleanup did not run (from the next alarm)', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await env.MEDIA.put(`trees/${id}/media/x.jpg`, 'fictional');
    // As if the Worker marked the tree deleted and then failed to reach the Durable Object.
    await env.DB.prepare("UPDATE trees SET status = 'deleted' WHERE id = ?").bind(id).run();
    await inside(id, (d) => d.ctx.storage.setAlarm(Date.now()));
    await runDurableObjectAlarm(stubOf(id));
    await vi.waitFor(async () => expect(await stubOf(id).roleOf(owner.user.id)).toBeNull(), WAIT);
    expect(await r2Keys(`trees/${id}/`)).toEqual([]);
    expect(await inside(id, (d) => d.ctx.storage.getAlarm())).toBeNull();
  });
});

describe('TreeDO lifecycle', () => {
  it('refuses everything but init until the tree is created, without creating storage', async () => {
    const stub = stubOf(crypto.randomUUID());
    expect(await stub.roleOf('someone')).toBeNull();
    expect(await stub.summary('someone')).toBeNull();
    expect(await stub.exportFor('someone')).toBeNull();
    expect(await stub.setPlan('family')).toBe(false);
    const res = await stub.fetch(DO_SYNC_URL, { headers: { Upgrade: 'websocket', [INTERNAL_USER_HEADER]: 'someone' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not-found', message: TREE_NOT_FOUND_MESSAGE } });
    const tables = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'").toArray(),
    );
    expect(tables).toEqual([]);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  it('makes init idempotent for its own tree and refuses another', async () => {
    const owner = await signIn();
    const id = await createTree(owner, { name: 'Fictional Joshi family' });
    const init = { treeId: id, ownerUserId: owner.user.id, ownerName: 'X', name: 'Other', packs: [], defaultVariant: '', plan: 'free' as const, now: Date.now() };
    expect(await stubOf(id).init(init)).toEqual({ ok: true, created: false });
    expect(await engineOf(id, (e) => ({ seq: e.seq, name: e.state.settings.name }))).toEqual({ seq: 0, name: 'Fictional Joshi family' });
    expect(await stubOf(id).init({ ...init, treeId: crypto.randomUUID() })).toMatchObject({ ok: false, error: expect.stringMatching(/another tree/) });
  });
});

