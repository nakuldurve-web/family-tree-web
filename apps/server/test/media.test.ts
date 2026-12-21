/**
 * Private media: quota reservations through the TreeDO, HMAC-signed upload and
 * download URLs served by the Worker, the policy on media records (tree-scoped
 * storage keys bound to uploads), plan gating and per-viewer visibility.
 * Files are a few bytes of fictional content.
 */
import { env, runDurableObjectAlarm, SELF } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { formatHlc, type OpBody } from '@ft/core';
import { MAX_CLOCK_SKEW_MS, MediaUploadDoneSchema, type RouteRequest } from '@ft/api-contract';
import { PLAN_LIMITS } from '../src/tree/types';
import { MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS, UPLOAD_URL_TTL_MS, DOWNLOAD_URL_TTL_MS } from '../src/media';
import { BASE, advanceTime, call, freezeTime, restoreTime, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, engineOf, rawOp, serverOp, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const photo = (personIds: string[], bytes = 1000, mime = 'image/png'): RouteRequest<'mediaUploadUrl'> => ({ kind: 'photo', mime, bytes, personIds });

function fileBytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}

async function reserve(who: SignedIn, treeId: string, body: RouteRequest<'mediaUploadUrl'>) {
  return call('mediaUploadUrl', { auth: who.web, params: { id: treeId }, body });
}

async function put(url: string, body: BodyInit | null, headers: Record<string, string>) {
  const res = await SELF.fetch(url, { method: 'PUT', headers: { 'CF-Connecting-IP': '10.1.2.3', ...headers }, body });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? (JSON.parse(text) as unknown) : undefined };
}

async function get(url: string, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(url, { headers: { 'CF-Connecting-IP': '10.1.2.3', ...headers } });
  return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
}

function errorCode(r: { json?: unknown }): string | undefined {
  return (r.json as { error?: { code?: string } } | undefined)?.error?.code;
}

/** Sends one op over a socket and returns its ack, suggested or reject answer. */
async function send(sock: RawSocket, body: OpBody, actor: string) {
  const op = rawOp(body, actor);
  sock.send({ t: 'ops', ops: [op] });
  return sock.next((m) => (m.t === 'ack' || m.t === 'suggested' || m.t === 'reject') && m.opId === op.opId);
}

function mediaRecord(id: string, storageKey: string, uploadedBy: string, extra: Record<string, unknown> = {}): OpBody {
  return {
    type: 'entity.put',
    entity: 'media',
    value: { id, kind: 'photo', storageKey, mime: 'image/png', bytes: 800, personIds: ['p1'], uploadedBy, createdAt: Date.now(), ...extra },
  } as OpBody;
}

/** Reserve, upload `n` bytes and return the reservation. */
async function uploaded(who: SignedIn, treeId: string, n = 800, req: RouteRequest<'mediaUploadUrl'> = photo(['p1'])) {
  const r = (await reserve(who, treeId, req)).ok();
  const up = await put(r.uploadUrl, fileBytes(n), { 'Content-Type': req.mime });
  expect(up.status, up.text).toBe(200);
  return r;
}

