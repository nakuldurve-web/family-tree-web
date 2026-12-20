/**
 * Property: no channel gives a member anything their projection hides.
 *
 * Random trees (seeded, so a failure can be replayed) are filled with people,
 * names, events, places, attributes (contact, special, ordinary, with pack
 * groups), notes and media with random audiences, privacy overrides, minors
 * with guardians, unions, parent links, ties and tombstones. Every free-text
 * value is a unique token. Members of every role (and claimants, who are
 * their node's 'self') then read the tree through every channel the server
 * has: the sync snapshot, live ops (including a contributor's suggestion),
 * catch-up after reconnecting, a fresh snapshot, JSON and GEDCOM exports,
 * media URLs, getTree, /me, invite previews of every node, and the error
 * bodies. A token in any of them must be one the member's projection held at
 * some point (projectState, the server's own oracle); and the test checks
 * that each tree really hides tokens from someone. All data is fictional.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { Audience, FieldGroup, OpBody } from '@ft/core';
import { mediaStorageKey, type ServerMessage } from '@ft/api-contract';
import { call, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, createTree, engineOf, headSeq, projectedFor, rawOp, serverOp } from './tree-helpers';

const TOKEN = /TOK\d+x[0-9a-f]{6}/g;

/** mulberry32: a small seeded PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Gen {
  private n = 0;
  constructor(readonly rand: () => number) {}
  token(): string {
    this.n += 1;
    return `TOK${this.n}x${Math.floor(this.rand() * 0xffffff).toString(16).padStart(6, '0')}`;
  }
  chance(p: number): boolean {
    return this.rand() < p;
  }
  int(n: number): number {
    return Math.floor(this.rand() * n);
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)] as T;
  }
}

const tokens = (s: string): Set<string> => new Set(s.match(TOKEN) ?? []);
const GROUPS: FieldGroup[] = ['names', 'dates', 'places', 'contact', 'attributes', 'special', 'media', 'notes', 'relationships'];

interface Cast {
  owner: SignedIn;
  members: Record<'admin' | 'editor' | 'contributor' | 'viewer' | 'claimant' | 'guardian', SignedIn>;
}

function audience(g: Gen, persons: string[]): Audience {
  const r = g.int(5);
  return r === 0 ? 'members' : r === 1 ? 'editors' : r === 2 ? 'admins' : r === 3 ? 'self' : { only: [g.pick(persons)] };
}

/** The random tree, as one batch of ops by the owner. P0 and P1 are adults (to be claimed), P2 a minor guarded by P1. */
function randomTree(g: Gen, cast: Cast, treeId: string, year: number): { ops: OpBody[]; persons: string[]; media: string[]; planted: string } {
  const ops: OpBody[] = [];
  const n = 6 + g.int(4);
  const persons = Array.from({ length: n }, (_, i) => `P${i}`);
  const authors = [cast.owner.user.id, cast.members.admin.user.id, cast.members.editor.user.id, cast.members.contributor.user.id, cast.members.claimant.user.id];
  const media: string[] = [];
  for (const [i, id] of persons.entries()) {
    const living = i <= 2 ? 'living' : g.chance(0.3) ? 'deceased' : 'living';
    const privacy: Partial<Record<FieldGroup, Audience>> = {};
    if (g.chance(0.4)) for (const grp of GROUPS) if (g.chance(0.3)) privacy[grp] = audience(g, persons);
    ops.push({
      type: 'entity.put',
      entity: 'person',
      value: {
        id,
        sex: g.pick(['female', 'male', 'unknown'] as const),
        living,
        createdBy: cast.owner.user.id,
        createdAt: Date.now(),
        ...(Object.keys(privacy).length ? { privacy } : {}),
        ...(i === 2 ? { managedBy: ['P1'] } : {}),
      },
    } as OpBody);
    ops.push({ type: 'entity.put', entity: 'name', value: { id: `${id}-n`, personId: id, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: g.token() }, { type: 'surname', value: g.token() }], primary: true } });
    const born = i === 2 ? year - 6 : g.chance(0.15) && living === 'living' && i > 2 ? year - 10 : 1940 + g.int(50);
    ops.push({ type: 'entity.put', entity: 'event', value: { id: `${id}-b`, personId: id, type: 'birth', date: { parts: { calendar: 'gregorian', year: born }, original: g.token() } } });
    if (g.chance(0.6)) {
      ops.push({ type: 'entity.put', entity: 'place', value: { id: `${id}-pl`, name: g.token() } });
      ops.push({ type: 'entity.put', entity: 'event', value: { id: `${id}-r`, personId: id, type: 'residence', placeId: `${id}-pl`, description: g.token() } });
    }
    const attrs: Array<[string, 'normal' | 'special']> = [
      ['contact.phone', 'normal'],
      ['india.gotra', 'special'],
      ['india.village', 'normal'],
    ];
    for (const [key, sensitivity] of attrs) {
      if (!g.chance(0.8)) continue;
      const aid = `${id}-${key.replace(".", "_")}`;
      const group = g.chance(0.25) ? g.pick(['names', 'dates', 'places', 'contact', 'attributes', 'special', 'notes'] as const) : undefined;
      ops.push({ type: 'entity.put', entity: 'attribute', value: { id: aid, personId: id, key, value: g.token(), sensitivity, ...(group ? { group } : {}) } });
      if (g.chance(0.15)) ops.push({ type: 'entity.delete', entity: 'attribute', id: aid });
    }
    for (let k = 0; k < 1 + g.int(2); k++) {
      const nid = `${id}-note${k}`;
      ops.push({
        type: 'entity.put',
        entity: 'note',
        value: { id: nid, personId: id, body: g.token(), authorUserId: g.pick(authors), createdAt: Date.now(), ...(g.chance(0.5) ? { audience: audience(g, persons) } : {}) },
      } as OpBody);
      if (g.chance(0.15)) ops.push({ type: 'entity.delete', entity: 'note', id: nid });
    }
    if (g.chance(0.6)) {
      const mid = crypto.randomUUID();
      media.push(mid);
      ops.push({
        type: 'entity.put',
        entity: 'media',
        value: {
          id: mid,
          kind: 'photo',
          storageKey: mediaStorageKey(treeId, mid),
          mime: 'image/png',
          bytes: 4,
          personIds: [id],
          caption: g.token(),
          uploadedBy: g.pick(authors),
          createdAt: Date.now(),
          ...(g.chance(0.5) ? { audience: audience(g, persons) } : {}),
        },
      } as OpBody);
      if (g.chance(0.15)) ops.push({ type: 'entity.delete', entity: 'media', id: mid });
    }
  }
  // Structure: P2 is P1's child; later people get an earlier parent; some unions and a tie.
  ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: 'L-P2', childId: 'P2', parentId: 'P1', kind: 'birth' } });
  for (let j = 3; j < n; j++) {
    if (g.chance(0.5)) ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: `L-P${j}`, childId: `P${j}`, parentId: `P${g.int(j)}`, kind: 'birth' } });
  }
  for (let i = 0; i + 1 < n; i += 2) {
    if (!g.chance(0.5)) continue;
    ops.push({
      type: 'entity.put',
      entity: 'union',
      value: { id: `U${i}`, partners: [`P${i}`, `P${i + 1}`], kind: 'marriage', status: 'current', start: { parts: { calendar: 'gregorian', year: 1990 }, original: g.token() } },
    });
  }
  ops.push({ type: 'entity.put', entity: 'tie', value: { id: 'T0', fromId: `P${n - 1}`, toId: 'P0', kind: 'godparent', label: g.token(), occasion: g.token() } });
  // Always one live photo only P0's claimant may see, so the media channel is never vacuous.
  const planted = crypto.randomUUID();
  media.push(planted);
  ops.push({
    type: 'entity.put',
    entity: 'media',
    value: {
      id: planted,
      kind: 'photo',
      storageKey: mediaStorageKey(treeId, planted),
      mime: 'image/png',
      bytes: 4,
      personIds: ['P0'],
      caption: g.token(),
      uploadedBy: cast.owner.user.id,
      createdAt: Date.now(),
      audience: { only: ['P0'] },
    },
  } as OpBody);
  return { ops, persons, media, planted };
}

