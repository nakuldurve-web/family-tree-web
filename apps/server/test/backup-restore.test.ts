/**
 * Nightly backups must be complete enough to bring a tree back: not only the
 * state, but the server's own records whose loss would corrupt or reopen a
 * restored tree (media whose files were purged, deleted accounts frozen by
 * the policy, removal times, upload bookkeeping, the plan). A backup restored
 * into a new tree (TreeDO.restoreBackup, an operator tool) gives every member
 * their exact projection, keeps working (edits, media downloads), and keeps
 * purged media and deleted accounts as they were. Fictional data only.
 */
import { env, runDurableObjectAlarm, SELF } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpBody, TreeState } from '@ft/core';
import { mediaStorageKey, type RouteRequest } from '@ft/api-contract';
import { jsonEqual } from '@ft/tree-engine';
import { MEDIA_PURGE_AFTER_MS } from '../src/media';
import type { TreeBackup } from '../src/tree/backup';
import { advanceTime, call, freezeTime, restoreTime, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, engineOf, liveClient, projectedFor, rawOp, serverOp, settled, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

async function uploaded(who: SignedIn, treeId: string, seed: number) {
  const req: RouteRequest<'mediaUploadUrl'> = { kind: 'photo', mime: 'image/png', bytes: 600, personIds: ['p1'] };
  const r = (await call('mediaUploadUrl', { auth: who.web, params: { id: treeId }, body: req })).ok();
  const body = new Uint8Array(600).map((_, i) => (i * seed + 1) & 0xff);
  const res = await SELF.fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '10.4.4.4' }, body });
  expect(res.status, await res.text()).toBe(200);
  return { ...r, body };
}

const record = (id: string, storageKey: string, by: string): OpBody =>
  ({ type: 'entity.put', entity: 'media', value: { id, kind: 'photo', storageKey, mime: 'image/png', bytes: 600, personIds: ['p1'], uploadedBy: by, createdAt: Date.now() } }) as OpBody;

/** The state with media storage keys reduced to their media id (they name the tree). */
function withoutTreeKeys(s: TreeState): unknown {
  const media = Object.fromEntries(Object.entries(s.media).map(([k, m]) => [k, { ...m, storageKey: `<own>/${m.id}` }]));
  return { ...s, media };
}

async function backupOf(treeId: string): Promise<TreeBackup> {
  const page = await env.MEDIA.list({ prefix: `backups/${treeId}/` });
  const last = page.objects.map((o) => o.key).sort().at(-1);
  if (!last) throw new Error('no backup');
  return (await (await env.MEDIA.get(last))?.json()) as TreeBackup;
}

