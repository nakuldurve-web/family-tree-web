/**
 * Durability and consistency of a tree across the TreeDO, D1 and R2 when
 * things happen at awkward moments: the membership mirror lagging behind the
 * tree while an account is deleted, a member acting while the daily media
 * cleanup is deleting files, and a tree being deleted while its nightly backup
 * is being written. Each scenario is driven deterministically by hooking the
 * R2 binding the TreeDO uses, or by simulating a D1 outage for its mirror.
 * Fictional data only.
 */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { activeMember, type OpBody } from '@ft/core';
import type { RouteRequest } from '@ft/api-contract';
import type { TreeEngine } from '@ft/tree-engine';
import { MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS } from '../src/media';
import { advanceTime, call, freezeTime, restoreTime, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, engineOf, inside, membershipRow, rawOp, serverOp, stubOf } from './tree-helpers';
import { SELF } from 'cloudflare:test';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

// ───────────── helpers ─────────────

interface Hooks {
  /** Runs inside the TreeDO before each R2 delete it makes (the keys about to go). */
  beforeDelete?(keys: string[], d: Inside): void | Promise<void>;
  /** Runs inside the TreeDO before each R2 put it makes. */
  beforePut?(key: string, d: Inside): void | Promise<void>;
}

interface Inside {
  engine: TreeEngine | null;
  destroy(): Promise<void>;
}

/** Wraps the TreeDO's R2 binding so a test can act exactly while the object talks to R2. */
async function hookR2(treeId: string, hooks: Hooks): Promise<void> {
  await inside(treeId, (d) => {
    const self = d as unknown as { env: typeof env } & Inside;
    const real = env.MEDIA;
    const bucket = {
      head: real.head.bind(real),
      get: real.get.bind(real),
      list: real.list.bind(real),
      createMultipartUpload: real.createMultipartUpload.bind(real),
      resumeMultipartUpload: real.resumeMultipartUpload.bind(real),
      put: async (...args: Parameters<R2Bucket['put']>) => {
        await hooks.beforePut?.(args[0], self);
        return real.put(...args);
      },
      delete: async (keys: string | string[]) => {
        await hooks.beforeDelete?.(Array.isArray(keys) ? keys : [keys], self);
        return real.delete(keys);
      },
    } as unknown as R2Bucket;
    self.env = { ...env, MEDIA: bucket };
  });
}

async function keys(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort();
}

const photo = (personIds: string[], bytes = 800): RouteRequest<'mediaUploadUrl'> => ({ kind: 'photo', mime: 'image/png', bytes, personIds });

async function uploaded(who: SignedIn, treeId: string, n = 800) {
  const r = (await call('mediaUploadUrl', { auth: who.web, params: { id: treeId }, body: photo(['p1'], n) })).ok();
  const body = new Uint8Array(n).map((_, i) => (i * 17 + 3) & 0xff);
  const res = await SELF.fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'CF-Connecting-IP': '10.9.8.7' }, body });
  expect(res.status, await res.text()).toBe(200);
  return r;
}

function mediaRecord(id: string, storageKey: string, uploadedBy: string): OpBody {
  return {
    type: 'entity.put',
    entity: 'media',
    value: { id, kind: 'photo', storageKey, mime: 'image/png', bytes: 800, personIds: ['p1'], uploadedBy, createdAt: Date.now() },
  } as OpBody;
}

/** Makes D1 unreachable for the tree's mirror writes (or reachable again). */
async function mirrorOutage(treeId: string, down: boolean): Promise<void> {
  await inside(treeId, (d) => {
    const self = d as { writeMirror?: unknown };
    if (down) {
      self.writeMirror = async () => {
        throw new Error('simulated D1 outage');
      };
    } else {
      delete self.writeMirror;
    }
  });
}

// ───────────── account deletion vs. the membership mirror ─────────────

describe('account deletion when the membership mirror lags', () => {
  it('takes a deleted account out of a tree whose D1 membership row was never written', async () => {
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-self', { given: 'Fictional' });

    // D1 is unreachable for this tree's mirror when the member joins and claims their node.
    await mirrorOutage(id, true);
    await addMember(id, member, 'editor', { displayName: 'Fictional Member' });
    await serverOp(id, member.user.id, { type: 'claim.request', claim: { id: 'c-1', personId: 'p-self', userId: member.user.id, status: 'pending', requestedAt: Date.now() } });
    await serverOp(id, owner.user.id, { type: 'claim.decide', id: 'c-1', status: 'approved' });
    expect(await membershipRow(id, member.user.id)).toBeNull();
    const sock = await RawSocket.open(id, member);
    await sock.hello();

    // The member deletes their account: D1 does not list the tree for them.
    (await call('deleteAccount', { auth: member.web })).ok();

    // D1 comes back and the retry alarm flushes the outbox.
    await mirrorOutage(id, false);
    await runDurableObjectAlarm(stubOf(id));

    const after = await engineOf(id, (e) => ({ active: activeMember(e.state, member.user.id), record: e.state.members[member.user.id], claim: e.state.claims['c-1'], claimant: e.state.persons['p-self']?.claimedBy }));
    expect(after.active).toBeUndefined();
    expect(after.record?.displayName).toBeUndefined();
    expect(after.claim?.status).toBe('revoked');
    expect(after.claimant).toBeUndefined();
    // Their still-open socket no longer receives the tree.
    await sock.waitClosed();
    expect(await membershipRow(id, member.user.id)).toBeNull();
  });

  it('finds a deleted account at the daily check when the mirror was written just before the deletion read it', async () => {
    freezeTime(Date.UTC(2033, 3, 10, 12));
    const owner = await signIn();
    const member = await signIn();
    const id = await createTree(owner);
    await addMember(id, member, 'viewer', { displayName: 'Fictional Viewer' });
    // The deletion's D1 read missed the tree and its final batch then removed the row (the race, simulated in D1).
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET email = ?, display_name = '', deleted_at = ? WHERE id = ?").bind(`${member.user.id}@deleted.invalid`, Date.now(), member.user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(member.user.id),
      env.DB.prepare('DELETE FROM memberships WHERE user_id = ?').bind(member.user.id),
    ]);
    expect(await engineOf(id, (e) => activeMember(e.state, member.user.id)?.role)).toBe('viewer');

    advanceTime(DAY + 2 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    const record = await engineOf(id, (e) => e.state.members[member.user.id]);
    expect(record?.removedAt).toBeDefined();
    expect(record?.displayName).toBeUndefined();
  });
});

