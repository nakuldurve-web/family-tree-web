/**
 * Thumbnails (MediaItem.thumb): a second upload of the same uploader, bound to
 * one record by the policy, served only to viewers who see the item, counted
 * against the quota and deleted with the item. Files are a few fictional bytes.
 */
import { env, runDurableObjectAlarm, SELF } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaItem, OpBody } from '@ft/core';
import type { RouteRequest } from '@ft/api-contract';
import { MEDIA_PURGE_AFTER_MS } from '../src/media';
import { mediaBytes } from '../src/tree/policy';
import { advanceTime, call, freezeTime, restoreTime, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, rawOp, serverOp, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const req = (personIds: string[], bytes: number, mime = 'image/jpeg'): RouteRequest<'mediaUploadUrl'> => ({ kind: 'photo', mime, bytes, personIds });

function fileBytes(n: number, seed = 3): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 17 + seed) & 0xff;
  return out;
}

async function uploaded(who: SignedIn, treeId: string, n: number, personIds = ['p1']) {
  const r = (await call('mediaUploadUrl', { auth: who.web, params: { id: treeId }, body: req(personIds, n) })).ok();
  const res = await SELF.fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', 'CF-Connecting-IP': '10.1.2.3' }, body: fileBytes(n, n) });
  expect(res.status, await res.clone().text()).toBe(200);
  return { ...r, bytes: n };
}

function record(main: { mediaId: string; storageKey: string; bytes: number }, thumb: { storageKey: string; bytes: number } | null, uploadedBy: string, extra: Partial<MediaItem> = {}): OpBody {
  return {
    type: 'entity.put',
    entity: 'media',
    value: {
      id: main.mediaId,
      kind: 'photo',
      storageKey: main.storageKey,
      mime: 'image/jpeg',
      bytes: main.bytes,
      personIds: ['p1'],
      uploadedBy,
      createdAt: Date.now(),
      ...(thumb ? { thumb: { storageKey: thumb.storageKey, mime: 'image/jpeg', bytes: thumb.bytes } } : {}),
      ...extra,
    },
  } as OpBody;
}

async function send(sock: RawSocket, body: OpBody, actor: string) {
  const op = rawOp(body, actor);
  sock.send({ t: 'ops', ops: [op] });
  return sock.next((m) => (m.t === 'ack' || m.t === 'suggested' || m.t === 'reject') && m.opId === op.opId);
}

async function fileOf(url: string): Promise<{ status: number; bytes: Uint8Array; type: string | null }> {
  const res = await SELF.fetch(url, { headers: { 'CF-Connecting-IP': '10.1.2.3' } });
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('Content-Type') };
}

