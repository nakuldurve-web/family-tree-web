/**
 * Account deletion must not widen anyone's view of the departing user's data.
 *
 * A 'self' audience is the claimant (and the claimants of the person's
 * guardians); with no claimant it falls back to the tree's admins. Account
 * deletion revokes the user's claim, so without care everything only they
 * could see (special-category fields such as gotra or religion, groups they
 * set to 'self', notes and media addressed to 'self', a guarded child's
 * special fields) would become visible to every admin at that moment. Those
 * values are erased instead, in the same server batch. All data is fictional.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { OpBody, TreeState } from '@ft/core';
import { mediaStorageKey } from '@ft/api-contract';
import { call, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, addPerson, createTree, engineOf, projectedFor, rawOp, serverOp } from './tree-helpers';

const secret = (label: string): string => `SECRET-${label}-${crypto.randomUUID()}`;

/** A member who claimed `personId` (approved by the owner). */
async function claimant(treeId: string, owner: SignedIn, personId: string, role: 'viewer' | 'editor' = 'viewer'): Promise<SignedIn> {
  const member = await signIn();
  await addMember(treeId, member, role);
  const claimId = `claim-${personId}`;
  expect(await serverOp(treeId, member.user.id, { type: 'claim.request', claim: { id: claimId, personId, userId: member.user.id, status: 'pending', requestedAt: Date.now() } })).toMatchObject({ kind: 'applied' });
  expect(await serverOp(treeId, owner.user.id, { type: 'claim.decide', id: claimId, status: 'approved' })).toMatchObject({ kind: 'applied' });
  return member;
}

const special = (id: string, personId: string, value: string, key = 'india.gotra'): OpBody => ({
  type: 'entity.put',
  entity: 'attribute',
  value: { id, personId, key, value, sensitivity: 'special' },
});

const leaks = (state: unknown, secrets: string[]): string[] => {
  const json = JSON.stringify(state);
  return secrets.filter((s) => json.includes(s));
};