async function claim(treeId: string, owner: SignedIn, who: SignedIn, personId: string): Promise<void> {
  const id = `claim-${personId}`;
  expect(await serverOp(treeId, who.user.id, { type: 'claim.request', claim: { id, personId, userId: who.user.id, status: 'pending', requestedAt: Date.now() } })).toMatchObject({ kind: 'applied' });
  expect(await serverOp(treeId, owner.user.id, { type: 'claim.decide', id, status: 'approved' })).toMatchObject({ kind: 'applied' });
}

async function reached(sock: RawSocket, seq: number): Promise<void> {
  await vi.waitFor(
    () => {
      const ok = sock.messages.some((m: ServerMessage) => (m.t === 'ops' && m.ops.some((o) => o.seq >= seq)) || (m.t === 'snapshot' && m.seq >= seq));
      if (!ok) throw new Error(`socket not at seq ${seq} yet: ${sock.frames.map((f) => f.slice(0, 120)).join(' | ')} closed=${JSON.stringify(sock.closed)}`);
    },
    { timeout: 5000, interval: 5 },
  );
}

async function runSeed(seed: number): Promise<void> {
  const g = new Gen(prng(seed));
  const year = new Date().getUTCFullYear();
  const owner = await signIn();
  const cast: Cast = {
    owner,
    members: {
      admin: await signIn(),
      editor: await signIn(),
      contributor: await signIn(),
      viewer: await signIn(),
      claimant: await signIn(),
      guardian: await signIn(),
    },
  };
  const treeId = await createTree(owner);
  const roles = { admin: 'admin', editor: 'editor', contributor: 'contributor', viewer: 'viewer', claimant: 'viewer', guardian: 'contributor' } as const;
  for (const [k, role] of Object.entries(roles)) await addMember(treeId, cast.members[k as keyof typeof roles], role);
  const tree = randomTree(g, cast, treeId, year);
  const applied = await serverOp(treeId, owner.user.id, { type: 'batch', ops: tree.ops });
  expect(applied, `seed ${seed}: the random tree must apply: ${JSON.stringify(applied)}`).toMatchObject({ kind: 'applied' });
  for (const m of tree.media) await env.MEDIA.put(mediaStorageKey(treeId, m), 'fake', { httpMetadata: { contentType: 'image/png' } });
  await claim(treeId, owner, cast.members.claimant, 'P0');
  await claim(treeId, owner, cast.members.guardian, 'P1');

  const who = Object.entries(cast.members) as Array<[string, SignedIn]>;
  /** Tokens each member's projection has held at some point. */
  const allowed = new Map<string, Set<string>>(who.map(([k]) => [k, new Set<string>()]));
  const everything = new Set<string>();
  const checkpoint = async (): Promise<void> => {
    for (const t of tokens(JSON.stringify(await engineOf(treeId, (e) => e.state)))) everything.add(t);
    for (const [k, m] of who) for (const t of tokens(JSON.stringify(await projectedFor(treeId, m.user.id)))) allowed.get(k)?.add(t);
  };
  const leaks = (k: string, text: string): string[] => [...tokens(text)].filter((t) => !allowed.get(k)?.has(t));
  await checkpoint();

  // 1. Snapshots, then live ops (with a contributor's suggestion), on open sockets.
  const socks = new Map<string, RawSocket>();
  for (const [k, m] of who) {
    const s = await RawSocket.open(treeId, m);
    await s.hello();
    socks.set(k, s);
  }
  let connected = true;
  const live = async (actor: string, body: OpBody): Promise<void> => {
    expect(await serverOp(treeId, actor, body), JSON.stringify(body).slice(0, 200)).toMatchObject({ kind: 'applied' });
    const seq = await headSeq(treeId);
    if (connected) for (const s of socks.values()) await reached(s, seq);
    await checkpoint();
  };
  const somebody = (): string => g.pick(tree.persons);
  await live(owner.user.id, { type: 'entity.put', entity: 'attribute', value: { id: 'live-contact', personId: somebody(), key: 'contact.email', value: g.token(), sensitivity: 'normal' } });
  await live(owner.user.id, { type: 'entity.put', entity: 'note', value: { id: 'live-note', personId: somebody(), body: g.token(), authorUserId: owner.user.id, createdAt: Date.now(), audience: audience(g, tree.persons) } } as OpBody);
  await live(owner.user.id, { type: 'entity.put', entity: 'attribute', value: { id: 'live-special', personId: 'P0', key: 'india.religion', value: g.token(), sensitivity: 'special' } });
  // A contributor's op becomes a suggestion: editors see it redacted, the author verbatim, viewers not at all.
  const contrib = socks.get('contributor') as RawSocket;
  const proposal = rawOp({ type: 'entity.put', entity: 'attribute', value: { id: 'sug-contact', personId: somebody(), key: 'contact.fax', value: g.token(), sensitivity: 'normal' } }, cast.members.contributor.user.id);
  contrib.send({ t: 'ops', ops: [proposal] });
  expect(await contrib.next((m) => (m.t === 'suggested' || m.t === 'reject') && m.opId === proposal.opId)).toMatchObject({ t: 'suggested' });
  const sugSeq = await headSeq(treeId);
  for (const s of socks.values()) await reached(s, sugSeq);
  await checkpoint();

  // 2. Catch-up: disconnect, more ops, reconnect from the last seq held.
  const lastSeq = await headSeq(treeId);
  for (const s of socks.values()) s.close();
  connected = false;
  await live(owner.user.id, { type: 'entity.put', entity: 'attribute', value: { id: 'late-contact', personId: somebody(), key: 'contact.telegram', value: g.token(), sensitivity: 'normal' } });
  await live(owner.user.id, { type: 'entity.delete', entity: 'note', id: 'live-note' });
  await live(owner.user.id, { type: 'entity.patch', entity: 'event', id: 'P0-b', patch: { description: g.token() } });

  for (const [k, m] of who) {
    const s = socks.get(k) as RawSocket;
    expect(leaks(k, s.frames.join('\n')), `seed ${seed}: ${k} snapshot and live ops`).toEqual([]);
    const again = await RawSocket.open(treeId, m);
    await again.hello(lastSeq);
    await reached(again, await headSeq(treeId));
    expect(leaks(k, again.frames.join('\n')), `seed ${seed}: ${k} catch-up`).toEqual([]);
    again.close();
    const fresh = await RawSocket.open(treeId, m);
    await fresh.hello(null);
    expect(leaks(k, fresh.frames.join('\n')), `seed ${seed}: ${k} fresh snapshot`).toEqual([]);
    fresh.close();

    // 3. Exports.
    for (const format of ['json', 'gedcom'] as const) {
      const r = await call('exportTree', { auth: m.web, params: { id: treeId }, query: { format } });
      expect(r.status).toBe(200);
      expect(leaks(k, r.text), `seed ${seed}: ${k} ${format} export`).toEqual([]);
    }
    // 4. Tree summaries.
    expect(leaks(k, (await call('getTree', { auth: m.web, params: { id: treeId } })).text)).toEqual([]);
    expect(leaks(k, (await call('me', { auth: m.web })).text)).toEqual([]);

    // 5. Media URLs: exactly the live items of the member's projection; the refusal is the same as for a missing item.
    const projected = await projectedFor(treeId, m.user.id);
    const missing = await call('mediaUrl', { auth: m.web, params: { id: treeId, mediaId: crypto.randomUUID() } });
    for (const mid of tree.media) {
      const r = await call('mediaUrl', { auth: m.web, params: { id: treeId, mediaId: mid } });
      const item = projected.media[mid];
      const expected = item !== undefined && item.deletedAt === undefined;
      expect(r.status === 200, `seed ${seed}: ${k} media ${mid} (visible: ${expected})`).toBe(expected);
      if (!expected) expect(r.text).toBe(missing.text);
    }
  }

  // 6. Invite previews of every node, for every role: the label is a name that role sees, never a minor's.
  const asRole = { viewer: 'viewer', contributor: 'contributor', editor: 'editor', admin: 'admin' } as const;
  for (const personId of tree.persons) {
    for (const [role, k] of Object.entries(asRole) as Array<['viewer' | 'contributor' | 'editor' | 'admin', keyof Cast['members']]>) {
      const created = await call('createInvite', { auth: owner.web, params: { id: treeId }, body: { role, personId } });
      if (created.status !== 200) continue; // a minor or a claimed node cannot be invited
      const preview = await call('previewInvite', { params: { code: created.ok().code } });
      // The reference member of this role holds no claim (viewer, contributor, editor, admin).
      expect(leaks(k, preview.text), `seed ${seed}: preview of ${personId} as ${role}`).toEqual([]);
    }
  }
  const minorInvite = await call('createInvite', { auth: owner.web, params: { id: treeId }, body: { role: 'viewer', personId: 'P2' } });
  minorInvite.error('validation-failed');

  // 7. The removal-request form says nothing either way.
  const removal = await call('removalRequest', {
    body: { treeHint: treeId, personDescription: 'A fictional person', requesterName: 'Fictional Requester', requesterContact: 'requester@example.test', reason: 'Fictional reason' },
  });
  expect(Object.keys(removal.ok())).toEqual(['requestId']);

  // Not vacuous: something is hidden from the viewer, and the claimant sees their node's special field that admins do not.
  const hiddenFromViewer = [...everything].filter((t) => !allowed.get('viewer')?.has(t));
  expect(hiddenFromViewer.length, `seed ${seed}`).toBeGreaterThan(0);
  const religion = (await engineOf(treeId, (e) => e.state.attributes['live-special']?.value)) as string;
  expect(allowed.get('claimant')?.has(religion)).toBe(true);
  expect(allowed.get('admin')?.has(religion)).toBe(false);
  expect((await projectedFor(treeId, cast.members.claimant.user.id)).media[tree.planted]).toBeDefined();
  expect((await projectedFor(treeId, cast.members.viewer.user.id)).media[tree.planted]).toBeUndefined();
}

describe('no channel leaks what a projection hides (random trees)', () => {
  for (const seed of [11, 4242, 90210]) {
    it(`seed ${seed}`, () => runSeed(seed), 60_000);
  }
});