describe('upload and download', () => {
  it('stores a file through a signed URL and serves it back with a short-lived signed URL', async () => {
    const now = freezeTime();
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    await addPerson(id, owner.user.id, 'p1', { given: 'Asha' });

    const r = (await reserve(owner, id, photo(['p1'], 1000))).ok();
    expect(r.storageKey).toBe(`trees/${id}/media/${r.mediaId}`);
    expect(r.uploadUrl.startsWith(`${BASE}/media/upload/`)).toBe(true);
    expect(r.expiresAt).toBe(now + UPLOAD_URL_TTL_MS);

    const data = fileBytes(800);
    const up = await put(r.uploadUrl, data, { 'Content-Type': 'image/png' });
    expect(up.status, up.text).toBe(200);
    expect(MediaUploadDoneSchema.parse(up.json)).toEqual({ mediaId: r.mediaId, storageKey: r.storageKey, bytes: 800 });
    const obj = await env.MEDIA.head(r.storageKey);
    expect(obj?.size).toBe(800);
    expect(obj?.httpMetadata?.contentType).toBe('image/png');
    // The URL works once.
    const again = await put(r.uploadUrl, data, { 'Content-Type': 'image/png' });
    expect(again.status).toBe(409);
    expect(errorCode(again)).toBe('conflict');

    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, mediaRecord(r.mediaId, r.storageKey, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    sock.close();

    const asked = Date.now(); // the socket helpers' waits move the frozen clock a little
    const link = (await call('mediaUrl', { auth: viewer.web, params: { id, mediaId: r.mediaId } })).ok();
    expect(link.url.startsWith(`${BASE}/media/file/`)).toBe(true);
    expect(link.expiresAt).toBe(asked + DOWNLOAD_URL_TTL_MS);
    const file = await get(link.url);
    expect(file.status).toBe(200);
    expect(file.bytes).toEqual(data);
    expect(file.headers.get('Content-Type')).toBe('image/png');
    expect(file.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(file.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(file.headers.get('Cache-Control')).toMatch(/^private/);
    expect(file.headers.get('Content-Disposition')).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.png"$/);
    expect(file.headers.get('Content-Length')).toBe('800');
    // Byte ranges (video seeking).
    const part = await get(link.url, { Range: 'bytes=10-19' });
    expect(part.status).toBe(206);
    expect(part.bytes).toEqual(data.slice(10, 20));
    expect(part.headers.get('Content-Range')).toBe('bytes 10-19/800');
  });

  it('accepts files larger than the JSON body limit', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const big = 1_500_000;
    const r = await uploaded(owner, id, big, photo(['p1'], 2_000_000, 'image/jpeg'));
    expect((await env.MEDIA.head(r.storageKey))?.size).toBe(big);
  });

  it('refuses tampered, expired and wrong-purpose URLs', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const r = (await reserve(owner, id, photo(['p1']))).ok();
    const token = r.uploadUrl.slice(r.uploadUrl.lastIndexOf('/') + 1);
    const [payload, sig] = token.split('.') as [string, string];
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
    for (const bad of [`${payload}.${flip(sig, 3)}`, `${flip(payload, 5)}.${sig}`, payload, `${payload}.`, 'garbage']) {
      const res = await put(`${BASE}/media/upload/${bad}`, fileBytes(10), { 'Content-Type': 'image/png' });
      expect(res.status, bad).toBe(403);
      expect(errorCode(res)).toBe('forbidden');
    }
    // A download URL is not an upload URL, and the other way round.
    const done = await uploaded(owner, id);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, mediaRecord(done.mediaId, done.storageKey, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    sock.close();
    const link = (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: done.mediaId } })).ok();
    const dlToken = link.url.slice(link.url.lastIndexOf('/') + 1);
    expect((await put(`${BASE}/media/upload/${dlToken}`, fileBytes(10), { 'Content-Type': 'image/png' })).status).toBe(403);
    expect((await get(`${BASE}/media/file/${token}`)).status).toBe(403);

    advanceTime(DOWNLOAD_URL_TTL_MS + 1000);
    const expiredDl = await get(link.url);
    expect(expiredDl.status).toBe(410);
    advanceTime(UPLOAD_URL_TTL_MS);
    const late = await put(r.uploadUrl, fileBytes(10), { 'Content-Type': 'image/png' });
    expect(late.status).toBe(410);
    expect(errorCode(late)).toBe('gone');
    expect(await env.MEDIA.head(r.storageKey)).toBeNull();
  });

  it('enforces the reserved type and size', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const r = (await reserve(owner, id, photo(['p1'], 1000))).ok();
    const wrongType = await put(r.uploadUrl, fileBytes(100), { 'Content-Type': 'text/html' });
    expect(wrongType.status).toBe(415);
    expect(errorCode(wrongType)).toBe('unsupported-media-type');
    const tooBig = await put(r.uploadUrl, fileBytes(1001), { 'Content-Type': 'image/png' });
    expect(tooBig.status).toBe(413);
    expect(errorCode(tooBig)).toBe('payload-too-large');
    const empty = await put(r.uploadUrl, new Uint8Array(0), { 'Content-Type': 'image/png' });
    expect(empty.status).toBe(400);
    expect(await env.MEDIA.head(r.storageKey)).toBeNull();
    // After the refusals the URL still works for a proper upload.
    const ok = await put(r.uploadUrl, fileBytes(1000), { 'Content-Type': 'IMAGE/PNG' });
    expect(ok.status, ok.text).toBe(200);
  });
});