describe('backups', () => {
  it('restore into a new tree with the same data, the server records and working sync and media', async () => {
    freezeTime(Date.UTC(2033, 9, 1, 12));
    let owner = await signIn();
    let editor = await signIn();
    let viewer = await signIn();
    const leaver = await signIn();
    const id = await createTree(owner, { name: 'Fictional restored family' });
    await addMember(id, editor, 'editor');
    await addMember(id, viewer, 'viewer');
    await addMember(id, leaver, 'editor', { displayName: 'Fictional Leaver' });
    await addPerson(id, owner.user.id, 'p1', { given: 'Fictional', surname: 'Elder' });
    await addPerson(id, owner.user.id, 'p-minor', { given: 'Young', birthYear: 2028 });
    await addPerson(id, owner.user.id, 'p-private', { given: 'Hidden', privacy: { names: 'admins' } });
    const kept = await uploaded(owner, id, 7);
    const gone = await uploaded(owner, id, 11);
    await serverOp(id, owner.user.id, record(kept.mediaId, kept.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, record(gone.mediaId, gone.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: gone.mediaId });
    (await call('deleteAccount', { auth: leaver.web })).ok();

    // A month of daily runs: the deleted item's file is purged, then a backup records that.
    advanceTime(MEDIA_PURGE_AFTER_MS + 2 * DAY);
    await runDurableObjectAlarm(stubOf(id));
    advanceTime(DAY);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(gone.storageKey)).toBeNull();
    // A month later the first sessions have expired: sign in again.
    [owner, editor, viewer] = [await signIn(owner.email), await signIn(editor.email), await signIn(viewer.email)];
    const backup = await backupOf(id);
    const original = await engineOf(id, (e) => ({ state: e.state, seq: e.seq }));
    expect(backup).toMatchObject({ format: 'ft-tree-backup', version: 2, treeId: id, seq: original.seq });
    expect(jsonEqual(backup.state, original.state)).toBe(true);
    expect(backup.server.plan).toMatchObject({ plan: 'free' });
    expect(backup.server.mediaPurged.map((m) => m.mediaId)).toEqual([gone.mediaId]);
    expect(backup.server.departedUsers.map((d) => d.userId)).toEqual([leaver.user.id]);
    expect(backup.server.memberRemovals.map((r) => r.userId)).toEqual([leaver.user.id]);
    expect(backup.server.mediaUploads.map((u) => u.mediaId).sort()).toEqual([kept.mediaId].sort());

    // An operator restores it as a new tree (the directory row first, as createTree does).
    const newId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, 'free', 'active', ?)")
      .bind(newId, backup.state.settings.name, owner.user.id, Date.now())
      .run();
    expect(await stubOf(newId).restoreBackup(backup, { treeId: newId, now: Date.now() })).toEqual({ ok: true, created: true });
    // Restoring over a tree is refused.
    expect(await stubOf(newId).restoreBackup(backup, { treeId: newId, now: Date.now() })).toMatchObject({ ok: false });

    const restored = await engineOf(newId, (e) => ({ state: e.state, seq: e.seq }));
    expect(restored.seq).toBeGreaterThanOrEqual(backup.seq);
    expect(jsonEqual(withoutTreeKeys(restored.state), withoutTreeKeys(backup.state))).toBe(true);
    expect(restored.state.media[kept.mediaId]?.storageKey).toBe(mediaStorageKey(newId, kept.mediaId));
    // The D1 mirror lists the restored tree for its members, and not for the deleted account.
    for (const who of [owner, editor, viewer]) expect((await call('me', { auth: who.web })).ok().trees.map((t) => t.id)).toContain(newId);
    expect(await env.DB.prepare('SELECT count(*) AS n FROM memberships WHERE tree_id = ? AND user_id = ?').bind(newId, leaver.user.id).first<{ n: number }>()).toEqual({ n: 0 });

    // Every member syncs exactly what they saw in the original tree.
    for (const who of [owner, editor, viewer]) {
      const c = await liveClient(newId, who);
      await settled(c);
      expect(jsonEqual(c.client.confirmed, await projectedFor(newId, who.user.id))).toBe(true);
      expect(jsonEqual(withoutTreeKeys(c.client.confirmed), withoutTreeKeys(await projectedFor(id, who.user.id)))).toBe(true);
      c.stop();
    }

    // It keeps working: an edit, and the restored photo downloads from the new tree.
    const sock = await RawSocket.open(newId, owner);
    await sock.hello();
    const edit = rawOp({ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'male' } }, owner.user.id);
    sock.send({ t: 'ops', ops: [edit] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === edit.opId)).toMatchObject({ t: 'ack', seq: restored.seq + 1 });
    const { url } = (await call('mediaUrl', { auth: viewer.web, params: { id: newId, mediaId: kept.mediaId } })).ok();
    const file = await SELF.fetch(url, { headers: { 'CF-Connecting-IP': '10.4.4.4' } });
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(kept.body);

    // What the server had recorded still holds: the purged item stays gone, the deleted account frozen.
    expect(await serverOp(newId, owner.user.id, { type: 'entity.restore', entity: 'media', id: gone.mediaId })).toMatchObject({ kind: 'rejected', code: 'invalid' });
    const rename = rawOp({ type: 'member.patch', userId: leaver.user.id, patch: { displayName: 'Restored name' } }, owner.user.id);
    sock.send({ t: 'ops', ops: [rename] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === rename.opId)).toMatchObject({ t: 'reject', code: 'forbidden' });
    sock.close();

    // The original tree is untouched.
    expect(jsonEqual(await engineOf(id, (e) => e.state), original.state)).toBe(true);
    expect(await env.MEDIA.head(kept.storageKey)).not.toBeNull();
  });
});