describe('thumbnails', () => {
  it('are uploaded like photos, bound to the record and served with the variant query', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const main = await uploaded(owner, id, 900);
    const thumb = await uploaded(owner, id, 120);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, record(main, thumb, owner.user.id, { profileFor: ['p1'] }), owner.user.id)).toMatchObject({ t: 'ack' });
    sock.close();

    const full = (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: main.mediaId } })).ok();
    const small = (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: main.mediaId }, query: { variant: 'thumb' } })).ok();
    expect((await fileOf(full.url)).bytes).toEqual(fileBytes(900, 900));
    const t = await fileOf(small.url);
    expect(t.status).toBe(200);
    expect(t.bytes).toEqual(fileBytes(120, 120));
    expect(t.type).toBe('image/jpeg');
    // The thumbnail's own upload id is not a media item: no URL of its own.
    (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: thumb.mediaId } })).error('not-found');
  });

  it('answer not-found for an item without a thumbnail', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const main = await uploaded(owner, id, 500);
    await serverOp(id, owner.user.id, record(main, null, owner.user.id));
    (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: main.mediaId }, query: { variant: 'thumb' } })).error('not-found');
    expect((await call('mediaUrl', { auth: owner.web, params: { id, mediaId: main.mediaId } })).status).toBe(200);
  });

  it('are hidden exactly when their photo is', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    await addPerson(id, owner.user.id, 'p1');
    const main = await uploaded(owner, id, 700);
    const thumb = await uploaded(owner, id, 70);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, record(main, thumb, owner.user.id, { audience: 'admins', profileFor: ['p1'] }), owner.user.id)).toMatchObject({ t: 'ack' });
    const thumbUrl = (who: SignedIn) => call('mediaUrl', { auth: who.web, params: { id, mediaId: main.mediaId }, query: { variant: 'thumb' } });
    (await thumbUrl(viewer)).error('not-found');
    expect((await thumbUrl(owner)).status).toBe(200);
    // Opening the photo to everyone opens its thumbnail too.
    expect(await send(sock, { type: 'entity.patch', entity: 'media', id: main.mediaId, patch: {}, unset: ['audience'] } as OpBody, owner.user.id)).toMatchObject({ t: 'ack' });
    expect((await thumbUrl(viewer)).status).toBe(200);
    sock.close();
    // The viewer's copy of the tree shows the thumbnail and profile choice only with the item.
    const v = await stubOf(id).exportFor(viewer.user.id);
    expect((v as { media: Record<string, MediaItem> }).media[main.mediaId]?.profileFor).toEqual(['p1']);
  });

  it('must be another upload of the same uploader, unused, and never change', async () => {
    const owner = await signIn();
    const editor = await signIn();
    const id = await createTree(owner);
    await addMember(id, editor, 'editor');
    await addPerson(id, owner.user.id, 'p1');
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    const reject = async (body: OpBody, code: string) => expect(await send(sock, body, owner.user.id)).toMatchObject({ t: 'reject', code });

    const main = await uploaded(owner, id, 600);
    // Not uploaded: a key of this tree for an id nobody uploaded.
    await reject(record(main, { storageKey: `trees/${id}/media/never-uploaded`, bytes: 10 }, owner.user.id), 'invalid');
    // Another tree's key, the item's own key, and a key outside the tree's folder.
    await reject(record(main, { storageKey: `trees/other-tree/media/x1`, bytes: 10 }, owner.user.id), 'forbidden');
    await reject(record(main, { storageKey: main.storageKey, bytes: 600 }, owner.user.id), 'forbidden');
    await reject(record(main, { storageKey: 'https://lh3.googleusercontent.com/x', bytes: 10 }, owner.user.id), 'forbidden');
    // Someone else's upload.
    const theirs = await uploaded(editor, id, 50);
    await reject(record(main, theirs, owner.user.id), 'invalid');
    // The size must match the upload.
    const thumb = await uploaded(owner, id, 60);
    await reject(record(main, { storageKey: thumb.storageKey, bytes: 61 }, owner.user.id), 'invalid');
    expect(await send(sock, record(main, thumb, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    // One file serves one record.
    const second = await uploaded(owner, id, 650);
    await reject(record(second, thumb, owner.user.id), 'invalid');
    // A thumbnail upload cannot become an item of its own either.
    await reject(record({ mediaId: thumb.mediaId, storageKey: thumb.storageKey, bytes: 60 }, null, owner.user.id), 'invalid');
    // Fixed once stored.
    const other = await uploaded(owner, id, 40);
    await reject({ type: 'entity.patch', entity: 'media', id: main.mediaId, patch: { thumb: { storageKey: other.storageKey, mime: 'image/jpeg', bytes: 40 } } } as OpBody, 'invalid');
    await reject({ type: 'entity.patch', entity: 'media', id: main.mediaId, patch: {}, unset: ['thumb'] } as OpBody, 'invalid');
    // Two records in one batch cannot share one thumbnail.
    const a = await uploaded(owner, id, 300);
    const b = await uploaded(owner, id, 301);
    const shared = await uploaded(owner, id, 30);
    await reject({ type: 'batch', ops: [record(a, shared, owner.user.id), record(b, shared, owner.user.id)] }, 'invalid');
    // External references have none.
    await reject(record({ mediaId: 'legacy-1', storageKey: 'external:https://lh3.googleusercontent.com/x', bytes: 0 }, shared, owner.user.id), 'invalid');
    sock.close();
  });

  it('count against the quota and are deleted with their item', async () => {
    freezeTime(Date.UTC(2031, 3, 1, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const main = await uploaded(owner, id, 800);
    const thumb = await uploaded(owner, id, 80);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, record(main, thumb, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    sock.close();
    const state = (await stubOf(id).exportFor(owner.user.id)) as unknown as Parameters<typeof mediaBytes>[0];
    expect(mediaBytes(state)).toBe(880);

    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: main.mediaId });
    advanceTime(MEDIA_PURGE_AFTER_MS + 2 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(main.storageKey)).toBeNull();
    expect(await env.MEDIA.head(thumb.storageKey)).toBeNull();
    expect(await serverOp(id, owner.user.id, { type: 'entity.restore', entity: 'media', id: main.mediaId })).toMatchObject({ kind: 'rejected', code: 'invalid' });
  });

  it('is kept while its record is in use, beyond the orphan window', async () => {
    freezeTime(Date.UTC(2031, 4, 1, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const main = await uploaded(owner, id, 500);
    const thumb = await uploaded(owner, id, 50);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, record(main, thumb, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    sock.close();
    advanceTime(40 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(thumb.storageKey)).not.toBeNull();
    expect(await env.MEDIA.head(main.storageKey)).not.toBeNull();
  });
});