describe('who may upload', () => {
  it('lets members who can submit media reserve; viewers only for their own node; strangers learn nothing', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    await addPerson(id, owner.user.id, 'p-self');
    const contributor = await signIn();
    const viewer = await signIn();
    const stranger = await signIn();
    await addMember(id, contributor, 'contributor');
    await addMember(id, viewer, 'viewer');
    expect((await reserve(contributor, id, photo(['p1']))).status).toBe(200);
    (await reserve(viewer, id, photo(['p1']))).error('forbidden');
    await serverOp(id, viewer.user.id, { type: 'claim.request', claim: { id: 'c-self', personId: 'p-self', userId: viewer.user.id, status: 'pending', requestedAt: Date.now() } });
    await serverOp(id, owner.user.id, { type: 'claim.decide', id: 'c-self', status: 'approved' });
    expect((await reserve(viewer, id, photo(['p-self']))).status).toBe(200);
    const a = (await reserve(stranger, id, photo(['p1']))).error('not-found');
    const b = (await reserve(stranger, id.replace(/.$/, 'x'), photo(['p1']))).error('not-found');
    expect(a).toEqual(b);
  });

  it("turns a contributor's media record into a suggestion that an admin can approve", async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const contributor = await signIn();
    await addMember(id, contributor, 'contributor');
    const r = await uploaded(contributor, id);
    const c = await RawSocket.open(id, contributor);
    await c.hello();
    const res = await send(c, mediaRecord(r.mediaId, r.storageKey, contributor.user.id), contributor.user.id);
    expect(res).toMatchObject({ t: 'suggested' });
    c.close();
    // Reviewers can see the file before approving; the contributor too; other members' projections decide.
    const preview = (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: r.mediaId } })).ok();
    expect((await get(preview.url)).status).toBe(200);
    expect((await call('mediaUrl', { auth: contributor.web, params: { id, mediaId: r.mediaId } })).status).toBe(200);
    const stranger = await signIn();
    (await call('mediaUrl', { auth: stranger.web, params: { id, mediaId: r.mediaId } })).error('not-found');
    const suggestionId = await engineOf(id, (e) => Object.keys(e.state.suggestions)[0] as string);
    const o = await RawSocket.open(id, owner);
    await o.hello();
    expect(await send(o, { type: 'suggestion.decide', id: suggestionId, status: 'approved' }, owner.user.id)).toMatchObject({ t: 'ack' });
    o.close();
    expect(await engineOf(id, (e) => e.state.media[r.mediaId]?.storageKey)).toBe(r.storageKey);
  });

  it("does not let a suggestion naming someone else's upload unlock its file", async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const uploader = await signIn();
    const other = await signIn();
    await addMember(id, uploader, 'contributor');
    await addMember(id, other, 'contributor');
    // The uploader's file is not in any record yet (a suggestion of theirs was rejected, say).
    const r = await uploaded(uploader, id);
    // Another contributor who learned the media id proposes a record for it, in their own name or the uploader's.
    // (Naming the uploader as its author is refused outright now: core's authorship rule.)
    const c = await RawSocket.open(id, other);
    await c.hello();
    expect(await send(c, mediaRecord(r.mediaId, r.storageKey, uploader.user.id), other.user.id)).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(await send(c, mediaRecord(r.mediaId, r.storageKey, other.user.id, { caption: 'mine' }), other.user.id)).toMatchObject({ t: 'suggested' });
    c.close();
    // Their own pending suggestion shows the op, but the file is the uploader's: no URL for them.
    (await call('mediaUrl', { auth: other.web, params: { id, mediaId: r.mediaId } })).error('not-found');
    // Nor for a reviewer looking at those suggestions: none of them is by the uploader.
    (await call('mediaUrl', { auth: owner.web, params: { id, mediaId: r.mediaId } })).error('not-found');
    // The uploader's own suggestion still lets reviewers (and the uploader) see it.
    const u = await RawSocket.open(id, uploader);
    await u.hello();
    expect(await send(u, mediaRecord(r.mediaId, r.storageKey, uploader.user.id), uploader.user.id)).toMatchObject({ t: 'suggested' });
    u.close();
    expect((await call('mediaUrl', { auth: owner.web, params: { id, mediaId: r.mediaId } })).status).toBe(200);
    expect((await call('mediaUrl', { auth: uploader.web, params: { id, mediaId: r.mediaId } })).status).toBe(200);
    (await call('mediaUrl', { auth: other.web, params: { id, mediaId: r.mediaId } })).error('not-found');
  });
});

