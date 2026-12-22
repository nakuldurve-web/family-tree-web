/**
 * Authorization and privacy rules found by the server's security and privacy reviews:
 * 1. authorship fields cannot be forged or changed;
 * 2. editors cannot write blind (records outside their projection) and cannot change the
 *    visibility-deciding fields of any minor;
 * 3. claim.request refusals do not tell a person's claim, minor or existence status apart;
 * 4. a person whose approved claim ended keeps their 'self' data from the admins;
 * 5. member.remove releases the member's approved claims, with an exact inverse.
 */
import { describe, expect, it } from 'vitest';
import {
  CLAIM_UNAVAILABLE,
  PERSON_TERM_PATH,
  OpError,
  applyOp,
  applyOps,
  authorize,
  canSee,
  createVisibility,
  projectState,
  validateState,
  type MediaItem,
  type Note,
  type OpBody,
  type TreeState,
} from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, ctx, deepFreeze, event, expectOpError, family, gdate, name, person, put, withMember } from './helpers';

const ED = 'u-ed';
const ADMIN = 'u-admin';

const photo = (id: string, personIds: string[], extra: Partial<MediaItem> = {}): MediaItem => ({
  id,
  kind: 'photo',
  storageKey: `k-${id}`,
  mime: 'image/jpeg',
  bytes: 1,
  personIds,
  uploadedBy: OWNER,
  createdAt: NOW,
  ...extra,
});
const note = (id: string, personId: string | undefined, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  ...(personId !== undefined ? { personId } : {}),
  body,
  authorUserId: OWNER,
  createdAt: NOW,
  ...extra,
});
const patch = (entity: string, id: string, p: Record<string, unknown>, unset?: string[]): OpBody =>
  ({ type: 'entity.patch', entity, id, patch: p, ...(unset ? { unset } : {}) }) as unknown as OpBody;
const del = (entity: string, id: string): OpBody => ({ type: 'entity.delete', entity, id }) as unknown as OpBody;
const restore = (entity: string, id: string): OpBody => ({ type: 'entity.restore', entity, id }) as unknown as OpBody;

/**
 * family() plus:
 * - kid: guarded by me (claimed by u-me); kid2: guarded by dad (claimed by the editor u-ed);
 * - orphan: a minor by birth (2016) with no guardian and no claimant, whose attributes, media,
 *   notes and dates are shown to members by override (so editors can see them);
 * - g2 guards ward2, nobody claimed; loose: an unclaimed adult; bro: never claimed (a pending
 *   claim by u-v); teen: born 2008-06-01, an adult on TODAY but a minor on 2026-01-01.
 * Members: u-admin, u-ed (editor, dad), u-me (contributor, me), u-v (viewer), u-x (contributor).
 */
function tree(): TreeState {
  let s = apply(
    family(),
    put('person', person('kid', { managedBy: ['me'] })),
    put('person', person('kid2', { managedBy: ['dad'] })),
    put('person', person('orphan', { privacy: { attributes: 'members', media: 'members', notes: 'members', dates: 'members' } })),
    put('event', event('e-orphan', 'orphan', 'birth', gdate(2016, 4, 4))),
    put('person', person('teen', { privacy: { dates: 'members' } })),
    put('event', event('e-teen', 'teen', 'birth', gdate(2008, 6, 1))),
    put('person', person('g2')),
    put('person', person('ward2', { managedBy: ['g2'] })),
    put('person', person('loose')),
    put('place', { id: 'pl-hidden', name: 'HiddenPlace' }),
    put('place', { id: 'pl-open', name: 'OpenPlace' }),
    put('event', event('e-kid-res', 'kid', 'residence', undefined, { placeId: 'pl-hidden' })),
    put('event', event('e-bro-res', 'bro', 'residence', undefined, { placeId: 'pl-open' })),
    put('attribute', attr('a-bro-gotra', 'bro', 'india.gotra', 'BroGotra', { sensitivity: 'special' })),
    put('attribute', attr('a-bro-native', 'bro', 'india.native', 'BroNative')),
    put('attribute', attr('a-me-gotra', 'me', 'india.gotra', 'MyGotra', { sensitivity: 'special' })),
    put('attribute', attr('a-orphan-native', 'orphan', 'india.native', 'OrphanNative')),
    put('note', note('nt-orphan', 'orphan', 'OrphanNote')),
    put('note', note('nt-orphan-ed', 'orphan', 'EditorsOrphanNote', { authorUserId: ED })),
    put('media', photo('m-orphan', ['orphan'], { caption: 'OrphanPhoto' })),
    put('media', photo('m-me-self', ['me'], { audience: 'self', caption: 'MeSelfPhoto', uploadedBy: 'u-me' })),
    put('note', note('nt-me-self', 'me', 'MeSelfNote', { audience: 'self', authorUserId: 'u-me' })),
  );
  s = withMember(s, ADMIN, 'admin');
  s = withMember(s, ED, 'editor', 'dad');
  s = withMember(s, 'u-me', 'contributor', 'me');
  s = withMember(s, 'u-v', 'viewer');
  s = withMember(s, 'u-x', 'contributor');
  s = apply(s, { type: 'claim.request', claim: { id: 'c-v-bro', personId: 'bro', userId: 'u-v', status: 'pending', requestedAt: NOW } });
  return deepFreeze(s);
}