// ───────────── the daily media cleanup vs. members acting meanwhile ─────────────

describe('media cleanup while members act', () => {
  it('never leaves a live media record whose file the cleanup deleted', async () => {
    freezeTime(Date.UTC(2033, 5, 1, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const deleted = await uploaded(owner, id);
    const orphan = await uploaded(owner, id);
    await serverOp(id, owner.user.id, mediaRecord(deleted.mediaId, deleted.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: deleted.mediaId });

    // While the daily run is deleting the two files from R2, the owner restores the deleted
    // item and (from another device) finally submits the record of the old upload.
    const outcomes: string[] = [];
    await hookR2(id, {
      beforeDelete: (doomed, d) => {
        if (!doomed.includes(deleted.storageKey) || !d.engine) return;
        for (const body of [{ type: 'entity.restore', entity: 'media', id: deleted.mediaId } as OpBody, mediaRecord(orphan.mediaId, orphan.storageKey, owner.user.id)]) {
          outcomes.push(d.engine.submit(rawOp(body, owner.user.id)).kind);
        }
      },
    });
    advanceTime(Math.max(MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS) + 2 * DAY);
    await runDurableObjectAlarm(stubOf(id));
    // The files were already marked for deletion: both are refused rather than left without a file.
    expect(outcomes).toEqual(['rejected', 'rejected']);

    const items = await engineOf(id, (e) => [deleted.mediaId, orphan.mediaId].map((m) => ({ m, live: e.state.media[m] !== undefined && e.state.media[m]?.deletedAt === undefined })));
    for (const { m, live } of items) {
      const key = m === deleted.mediaId ? deleted.storageKey : orphan.storageKey;
      const file = await env.MEDIA.head(key);
      // A live record always has its file; a missing file never has a live record.
      expect({ m, live, file: file !== null }).toEqual({ m, live, file: live });
    }
  });

  it('keeps items usable when R2 fails to delete their files, and deletes them at the next run', async () => {
    freezeTime(Date.UTC(2033, 6, 1, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const item = await uploaded(owner, id);
    await serverOp(id, owner.user.id, mediaRecord(item.mediaId, item.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: item.mediaId });
    let failures = 1;
    await hookR2(id, {
      beforeDelete: () => {
        if (failures-- > 0) throw new Error('simulated R2 outage');
      },
    });
    advanceTime(MEDIA_PURGE_AFTER_MS + 2 * DAY);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(item.storageKey)).not.toBeNull();
    // Nothing was purged, so the item can still be brought back with its file.
    expect(await serverOp(id, owner.user.id, { type: 'entity.restore', entity: 'media', id: item.mediaId })).toMatchObject({ kind: 'applied' });
    expect(await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: item.mediaId })).toMatchObject({ kind: 'applied' });

    // The retention window starts again from the new deletion; once it has passed, the file goes.
    advanceTime(MEDIA_PURGE_AFTER_MS + 2 * DAY);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(item.storageKey)).toBeNull();
    expect(await serverOp(id, owner.user.id, { type: 'entity.restore', entity: 'media', id: item.mediaId })).toMatchObject({ kind: 'rejected', code: 'invalid' });
  });
});

// ───────────── tree deletion vs. the nightly backup ─────────────

describe('tree deletion during the nightly backup', () => {
  it('leaves no backup of a deleted tree in R2', async () => {
    freezeTime(Date.UTC(2033, 7, 1, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1', { given: 'Fictional' });
    // The owner deletes the tree while the backup is on its way to R2.
    await hookR2(id, {
      beforePut: async (key, d) => {
        if (key.startsWith(`backups/${id}/`)) {
          await env.DB.prepare("UPDATE trees SET status = 'deleted' WHERE id = ?").bind(id).run();
          await d.destroy();
        }
      },
    });
    advanceTime(DAY + 2 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await keys(`backups/${id}/`)).toEqual([]);
    expect(await keys(`trees/${id}/`)).toEqual([]);
  });
});