describe('quota and plan', () => {
  it('allows video only on the family plan', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const video: RouteRequest<'mediaUploadUrl'> = { kind: 'video', mime: 'video/mp4', bytes: 5_000_000, personIds: ['p1'] };
    (await reserve(owner, id, video)).error('plan-required');
    expect(await stubOf(id).setPlan('family')).toBe(true);
    expect((await reserve(owner, id, video)).status).toBe(200);
  });

  it('counts reservations, uploads and records against the plan, and frees what expires or is deleted', async () => {
    freezeTime();
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const max = PLAN_LIMITS.free.maxMediaBytes as number;
    // A big existing item (a server op: the host vouches for it, so no upload is needed).
    const bigId = 'big-item';
    expect(await serverOp(id, owner.user.id, mediaRecord(bigId, `trees/${id}/media/${bigId}`, owner.user.id, { bytes: max - 3000 }))).toMatchObject({ kind: 'applied' });
    (await reserve(owner, id, photo(['p1'], 3001))).error('quota-exceeded');
    const first = (await reserve(owner, id, photo(['p1'], 2000))).ok();
    (await reserve(owner, id, photo(['p1'], 1001))).error('quota-exceeded'); // the reservation counts
    // An unused reservation expires and frees its bytes.
    advanceTime(UPLOAD_URL_TTL_MS + 1000);
    const second = (await reserve(owner, id, photo(['p1'], 2500))).ok();
    expect(second.mediaId).not.toBe(first.mediaId);
    expect((await put(second.uploadUrl, fileBytes(2500), { 'Content-Type': 'image/png' })).status).toBe(200);
    (await reserve(owner, id, photo(['p1'], 501))).error('quota-exceeded'); // the upload counts
    // Deleting a record frees its bytes at once.
    expect(await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: bigId })).toMatchObject({ kind: 'applied' });
    expect((await reserve(owner, id, photo(['p1'], 20_000_000))).status).toBe(200);
  });

  it("stops counting a removed member's unfinished uploads, and their upload URLs stop working", async () => {
    freezeTime();
    const owner = await signIn();
    const contributor = await signIn();
    const id = await createTree(owner);
    await addMember(id, contributor, 'contributor');
    await addPerson(id, owner.user.id, 'p1');
    const max = PLAN_LIMITS.free.maxMediaBytes as number;
    expect(await serverOp(id, owner.user.id, mediaRecord('big-item', `trees/${id}/media/big-item`, owner.user.id, { bytes: max - 3000 }))).toMatchObject({ kind: 'applied' });
    // A contributor holds most of what is left: one file uploaded but never used, one URL not used yet.
    await uploaded(contributor, id, 2000, photo(['p1'], 2000));
    const pending = (await reserve(contributor, id, photo(['p1'], 900))).ok();
    (await reserve(owner, id, photo(['p1'], 1001))).error('quota-exceeded');

    expect(await serverOp(id, owner.user.id, { type: 'member.remove', userId: contributor.user.id })).toMatchObject({ kind: 'applied' });
    // The removed member can no longer put files in the tree's storage …
    const late = await put(pending.uploadUrl, fileBytes(900), { 'Content-Type': 'image/png' });
    expect({ status: late.status, code: errorCode(late) }).toEqual({ status: 403, code: 'forbidden' });
    expect(await env.MEDIA.head(pending.storageKey)).toBeNull();
    // … and what they left unfinished no longer blocks the family's uploads.
    expect((await reserve(owner, id, photo(['p1'], 2900))).status).toBe(200);
  });

  it('refreshes the limits when the plan changes (setPlan RPC)', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const max = PLAN_LIMITS.free.maxMediaBytes as number;
    await serverOp(id, owner.user.id, mediaRecord('huge', `trees/${id}/media/huge`, owner.user.id, { bytes: max }));
    (await reserve(owner, id, photo(['p1'], 10))).error('quota-exceeded');
    expect(await stubOf(id).setPlan('family')).toBe(true);
    expect((await reserve(owner, id, photo(['p1'], 10))).status).toBe(200);
  });
});