const kind = (s: TreeState, actor: string, body: OpBody, today = TODAY): string => authorize(s, actor, body, today).kind;
const seen = (s: TreeState, viewer: string): string => JSON.stringify(projectState(s, viewer, TODAY));

// ───────────── 1. authorship ─────────────

describe('authorship cannot be forged', () => {
  it('applyOp refuses to patch or unset authorship fields, for anyone', () => {
    const s = tree();
    expectOpError(() => applyOp(s, patch('person', 'loose', { createdBy: ED }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, patch('media', 'm-orphan', { uploadedBy: ED }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, patch('note', 'nt-orphan', { authorUserId: ED }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, patch('note', 'nt-orphan', {}, ['authorUserId']), ctx()), 'invalid');
    for (const actor of [OWNER, ADMIN, ED, 'u-x']) {
      expect(kind(s, actor, patch('note', 'nt-orphan', { authorUserId: actor }))).toBe('deny');
      expect(kind(s, actor, patch('person', 'loose', { createdBy: actor }))).toBe('deny');
      expect(kind(s, actor, patch('media', 'm-orphan', { uploadedBy: actor }))).toBe('deny');
    }
  });

  it('a new record must name its creator as the author, for every role (no suggestion either)', () => {
    const s = tree();
    for (const actor of [OWNER, ADMIN, ED, 'u-x', 'u-me']) {
      const other = actor === OWNER ? ED : OWNER;
      expect(kind(s, actor, put('note', note('nt-new', 'me', 'x', { authorUserId: other }))), actor).toBe('deny');
      expect(kind(s, actor, put('media', photo('m-new', ['me'], { uploadedBy: other }))), actor).toBe('deny');
      expect(kind(s, actor, put('person', person('p-new', { createdBy: other }))), actor).toBe('deny');
      expect(kind(s, actor, put('attribute', attr('a-new', 'me', 'india.gotra', 'g', { sensitivity: 'special', consent: { grantedBy: other, at: NOW } }))), actor).toBe('deny');
    }
    expect(kind(s, OWNER, put('note', note('nt-new', 'me', 'x')))).toBe('allow');
    expect(kind(s, ED, put('note', note('nt-new', 'loose', 'x', { authorUserId: ED })))).toBe('allow');
    expect(kind(s, ED, put('media', photo('m-new', ['loose'], { uploadedBy: ED })))).toBe('allow');
    expect(kind(s, ED, put('person', person('p-new', { createdBy: ED })))).toBe('allow');
    expect(kind(s, 'u-x', put('person', person('p-new', { createdBy: 'u-x' })))).toBe('suggest');
    expect(kind(s, 'u-me', put('note', note('nt-new', 'me', 'x', { authorUserId: 'u-me' })))).toBe('allow');
    // Consent can only be given (or re-given) in one's own name.
    expect(kind(s, ED, patch('attribute', 'a-bro-native', { consent: { grantedBy: OWNER, at: NOW } }))).toBe('deny');
    expect(kind(s, ED, patch('attribute', 'a-bro-native', { consent: { grantedBy: ED, at: NOW } }))).toBe('allow');
  });

  it('a suggestion is authored by its creator, and its ops must be authored by them too', () => {
    const s = tree();
    const sug = (author: string, ops: OpBody[]): OpBody => ({ type: 'suggestion.create', suggestion: { id: 's-new', authorUserId: author, ops, status: 'pending', createdAt: NOW } });
    expect(kind(s, ADMIN, sug('u-x', [put('person', person('p-new', { createdBy: 'u-x' }))]))).toBe('deny');
    expect(kind(s, OWNER, sug('u-x', [put('person', person('p-new', { createdBy: 'u-x' }))]))).toBe('deny');
    expect(kind(s, 'u-x', sug('u-x', [put('note', note('nt-new', 'me', 'x'))]))).toBe('deny');
    expect(kind(s, 'u-x', sug('u-x', [{ type: 'batch', ops: [put('person', person('p-new', { createdBy: 'u-x' }))] }]))).toBe('allow');
  });

  it("approving a suggestion checks authorship against the suggestion's author, not the approver", () => {
    const ops = [put('person', person('p-new', { createdBy: 'u-x' })), put('note', note('nt-new', 'p-new', 'hello', { authorUserId: 'u-x' }))];
    const s = apply(
      tree(),
      { type: 'suggestion.create', suggestion: { id: 's-ok', authorUserId: 'u-x', ops, status: 'pending', createdAt: NOW } },
      // A record built without authorize (a forged log entry): its op is authored by someone else.
      { type: 'suggestion.create', suggestion: { id: 's-forged', authorUserId: 'u-x', ops: [put('note', note('nt-f', 'me', 'f'))], status: 'pending', createdAt: NOW } },
    );
    const approve = (id: string): OpBody => ({ type: 'suggestion.decide', id, status: 'approved' });
    for (const actor of [OWNER, ADMIN, ED]) {
      expect(kind(s, actor, approve('s-ok')), actor).toBe('allow');
      expect(kind(s, actor, approve('s-forged')), actor).toBe('deny');
    }
    const r = applyOp(s, approve('s-ok'), ctx(ED));
    expect(r.state.notes['nt-new']?.authorUserId).toBe('u-x');
  });

  it('stored inverses keep their recorded authors', () => {
    const s0 = tree();
    const merged = applyOp(s0, { type: 'person.merge', keepId: 'loose', mergeId: 'bro' }, ctx(ADMIN));
    const [unmerge] = merged.inverse;
    expect(kind(merged.state, ADMIN, unmerge as OpBody)).toBe('allow');
    const deleted = apply(s0, del('note', 'nt-orphan'));
    expect(kind(deleted, ED, restore('note', 'nt-orphan'))).toBe('allow');
    expect(applyOp(deleted, restore('note', 'nt-orphan'), ctx(ED)).state.notes['nt-orphan']?.authorUserId).toBe(OWNER);
  });
});

// ───────────── 2. blind writes and minors ─────────────

describe('editors cannot write records they cannot see', () => {
  it('patch, delete and restore need the record in the editor\'s projection', () => {
    const s = tree();
    // bro's special attributes fall back to admins (nobody claimed bro): hidden from the editor.
    expect(seen(s, ED)).not.toContain('BroGotra');
    expect(kind(s, ED, patch('attribute', 'a-bro-gotra', { value: 'Tampered' }))).toBe('deny');
    expect(kind(s, ED, del('attribute', 'a-bro-gotra'))).toBe('deny');
    const tomb = apply(s, del('attribute', 'a-bro-gotra'));
    expect(kind(tomb, ED, restore('attribute', 'a-bro-gotra'))).toBe('deny');
    // Owners and admins keep their powers; visible records stay editable.
    expect(kind(s, ADMIN, patch('attribute', 'a-bro-gotra', { value: 'x' }))).toBe('allow');
    expect(kind(tomb, OWNER, restore('attribute', 'a-bro-gotra'))).toBe('allow');
    expect(kind(s, ED, patch('attribute', 'a-bro-native', { value: 'x' }))).toBe('allow');
    expect(kind(s, ED, del('attribute', 'a-bro-native'))).toBe('allow');
    expect(kind(apply(s, del('attribute', 'a-bro-native')), ED, restore('attribute', 'a-bro-native'))).toBe('allow');
  });

  it('notes, media and places follow the same rule', () => {
    const s = tree();
    expect(kind(s, ED, patch('note', 'nt-me-self', { body: 'x' }))).toBe('deny');
    expect(kind(s, ED, patch('media', 'm-me-self', { caption: 'x' }))).toBe('deny');
    // pl-hidden is used only by an event of kid (a minor whose dates are admins-only).
    expect(seen(s, ED)).not.toContain('HiddenPlace');
    expect(kind(s, ED, patch('place', 'pl-hidden', { name: 'x' }))).toBe('deny');
    expect(kind(s, ED, del('place', 'pl-hidden'))).toBe('deny');
    expect(kind(s, ED, patch('place', 'pl-open', { name: 'x' }))).toBe('allow');
    expect(kind(s, ADMIN, patch('place', 'pl-hidden', { name: 'x' }))).toBe('allow');
  });

  it('a missing record is refused like a hidden one, unless the same body creates it', () => {
    const s = tree();
    const hidden = authorize(s, ED, patch('attribute', 'a-bro-gotra', { value: 'x' }), TODAY);
    const missing = authorize(s, ED, patch('attribute', 'a-nope', { value: 'x' }), TODAY);
    expect(missing).toEqual(hidden);
    const created = put('attribute', attr('a-new', 'loose', 'india.native', 'v'));
    expect(kind(s, ED, { type: 'batch', ops: [created, patch('attribute', 'a-new', { value: 'w' }), del('attribute', 'a-new')] })).toBe('allow');
  });

  it('an editor cannot rewrite hidden records through a forged person.unmerge', () => {
    const s = tree();
    const cur = s.attributes['a-bro-gotra'];
    if (!cur) throw new Error('fixture');
    const body = { type: 'person.unmerge', keepId: 'loose', mergeId: 'g2', restore: { attribute: [{ ...cur, value: 'Tampered' }] } } as unknown as OpBody;
    expect(kind(s, ED, body)).toBe('deny');
    const n = s.notes['nt-me-self'];
    if (!n) throw new Error('fixture');
    expect(kind(s, ED, { type: 'person.unmerge', keepId: 'loose', mergeId: 'g2', restore: { note: [{ ...n, body: 'x' }] } } as unknown as OpBody)).toBe('deny');
  });

  it('an editor can still undo their own merge of people whose records they can see', () => {
    const s = tree();
    const r = applyOp(s, { type: 'person.merge', keepId: 'loose', mergeId: 'gm' }, ctx(ED));
    expect(kind(r.state, ED, r.inverse[0] as OpBody)).toBe('allow');
  });
});

describe("editors cannot change the visibility-deciding fields of any minor", () => {
  it('person fields of a minor nobody guards or claims', () => {
    const s = tree();
    for (const p of [{ privacy: { special: 'members' } }, { living: 'deceased' }, { managedBy: ['loose'] }]) {
      expect(kind(s, ED, patch('person', 'orphan', p)), JSON.stringify(p)).toBe('deny');
    }
    expect(kind(s, ED, patch('person', 'orphan', {}, ['privacy']))).toBe('deny');
    expect(kind(s, ED, patch('person', 'ward2', {}, ['managedBy']))).toBe('deny');
    expect(kind(s, ED, patch('person', 'orphan', { sex: 'female' }))).toBe('allow');
    expect(kind(s, OWNER, patch('person', 'orphan', { living: 'deceased' }))).toBe('allow');
    expect(kind(s, ADMIN, patch('person', 'orphan', { privacy: { special: 'members' } }))).toBe('allow');
  });

  it("an editor who is the minor's 'self' (guardian's claimant) still manages them", () => {
    const s = tree();
    expect(kind(s, ED, patch('person', 'kid2', { privacy: { names: 'admins' } }))).toBe('allow');
  });

  it('birth events of a minor', () => {
    const s = tree();
    expect(kind(s, ED, patch('event', 'e-orphan', { date: gdate(1950) }))).toBe('deny');
    expect(kind(s, ED, patch('event', 'e-orphan', { type: 'residence' }))).toBe('deny');
    expect(kind(s, ED, del('event', 'e-orphan'))).toBe('deny');
    expect(kind(s, ED, patch('event', 'e-orphan', { description: 'born at home' }))).toBe('allow');
  });

  it("a minor's attributes, media and notes", () => {
    const s = tree();
    expect(seen(s, ED)).toContain('OrphanNative');
    for (const p of [{ key: 'custom.x' }, { sensitivity: 'special' }, { group: 'names' }, { personId: 'loose' }]) {
      expect(kind(s, ED, patch('attribute', 'a-orphan-native', p)), JSON.stringify(p)).toBe('deny');
    }
    expect(kind(s, ED, patch('attribute', 'a-orphan-native', { value: 'v2' }))).toBe('allow');
    expect(kind(s, ED, patch('media', 'm-orphan', { audience: 'members' }))).toBe('deny');
    expect(kind(s, ED, patch('media', 'm-orphan', { personIds: ['orphan', 'loose'] }))).toBe('deny');
    expect(kind(s, ED, patch('media', 'm-orphan', { caption: 'new caption' }))).toBe('allow');
    expect(kind(s, ED, put('media', photo('m-new', ['orphan'], { uploadedBy: ED, audience: 'members' })))).toBe('deny');
    expect(kind(s, ED, put('media', photo('m-new', ['orphan'], { uploadedBy: ED })))).toBe('allow');
    expect(kind(s, ED, patch('note', 'nt-orphan', { audience: 'members' }))).toBe('deny');
    expect(kind(s, ED, patch('note', 'nt-orphan', { personId: 'loose' }))).toBe('deny');
    expect(kind(s, ED, patch('note', 'nt-orphan-ed', { audience: 'members' }))).toBe('deny');
    expect(kind(s, ED, patch('note', 'nt-orphan', { body: 'edited' }))).toBe('allow');
    expect(kind(s, ADMIN, patch('media', 'm-orphan', { audience: 'members' }))).toBe('allow');
  });

  it("deleting a minor's guardian or merging a minor needs an admin", () => {
    const s = tree();
    expect(kind(s, ED, del('person', 'g2'))).toBe('deny');
    expect(kind(s, ADMIN, del('person', 'g2'))).toBe('allow');
    expect(kind(s, ED, del('person', 'loose'))).toBe('allow');
    expect(kind(s, ED, { type: 'person.merge', keepId: 'loose', mergeId: 'orphan' })).toBe('deny');
    expect(kind(s, ED, { type: 'person.merge', keepId: 'orphan', mergeId: 'loose' })).toBe('deny');
    expect(kind(s, ADMIN, { type: 'person.merge', keepId: 'loose', mergeId: 'orphan' })).toBe('allow');
  });

  it("minor status is judged on the caller's day", () => {
    const s = tree();
    const body = patch('person', 'teen', { living: 'deceased' });
    expect(kind(s, ED, body, TODAY)).toBe('allow');
    expect(kind(s, ED, body, { year: 2026, month: 1, day: 1 })).toBe('deny');
    expect(createVisibility(s, ED, { year: 2026, month: 1, day: 1 }).isMinor('teen')).toBe(true);
    expect(createVisibility(s, ED, TODAY).isMinor('teen')).toBe(false);
  });
});

// ───────────── 3. claim refusals ─────────────

describe('claim.request refusals are uniform', () => {
  const request = (personId: string): OpBody => ({ type: 'claim.request', claim: { id: 'c-new', personId, userId: 'u-x', status: 'pending', requestedAt: NOW } });

  it('missing, deleted and already-claimed people get one message that names nobody', () => {
    const s = apply(tree(), del('person', 'loose'));
    const errors = [expectOpError(() => applyOp(s, request('nobody'), ctx('u-x')), 'not-found'), expectOpError(() => applyOp(s, request('loose'), ctx('u-x')), 'deleted'), expectOpError(() => applyOp(s, request('me'), ctx('u-x')), 'conflict')];
    for (const e of errors) expect(e.message).toBe(CLAIM_UNAVAILABLE);
    expect(CLAIM_UNAVAILABLE).not.toMatch(/claimed by|does not exist|deleted|minor/);
  });
});

// ───────────── 4. released claims ─────────────

describe("a released claim keeps the person's 'self' data private", () => {
  const revoke: OpBody = { type: 'claim.decide', id: 'claim-u-me-me', status: 'revoked' };

  it('admins do not gain what the former claimant kept to themselves', () => {
    const s0 = tree();
    for (const v of [OWNER, ADMIN]) for (const secret of ['MyGotra', 'MeSelfPhoto', 'MeSelfNote']) expect(seen(s0, v)).not.toContain(secret);
    const s = apply(s0, revoke);
    expect(validateState(s)).toEqual([]);
    for (const v of [OWNER, ADMIN, ED]) for (const secret of ['MyGotra', 'MeSelfPhoto', 'MeSelfNote']) expect(seen(s, v), `${v} ${secret}`).not.toContain(secret);
    // The former claimant is no longer 'self' (they still see what they wrote or uploaded).
    expect(seen(s, 'u-me')).not.toContain('MyGotra');
    expect(canSee(s, ADMIN, 'me', 'special', TODAY)).toBe(false);
  });

  it('never-claimed people keep the admin fallback (pending and rejected claims do not count)', () => {
    const s = tree();
    expect(seen(s, ADMIN)).toContain('BroGotra');
    const rejected = apply(s, { type: 'claim.decide', id: 'c-v-bro', status: 'rejected' });
    expect(seen(rejected, ADMIN)).toContain('BroGotra');
  });

  it("the guardians' claimants still see a formerly claimed ward", () => {
    let s = apply(tree(), put('person', person('ck', { managedBy: ['dad'] })), put('attribute', attr('a-ck', 'ck', 'india.gotra', 'CkGotra', { sensitivity: 'special' })));
    s = withMember(s, 'u-y', 'viewer', 'ck');
    s = apply(s, { type: 'claim.decide', id: 'claim-u-y-ck', status: 'revoked' });
    expect(seen(s, ED)).toContain('CkGotra');
    expect(seen(s, ADMIN)).not.toContain('CkGotra');
    expect(seen(s, 'u-y')).not.toContain('CkGotra');
  });

  it("removing a member keeps the 'self' data of the wards they guarded from the admins", () => {
    // kid is guarded by me (u-me); never claimed itself.
    const s0 = apply(tree(), put('attribute', attr('a-kid', 'kid', 'india.gotra', 'KidGotra', { sensitivity: 'special' })));
    expect(seen(s0, 'u-me')).toContain('KidGotra');
    expect(seen(s0, ADMIN)).not.toContain('KidGotra');
    const s = apply(s0, { type: 'member.remove', userId: 'u-me' });
    for (const v of [OWNER, ADMIN, ED]) expect(seen(s, v), v).not.toContain('KidGotra');
    expect(kind(s, ED, patch('person', 'kid', { living: 'deceased' }))).toBe('deny');
    // A never-claimed ward of a never-claimed guardian stays with the admins.
    const t = apply(tree(), put('attribute', attr('a-ward2', 'ward2', 'india.gotra', 'Ward2Gotra', { sensitivity: 'special' })));
    expect(seen(t, ADMIN)).toContain('Ward2Gotra');
  });

  it('a new approved claim gives the new claimant the node again', () => {
    let s = apply(tree(), revoke);
    s = apply(s, { type: 'claim.request', claim: { id: 'c-x', personId: 'me', userId: 'u-x', status: 'pending', requestedAt: NOW } }, { type: 'claim.decide', id: 'c-x', status: 'approved' });
    expect(seen(s, 'u-x')).toContain('MyGotra');
    expect(seen(s, ADMIN)).not.toContain('MyGotra');
  });

  it('editors cannot change what protects a formerly claimed person; admins can', () => {
    const s = apply(tree(), revoke);
    expect(kind(s, ED, patch('person', 'me', { privacy: { special: 'members' } }))).toBe('deny');
    expect(kind(s, ED, { type: 'person.merge', keepId: 'loose', mergeId: 'me' })).toBe('deny');
    expect(kind(s, ADMIN, patch('person', 'me', { privacy: { special: 'members' } }))).toBe('allow');
  });
});

// ───────────── 5. member.remove releases claims ─────────────

describe('member.remove releases the member\'s approved claims', () => {
  it('revokes the claim, clears both mirrors, and undoes exactly', () => {
    // A pending claim from before the approval (claim.request refuses new ones once a user has a node).
    const t = tree();
    const s0 = deepFreeze({ ...t, claims: { ...t.claims, 'c-me-pending': { id: 'c-me-pending', personId: 'loose', userId: 'u-me', status: 'pending', requestedAt: NOW } } } as TreeState);
    expect(validateState(s0)).toEqual([]);
    const r = applyOp(s0, { type: 'member.remove', userId: 'u-me' }, ctx(ADMIN, NOW + 5));
    const s = r.state;
    expect(s.members['u-me']).toEqual({ userId: 'u-me', role: 'contributor', displayName: 'u-me', joinedAt: NOW, removedAt: NOW + 5 });
    expect(s.persons.me?.claimedBy).toBeUndefined();
    expect(s.claims['claim-u-me-me']).toMatchObject({ status: 'revoked', decidedBy: ADMIN, decidedAt: NOW + 5 });
    expect(s.claims['c-me-pending']?.status).toBe('pending');
    expect(validateState(s)).toEqual([]);
    expect(r.inverse).toEqual([
      { type: 'governance.restore', members: [s0.members['u-me']], claims: [s0.claims['claim-u-me-me']], persons: [s0.persons.me] },
    ]);
    expect(applyOps(s, r.inverse, ctx(ADMIN, NOW + 6)).state).toStrictEqual(s0);
    // The released data stays private, and the node can be claimed again.
    expect(seen(s, ADMIN)).not.toContain('MyGotra');
    const again = applyOps(
      s,
      [
        { type: 'claim.request', claim: { id: 'c-x', personId: 'me', userId: 'u-x', status: 'pending', requestedAt: NOW } },
        { type: 'claim.decide', id: 'c-x', status: 'approved' },
      ],
      ctx(ADMIN),
    ).state;
    expect(again.persons.me?.claimedBy).toBe('u-x');
    expect(validateState(again)).toEqual([]);
  });

  it('removing a member without a claim is unchanged', () => {
    const s0 = tree();
    const r = applyOp(s0, { type: 'member.remove', userId: 'u-x' }, ctx(ADMIN));
    expect(r.inverse).toEqual([{ type: 'governance.restore', members: [s0.members['u-x']] }]);
  });

  it('is never refused for the claim it releases', () => {
    const s = tree();
    expect(kind(s, ADMIN, { type: 'member.remove', userId: 'u-me' })).toBe('allow');
    expect(() => applyOp(s, { type: 'member.remove', userId: 'u-me' }, ctx(ADMIN))).not.toThrow(OpError);
  });
});

// ───────────── follow-ups (second pass) ─────────────

describe('follow-ups', () => {
  it("a personal term override is authored by its user: nobody creates one for someone else, and its scope never changes", () => {
    const s = tree();
    const mine = (u: string) => put('termOverride', { id: 'to-new', scope: { userId: u }, path: 'F', variant: 'india/mr', term: 'Baba' });
    for (const actor of [OWNER, ADMIN, ED, 'u-me']) {
      const other = actor === OWNER ? ED : OWNER;
      expect(kind(s, actor, mine(other)), actor).toBe('deny');
      expect(kind(s, actor, mine(actor)), actor).toBe('allow');
    }
    expect(kind(s, 'u-x', { type: 'suggestion.create', suggestion: { id: 's-to', authorUserId: 'u-x', ops: [mine(OWNER)], status: 'pending', createdAt: NOW } })).toBe('deny');
    const t = apply(s, put('termOverride', { id: 'to-me', scope: { userId: 'u-me' }, path: 'F', variant: 'india/mr', term: 'Baba' }), put('termOverride', { id: 'to-fam', scope: 'family', path: 'M', variant: 'india/mr', term: 'Aai' }));
    expectOpError(() => applyOp(t, patch('termOverride', 'to-me', { scope: 'family' }), ctx()), 'invalid');
    expectOpError(() => applyOp(t, patch('termOverride', 'to-me', { scope: { userId: OWNER } }), ctx()), 'invalid');
    expectOpError(() => applyOp(t, patch('termOverride', 'to-fam', { scope: { userId: OWNER } }), ctx()), 'invalid');
    expect(applyOp(t, patch('termOverride', 'to-me', { term: 'Appa' }), ctx('u-me')).state.termOverrides['to-me']?.term).toBe('Appa');
    expect(kind(t, OWNER, patch('termOverride', 'to-fam', { scope: { userId: ED } }))).toBe('deny');
  });

  it("what someone calls one person is theirs alone, stays with that person, and moves when they are merged", () => {
    const own = (id: string, userId: string, personId: string, term: string) => put('termOverride', { id, scope: { userId }, personId, path: PERSON_TERM_PATH, variant: 'india/mr', term });
    const s = tree();
    expect(kind(s, 'u-me', own('w', 'u-me', 'bro', 'Bandu'))).toBe('allow');
    expect(kind(s, OWNER, own('w', 'u-me', 'bro', 'Bandu'))).toBe('deny');
    expectOpError(() => applyOp(s, put('termOverride', { id: 'w', scope: 'family', personId: 'bro', path: PERSON_TERM_PATH, variant: 'india/mr', term: 'Bandu' }), ctx()), 'invalid');

    const t = apply(s, own('w-bro', 'u-me', 'bro', 'Bandu'), own('w-loose', 'u-me', 'loose', 'Babya'), own('w-owner', OWNER, 'loose', 'Raja'));
    expectOpError(() => applyOp(t, patch('termOverride', 'w-bro', { personId: 'loose' }), ctx('u-me')), 'invalid');
    expectOpError(() => applyOp(t, patch('termOverride', 'w-bro', {}, ['personId']), ctx('u-me')), 'invalid');
    for (const user of [OWNER, ADMIN, ED, 'u-me']) {
      const seen = Object.values(projectState(t, user, TODAY).termOverrides);
      expect(seen.every((o) => typeof o.scope === 'object' && o.scope.userId === user), user).toBe(true);
    }
    expect(projectState(t, 'u-me', TODAY).termOverrides['w-bro']?.personId).toBe('bro');

    // The person goes and comes back: the word was never touched.
    const gone = applyOp(t, { type: 'entity.delete', entity: 'person', id: 'loose' }, ctx());
    expect(validateState(gone.state)).toEqual([]);
    expect(gone.state.termOverrides).toEqual(t.termOverrides);

    // Merged: the word moves, unless its user already has one for the person kept; unmerging puts all back.
    const merged = applyOp(t, { type: 'person.merge', keepId: 'bro', mergeId: 'loose' }, ctx());
    expect(validateState(merged.state)).toEqual([]);
    expect(merged.state.termOverrides['w-owner']).toMatchObject({ personId: 'bro', term: 'Raja' });
    expect(merged.state.termOverrides['w-loose']?.deletedAt).toBeDefined();
    expect(merged.state.termOverrides['w-bro']).toEqual(t.termOverrides['w-bro']);
    expect(apply(merged.state, ...merged.inverse).termOverrides).toEqual(t.termOverrides);
  });

  it("an editor can undo their own deletion of a person, records hidden from them included", () => {
    const s0 = apply(
      tree(),
      put('note', note('nt-loose', 'loose', 'LooseAdminsNote', { audience: 'admins' })),
      put('media', photo('m-loose', ['loose', 'bro'], { audience: 'admins', caption: 'LooseAdminsPhoto' })),
      put('attribute', attr('a-loose-gotra', 'loose', 'india.gotra', 'LooseGotra', { sensitivity: 'special' })),
      put('attribute', attr('a-loose-old', 'loose', 'custom.old', 'LooseOld', { sensitivity: 'special' })),
    );
    // One hidden record was deleted on its own before (by an admin): it is not part of the person's deletion.
    const s1 = applyOp(s0, del('attribute', 'a-loose-old'), ctx(ADMIN, NOW + 1)).state;
    for (const secret of ['LooseAdminsNote', 'LooseAdminsPhoto', 'LooseGotra']) expect(seen(s1, ED)).not.toContain(secret);
    expect(kind(s1, ED, del('person', 'loose'))).toBe('allow');
    const r = applyOp(s1, del('person', 'loose'), ctx(ED, NOW + 2));
    // Judged as a stored inverse, every leaf is allowed on its own (how hosts check an undo), and as one batch.
    const undo = (b: OpBody): string => authorize(r.state, ED, b, TODAY, { storedInverse: true }).kind;
    for (const leaf of r.inverse) expect(undo(leaf), JSON.stringify(leaf)).toBe('allow');
    expect(undo({ type: 'batch', ops: r.inverse })).toBe('allow');
    expect(applyOps(r.state, r.inverse, ctx(ED, NOW + 3)).state).toStrictEqual(s1);
    // The same bodies from a client are blind writes.
    expect(kind(r.state, ED, restore('attribute', 'a-loose-gotra'))).toBe('deny');
    expect(kind(r.state, ED, { type: 'batch', ops: r.inverse })).toBe('deny');
    // The attribute deleted on its own stays out of reach, before and after.
    expect(undo(restore('attribute', 'a-loose-old'))).toBe('deny');
    expect(kind(s1, ED, restore('attribute', 'a-loose-old'))).toBe('deny');
    // Backdating a person's deletion to the instant of that earlier deletion does not unlock it for clients.
    const forged = applyOp(s1, { type: 'entity.delete', entity: 'person', id: 'loose', at: NOW + 1 }, ctx(ED, NOW + 2)).state;
    expect(kind(forged, ED, restore('attribute', 'a-loose-old'))).toBe('deny');
    // Hidden records of a person who is still there cannot be restored or re-linked either.
    const t = applyOp(s1, del('note', 'nt-loose'), ctx(ADMIN, NOW + 2)).state;
    expect(kind(t, ED, restore('note', 'nt-loose'))).toBe('deny');
    expect(kind(s1, ED, patch('media', 'm-loose', { personIds: ['loose', 'bro', 'gm'] }))).toBe('deny');
  });

  it("an editor cannot restore a deleted minor without the birth that makes them a minor", () => {
    const s = tree();
    expect(seen(s, ED)).toContain('OrphanNative');
    const priv = apply(s, patch('person', 'orphan', {}, ['privacy']));
    expect(seen(priv, ED)).not.toContain('OrphanNative');
    const r = applyOp(priv, del('person', 'orphan'), ctx(ED, NOW + 1));
    expect(r.state.events['e-orphan']?.deletedAt).toBe(NOW + 1);
    // Restoring the person alone would leave the birth deleted: an adult under adult defaults.
    expect(kind(r.state, ED, restore('person', 'orphan'))).toBe('deny');
    expect(kind(r.state, ADMIN, restore('person', 'orphan'))).toBe('allow');
    // The stored inverse brings the birth back too.
    for (const leaf of r.inverse) expect(authorize(r.state, ED, leaf, TODAY, { storedInverse: true }).kind, JSON.stringify(leaf)).toBe('allow');
    expect(seen(applyOps(r.state, r.inverse, ctx(ED, NOW + 2)).state, ED)).not.toContain('OrphanNative');
    // A guardian-managed minor stays a minor when restored alone.
    const w = applyOp(s, del('person', 'ward2'), ctx(ADMIN, NOW + 1)).state;
    expect(kind(w, ED, restore('person', 'ward2'))).toBe('allow');
  });

  it('an editor cannot re-point a note or an attribute onto a minor they are not self for', () => {
    const s = apply(tree(), put('note', note('nt-loose-ed', 'loose', 'x', { authorUserId: ED })));
    expect(kind(s, ED, patch('note', 'nt-loose-ed', { personId: 'orphan' }))).toBe('deny');
    expect(kind(s, ED, patch('attribute', 'a-bro-native', { personId: 'orphan' }))).toBe('deny');
    expect(kind(s, ED, patch('note', 'nt-loose-ed', { personId: 'kid2' }))).toBe('allow');
    expect(kind(s, ADMIN, patch('attribute', 'a-bro-native', { personId: 'orphan' }))).toBe('allow');
  });

  it('a requester who already has a node gets the same answer whatever the person', () => {
    const s = apply(tree(), del('person', 'loose'));
    const request = (personId: string): OpBody => ({ type: 'claim.request', claim: { id: 'c-new', personId, userId: 'u-me', status: 'pending', requestedAt: NOW } });
    const messages = ['nobody', 'loose', 'dad', 'bro'].map((p) => expectOpError(() => applyOp(s, request(p), ctx('u-me')), 'conflict').message);
    expect(new Set(messages).size).toBe(1);
  });
});

// ───────────── governance.restore is for stored inverses only ─────────────

describe('governance.restore writes governance records verbatim, so only a stored inverse may use it', () => {
  it('an admin or the owner cannot take over a claimed person, or a released one, with it', () => {
    const s = tree();
    const { personId: _dropped, ...meMember } = s.members['u-me']!;
    const takeOver = (who: string): OpBody =>
      ({
        type: 'governance.restore',
        persons: [{ ...s.persons.me, claimedBy: who }],
        members: [meMember, { ...s.members[who]!, personId: 'me' }],
        claims: [{ ...s.claims['claim-u-me-me']!, userId: who }],
      }) as OpBody;
    for (const who of [ADMIN, OWNER]) {
      expect(kind(s, who, takeOver(who)), who).toBe('deny');
      // Applied anyway, it would show them what only 'me' sees.
      expect(seen(apply(s, takeOver(who)), who)).toContain('MyGotra');
    }
    const released = apply(s, { type: 'member.remove', userId: 'u-me' });
    const back = { type: 'governance.restore', persons: [{ ...released.persons.me, claimedBy: ADMIN }] } as OpBody;
    expect(kind(released, ADMIN, back)).toBe('deny');
  });

  it('an admin cannot forge a suggestion by someone else (and approve it on their behalf) with it', () => {
    const own: OpBody = {
      type: 'suggestion.create',
      suggestion: { id: 's-adm', authorUserId: ADMIN, ops: [put('note', note('nt-a', 'loose', 'mine', { authorUserId: ADMIN }))], status: 'pending', createdAt: NOW },
    } as OpBody;
    const s = apply(tree(), own);
    const forged = {
      type: 'governance.restore',
      suggestions: [{ ...s.suggestions['s-adm'], authorUserId: 'u-me', ops: [put('note', note('nt-a', 'loose', 'forged', { authorUserId: 'u-me' }))] }],
    } as OpBody;
    expect(kind(s, ADMIN, forged)).toBe('deny');
    expect(kind(s, OWNER, forged)).toBe('deny');
    expect(kind(s, ADMIN, { type: 'batch', ops: [forged, { type: 'suggestion.decide', id: 's-adm', status: 'approved' }] } as OpBody)).toBe('deny');
  });

  it('the stored inverse of member.remove (an undo) is still accepted, for admins only', () => {
    const r = applyOp(tree(), { type: 'member.remove', userId: 'u-me' }, ctx(ADMIN, NOW + 5));
    const [inv] = r.inverse as [OpBody];
    expect(kind(r.state, ADMIN, inv)).toBe('deny');
    expect(authorize(r.state, ADMIN, inv, TODAY, { fromLog: true }).kind).toBe('allow');
    expect(authorize(r.state, OWNER, inv, TODAY, { fromLog: true }).kind).toBe('allow');
    expect(authorize(r.state, ED, inv, TODAY, { fromLog: true, storedInverse: true }).kind).toBe('deny');
  });
});