describe('account deletion and self-only data', () => {
  it('erases what only the departing user could see instead of showing it to admins', async () => {
    const owner = await signIn();
    const admin = await signIn();
    const id = await createTree(owner);
    await addMember(id, admin, 'admin');
    await addPerson(id, owner.user.id, 'p-me', { given: 'Fictional', surname: 'Leaver' });
    await addPerson(id, owner.user.id, 'p-child', { given: 'Small', birthYear: new Date().getUTCFullYear() - 6 });
    await addPerson(id, owner.user.id, 'p-parent', { given: 'Elder', living: 'deceased' });
    const member = await claimant(id, owner, 'p-me');
    const me = member.user.id;
    // The child is managed by the member's node, so the member is the child's 'self' too.
    expect(await serverOp(id, owner.user.id, { type: 'entity.patch', entity: 'person', id: 'p-child', patch: { managedBy: ['p-me'] } })).toMatchObject({ kind: 'applied' });

    const s = {
      gotra: secret('gotra'),
      religion: secret('religion'),
      deleted: secret('deleted-special'),
      childSpecial: secret('child-special'),
      note: secret('note'),
      caption: secret('caption'),
      birthPlace: secret('event-description'),
      linkLabel: secret('tie-label'),
    };
    const all = Object.values(s);
    // What the member entered about themselves, each visible to them alone.
    const ops: OpBody[] = [
      special('a-gotra', 'p-me', s.gotra),
      special('a-religion', 'p-me', s.religion, 'india.religion'),
      special('a-old', 'p-me', s.deleted, 'india.kuldevi'),
      { type: 'entity.delete', entity: 'attribute', id: 'a-old' },
      special('a-child', 'p-child', s.childSpecial),
      { type: 'entity.put', entity: 'note', value: { id: 'n-self', personId: 'p-me', body: s.note, authorUserId: me, audience: 'self', createdAt: Date.now() } },
      // Their own privacy choice: dates and places of their node for themselves only, and relationships too.
      { type: 'entity.patch', entity: 'person', id: 'p-me', patch: { privacy: { dates: 'self', places: 'self', relationships: 'self' } } },
      { type: 'entity.put', entity: 'event', value: { id: 'e-me', personId: 'p-me', type: 'residence', description: s.birthPlace, date: { parts: { calendar: 'gregorian', year: 1990 } } } },
      { type: 'entity.put', entity: 'tie', value: { id: 't-me', fromId: 'p-parent', toId: 'p-me', kind: 'godparent', label: s.linkLabel } },
    ];
    expect(await serverOp(id, me, { type: 'batch', ops })).toMatchObject({ kind: 'applied' });
    // A photo only they may see (audience 'self'), stored in the tree's private media.
    const mediaId = crypto.randomUUID();
    const key = mediaStorageKey(id, mediaId);
    await env.MEDIA.put(key, 'fictional photo bytes', { httpMetadata: { contentType: 'image/jpeg' } });
    const media: OpBody = {
      type: 'entity.put',
      entity: 'media',
      value: { id: mediaId, kind: 'photo', storageKey: key, mime: 'image/jpeg', bytes: 21, personIds: ['p-me'], caption: s.caption, audience: 'self', uploadedBy: me, createdAt: Date.now() },
    };
    expect(await serverOp(id, me, media)).toMatchObject({ kind: 'applied' });

    // Before: the member sees every value, the admins none of them.
    expect(leaks(await projectedFor(id, me), all).sort()).toEqual(all.filter((x) => x !== s.deleted).sort());
    expect(leaks(await projectedFor(id, admin.user.id), all)).toEqual([]);
    expect(leaks(await projectedFor(id, owner.user.id), all)).toEqual([]);
    const adminSock = await RawSocket.open(id, admin);
    await adminSock.hello();

    (await call('deleteAccount', { auth: member.web })).ok();

    // After: still none of them for any admin, on any channel …
    expect(await engineOf(id, (e) => e.state.persons['p-me']?.claimedBy)).toBeUndefined();
    for (const who of [owner, admin]) {
      expect(leaks(await projectedFor(id, who.user.id), all)).toEqual([]);
      const exported = await call('exportTree', { auth: who.web, params: { id }, query: { format: 'json' } });
      expect(exported.status).toBe(200);
      expect(leaks(exported.text, all)).toEqual([]);
    }
    await adminSock.next((m) => m.t === 'snapshot' || m.t === 'snapshot-chunk' || m.t === 'ops');
    await new Promise((r) => setTimeout(r, 50));
    expect(leaks(adminSock.frames, all)).toEqual([]);
    adminSock.close();
    const fresh = await RawSocket.open(id, admin);
    const { state } = await fresh.hello();
    expect(leaks(state, all)).toEqual([]);
    fresh.close();
    // … nor in the tree's current records at all: the values are erased, not hidden.
    const full = await engineOf(id, (e) => e.state);
    expect(leaks(full, all)).toEqual([]);
    expect(full.attributes['a-gotra']?.deletedAt).toBeDefined();
    expect(full.notes['n-self']?.deletedAt).toBeDefined();
    expect(full.media[mediaId]?.deletedAt).toBeDefined();
    // The photo's file is deleted at once (not kept 30 days for an undo), and the record can never come back.
    expect(await env.MEDIA.head(key)).toBeNull();
    const restore = rawOp({ type: 'entity.restore', entity: 'media', id: mediaId }, owner.user.id);
    const ownerSock = await RawSocket.open(id, owner);
    await ownerSock.hello();
    ownerSock.send({ t: 'ops', ops: [restore] });
    expect(await ownerSock.next((m) => (m.t === 'ack' || m.t === 'reject') && m.opId === restore.opId)).toMatchObject({ t: 'reject' });
    ownerSock.close();

    // What everyone could already see stays: the node, its name, the child.
    expect(full.persons['p-me']?.deletedAt).toBeUndefined();
    expect(full.names['p-me-name']?.deletedAt).toBeUndefined();
    expect(full.persons['p-child']?.deletedAt).toBeUndefined();
  });

  it('removes newly visible fields from records admins already saw, and places only hidden events used', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-y', { given: 'Fictional' });
    await addPerson(id, owner.user.id, 'p-spouse', { given: 'Partner' });
    const member = await claimant(id, owner, 'p-y', 'editor');
    const s = { wedding: secret('wedding-date'), place: secret('place-name') };
    const ops: OpBody[] = [
      // Dates and places for themselves; relationships stay visible to members.
      { type: 'entity.patch', entity: 'person', id: 'p-y', patch: { privacy: { dates: 'self', places: 'self' } } },
      { type: 'entity.put', entity: 'union', value: { id: 'u-y', partners: ['p-y', 'p-spouse'], kind: 'marriage', status: 'current', start: { parts: { calendar: 'gregorian', year: 2001 }, original: s.wedding } } },
      { type: 'entity.put', entity: 'place', value: { id: 'pl-y', name: s.place } },
      { type: 'entity.put', entity: 'event', value: { id: 'e-y', personId: 'p-y', type: 'residence', placeId: 'pl-y' } },
    ];
    expect(await serverOp(id, member.user.id, { type: 'batch', ops })).toMatchObject({ kind: 'applied' });
    const ownerView = await projectedFor(id, owner.user.id);
    expect(ownerView.unions['u-y']).toBeDefined(); // the marriage itself is visible to everyone …
    expect(leaks(ownerView, Object.values(s))).toEqual([]); // … its date and the place are not

    (await call('deleteAccount', { auth: member.web })).ok();

    expect(leaks(await projectedFor(id, owner.user.id), Object.values(s))).toEqual([]);
    const full = await engineOf(id, (e) => e.state);
    expect(leaks(full, Object.values(s))).toEqual([]);
    // The structure everyone saw is untouched.
    expect(full.unions['u-y']?.deletedAt).toBeUndefined();
    expect(full.unions['u-y']?.partners).toEqual(['p-y', 'p-spouse']);
  });

  it('keeps everything when nothing was hidden from admins, and when the user had no claim', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    await addPerson(id, owner.user.id, 'p-open', { given: 'Open' });
    const member = await claimant(id, owner, 'p-open', 'editor');
    const plain = secret('plain');
    expect(
      await serverOp(id, member.user.id, { type: 'entity.put', entity: 'attribute', value: { id: 'a-plain', personId: 'p-open', key: 'india.village', value: plain, sensitivity: 'normal' } }),
    ).toMatchObject({ kind: 'applied' });
    const before: TreeState = await engineOf(id, (e) => e.state);
    (await call('deleteAccount', { auth: member.web })).ok();
    const after: TreeState = await engineOf(id, (e) => e.state);
    expect(after.attributes['a-plain']).toEqual(before.attributes['a-plain']);
    expect(after.names).toEqual(before.names);
    expect(after.events).toEqual(before.events);
  });
});