describe('media records', () => {
  it('must point at their own upload in this tree', async () => {
    const owner = await signIn();
    const editor = await signIn();
    const id = await createTree(owner);
    const otherTree = await createTree(owner);
    await addMember(id, editor, 'editor');
    await addPerson(id, owner.user.id, 'p1');
    const r = await uploaded(owner, id);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    const rej = (body: OpBody) => send(sock, body, owner.user.id);
    // Another tree's prefix, or another item's file.
    expect(await rej(mediaRecord('m-x', `trees/${otherTree}/media/m-x`, owner.user.id))).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(await rej(mediaRecord('m-y', r.storageKey, owner.user.id))).toMatchObject({ t: 'reject', code: 'forbidden' });
    expect(await rej(mediaRecord('m-z', `uploads/${id}/m-z`, owner.user.id))).toMatchObject({ t: 'reject', code: 'forbidden' });
    // The right key, but nothing was uploaded for it.
    expect(await rej(mediaRecord('m-none', `trees/${id}/media/m-none`, owner.user.id))).toMatchObject({ t: 'reject', code: 'invalid' });
    // The upload's size and type are what the record must say.
    expect(await rej(mediaRecord(r.mediaId, r.storageKey, owner.user.id, { bytes: 10 }))).toMatchObject({ t: 'reject', code: 'invalid' });
    expect(await rej(mediaRecord(r.mediaId, r.storageKey, owner.user.id, { mime: 'text/html' }))).toMatchObject({ t: 'reject', code: 'invalid' });
    expect(await rej(mediaRecord(r.mediaId, r.storageKey, owner.user.id))).toMatchObject({ t: 'ack' });
    // A stored item's file, type and size never change.
    for (const patch of [{ storageKey: `trees/${id}/media/other` }, { bytes: 1 }, { mime: 'image/jpeg' }]) {
      expect(await rej({ type: 'entity.patch', entity: 'media', id: r.mediaId, patch } as OpBody)).toMatchObject({ t: 'reject', code: 'invalid' });
    }
    expect(await rej({ type: 'entity.patch', entity: 'media', id: r.mediaId, patch: { caption: 'Wedding, 1975' } } as OpBody)).toMatchObject({ t: 'ack' });
    // Legacy "external:" keys only from the owner.
    expect(await rej(mediaRecord('legacy-1', 'external:https://example.com/a.jpg', owner.user.id, { bytes: 0 }))).toMatchObject({ t: 'ack' });
    sock.close();
    const e = await RawSocket.open(id, editor);
    await e.hello();
    expect(await send(e, mediaRecord('legacy-2', 'external:https://example.com/b.jpg', editor.user.id, { bytes: 0 }), editor.user.id)).toMatchObject({ t: 'reject', code: 'forbidden' });
    e.close();
  });
});

describe('download URLs follow visibility', () => {
  it('a viewer who cannot see an item cannot get its URL', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const viewer = await signIn();
    const stranger = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    await addMember(id, viewer, 'viewer');
    await addPerson(id, owner.user.id, 'p1');
    await addPerson(id, owner.user.id, 'p-private', { privacy: { media: 'admins' } });
    const open = await uploaded(owner, id, 800, photo(['p1']));
    const hidden = await uploaded(owner, id, 800, photo(['p-private']));
    const adminsOnly = await uploaded(owner, id, 800, photo(['p1']));
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    expect(await send(sock, mediaRecord(open.mediaId, open.storageKey, owner.user.id), owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(sock, mediaRecord(hidden.mediaId, hidden.storageKey, owner.user.id, { personIds: ['p-private'] }), owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(sock, mediaRecord(adminsOnly.mediaId, adminsOnly.storageKey, owner.user.id, { audience: 'admins' }), owner.user.id)).toMatchObject({ t: 'ack' });
    expect(await send(sock, mediaRecord('legacy-1', 'external:https://example.com/a.jpg', owner.user.id, { bytes: 0 }), owner.user.id)).toMatchObject({ t: 'ack' });

    const url = (who: SignedIn, mediaId: string) => call('mediaUrl', { auth: who.web, params: { id, mediaId } });
    expect((await url(viewer, open.mediaId)).status).toBe(200);
    const notFound = (await url(viewer, hidden.mediaId)).error('not-found');
    expect((await url(viewer, adminsOnly.mediaId)).error('not-found')).toEqual(notFound);
    expect((await url(viewer, 'no-such-item')).error('not-found')).toEqual(notFound);
    expect((await url(admin, hidden.mediaId)).status).toBe(200);
    expect((await url(admin, adminsOnly.mediaId)).status).toBe(200);
    (await url(stranger, open.mediaId)).error('not-found');
    (await url(owner, 'legacy-1')).error('not-found'); // not in private storage yet

    // Visibility is checked at request time: hiding the person hides the file.
    expect(await send(sock, { type: 'entity.patch', entity: 'person', id: 'p1', patch: { privacy: { media: 'admins' } } }, owner.user.id)).toMatchObject({ t: 'ack' });
    (await url(viewer, open.mediaId)).error('not-found');
    // Deleted items have no URL, even for admins.
    expect(await send(sock, { type: 'entity.delete', entity: 'media', id: hidden.mediaId }, owner.user.id)).toMatchObject({ t: 'ack' });
    (await url(admin, hidden.mediaId)).error('not-found');
    sock.close();
  });
});

describe('cleanup', () => {
  it('purges files of deleted items after the retention window, and orphan uploads', async () => {
    freezeTime(Date.UTC(2031, 2, 1, 12)); // in the future: alarms then fire only when the test runs them
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p1');
    const kept = await uploaded(owner, id);
    const doomed = await uploaded(owner, id);
    const orphan = await uploaded(owner, id);
    await serverOp(id, owner.user.id, mediaRecord(kept.mediaId, kept.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, mediaRecord(doomed.mediaId, doomed.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, { type: 'entity.delete', entity: 'media', id: doomed.mediaId });

    // Within the window the deleted item's file stays (an undo can bring the item back).
    advanceTime(Math.min(MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS) - 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(doomed.storageKey)).not.toBeNull();
    expect(await env.MEDIA.head(orphan.storageKey)).not.toBeNull();

    advanceTime(Math.max(MEDIA_PURGE_AFTER_MS, ORPHAN_UPLOAD_TTL_MS) + 2 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(doomed.storageKey)).toBeNull();
    expect(await env.MEDIA.head(orphan.storageKey)).toBeNull();
    expect(await env.MEDIA.head(kept.storageKey)).not.toBeNull();
    // A purged item cannot be restored.
    expect(await serverOp(id, owner.user.id, { type: 'entity.restore', entity: 'media', id: doomed.mediaId })).toMatchObject({ kind: 'rejected', code: 'invalid' });
    // The orphan's record can no longer be created by a client either (signing in again: the first session has expired).
    const sock = await RawSocket.open(id, await signIn(owner.email));
    await sock.hello();
    expect(await send(sock, mediaRecord(orphan.mediaId, orphan.storageKey, owner.user.id), owner.user.id)).toMatchObject({ t: 'reject', code: 'invalid' });
    sock.close();
  });

  it('counts the retention window from when the server saw the deletion, never from the client clock', async () => {
    freezeTime(Date.UTC(2031, 5, 1, 12));
    const owner = await signIn();
    const editor = await signIn();
    const id = await createTree(owner);
    await addMember(id, editor, 'editor');
    await addPerson(id, owner.user.id, 'p1');
    const backdated = await uploaded(owner, id);
    const future = await uploaded(owner, id);
    await serverOp(id, owner.user.id, mediaRecord(backdated.mediaId, backdated.storageKey, owner.user.id));
    await serverOp(id, owner.user.id, mediaRecord(future.mediaId, future.storageKey, owner.user.id));

    // An editor's device whose clock is years behind (or an editor forging the op's clock) deletes a photo.
    const sock = await RawSocket.open(id, editor);
    await sock.hello();
    const past = { ...rawOp({ type: 'entity.delete', entity: 'media', id: backdated.mediaId }, editor.user.id), hlc: formatHlc({ time: Date.UTC(2001, 0, 1), counter: 0, node: 'old-phone' }) };
    sock.send({ t: 'ops', ops: [past] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === past.opId)).toMatchObject({ t: 'ack' });
    // A clock far ahead is refused outright ('clock-skew'); one just inside the allowed skew is accepted.
    const farAhead = { ...rawOp({ type: 'entity.delete', entity: 'media', id: future.mediaId }, editor.user.id), hlc: formatHlc({ time: Date.UTC(2090, 0, 1), counter: 0, node: 'fast-phone' }) };
    sock.send({ t: 'ops', ops: [farAhead] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === farAhead.opId)).toMatchObject({ t: 'reject', code: 'clock-skew' });
    const ahead = { ...rawOp({ type: 'entity.delete', entity: 'media', id: future.mediaId }, editor.user.id), hlc: formatHlc({ time: Date.now() + MAX_CLOCK_SKEW_MS - 60_000, counter: 0, node: 'fast-phone' }) };
    sock.send({ t: 'ops', ops: [ahead] });
    expect(await sock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === ahead.opId)).toMatchObject({ t: 'ack' });
    sock.close();

    // The next daily runs keep both files for the full window, so the deletions can still be undone.
    advanceTime(2 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(backdated.storageKey)).not.toBeNull();
    advanceTime(MEDIA_PURGE_AFTER_MS - 4 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(backdated.storageKey)).not.toBeNull();
    expect(await env.MEDIA.head(future.storageKey)).not.toBeNull();
    expect(await serverOp(id, owner.user.id, { type: 'entity.restore', entity: 'media', id: backdated.mediaId })).toMatchObject({ kind: 'applied' });
    expect(await env.MEDIA.head(backdated.storageKey)).not.toBeNull();

    // After the window (as the server counts it) the still-deleted file goes, whatever its record's deletedAt says.
    advanceTime(4 * 24 * 3600_000);
    await runDurableObjectAlarm(stubOf(id));
    expect(await env.MEDIA.head(future.storageKey)).toBeNull();
    expect(await env.MEDIA.head(backdated.storageKey)).not.toBeNull();
  });
});
