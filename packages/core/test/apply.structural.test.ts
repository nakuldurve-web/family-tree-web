import { describe, expect, it } from 'vitest';
import { applyOp, applyOps, validateState, type OpBody, type TreeState } from '../src/index';
import {
  NOW,
  apply,
  attr,
  claim,
  ctx,
  deepFreeze,
  event,
  expectOpError,
  family,
  link,
  name,
  person,
  put,
  union,
  withMember,
} from './helpers';

const undo = (s: TreeState, inv: OpBody[]): TreeState => applyOps(s, inv, ctx('u-owner', NOW + 1)).state;

describe('siblings.reorder', () => {
  function kids(): TreeState {
    return apply(
      family(),
      put('person', person('c3')),
      put('person', person('c4')),
      put('parentLink', link('l-c3', 'c3', 'dad', 'birth', { siblingRank: 3 })),
      put('parentLink', link('l-c4', 'c4', 'dad', 'birth')),
    );
  }

  it('ranks listed children 1..k and keeps ranked unlisted children after them', () => {
    const s0 = deepFreeze(kids());
    const r = applyOp(s0, { type: 'siblings.reorder', parentId: 'dad', childIds: ['me'] }, ctx());
    const rank = (id: string): number | undefined => r.state.parentLinks[id]?.siblingRank;
    expect(rank('l-me-dad')).toBe(1);
    expect(rank('l-bro-dad')).toBe(2);
    expect(rank('l-c3')).toBe(3);
    expect(rank('l-c4')).toBeUndefined();
    expect(rank('l-me-mum')).toBe(2); // links to other parents untouched
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('can rank previously unranked children and undo to unranked', () => {
    const s0 = deepFreeze(kids());
    const r = applyOp(s0, { type: 'siblings.reorder', parentId: 'dad', childIds: ['c4', 'c3', 'bro', 'me'] }, ctx());
    expect(['l-c4', 'l-c3', 'l-bro-dad', 'l-me-dad'].map((id) => r.state.parentLinks[id]?.siblingRank)).toEqual([1, 2, 3, 4]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('error codes', () => {
    const s = kids();
    expectOpError(() => applyOp(s, { type: 'siblings.reorder', parentId: 'ghost', childIds: [] }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'siblings.reorder', parentId: 'dad', childIds: ['ghost'] }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'siblings.reorder', parentId: 'dad', childIds: ['gf'] }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'siblings.reorder', parentId: 'dad', childIds: ['me', 'me'] }, ctx()), 'invalid');
    const s2 = apply(s, { type: 'entity.delete', entity: 'person', id: 'c4' });
    expectOpError(() => applyOp(s2, { type: 'siblings.reorder', parentId: 'dad', childIds: ['c4'] }, ctx()), 'deleted');
  });
});

describe('person.merge / person.unmerge', () => {
  /** "Lochan" entered twice: once under dad, once under mum, with overlapping records. */
  function dupes(): TreeState {
    return apply(
      family(),
      put('person', person('lochan', { sex: 'male' })),
      put('person', person('lochan2', { sex: 'unknown', living: 'deceased' })),
      put('parentLink', link('l-lo-dad', 'lochan', 'dad', 'birth', { siblingRank: 3 })),
      put('parentLink', link('l-lo2-mum', 'lochan2', 'mum', 'birth', { siblingRank: 3 })),
      put('parentLink', link('l-lo2-dad', 'lochan2', 'dad', 'birth')),
      put('name', name('n-lo', 'lochan', 'Lochan')),
      put('name', name('n-lo2', 'lochan2', 'Lochan')),
      put('name', name('n-lo2-deva', 'lochan2', 'लोचन', { script: 'Deva', variantOf: 'n-lo2' })),
      put('person', person('wife', { sex: 'female' })),
      put('person', person('wife2', { sex: 'female' })),
      put('union', union('u-lo', 'lochan', 'wife', { order: { lochan: 1, wife: 1 } })),
      put('union', union('u-lo2', 'lochan2', 'wife', { order: { lochan2: 1, wife: 1 } })),
      put('union', union('u-lo2b', 'wife2', 'lochan2', { order: { lochan2: 2 } })),
      put('person', person('gk')),
      put('parentLink', link('l-gk-lo2', 'gk', 'lochan2', 'birth', { unionId: 'u-lo2' })),
      put('parentLink', link('l-gk-wife', 'gk', 'wife', 'birth', { unionId: 'u-lo2' })),
      put('event', { id: 'e-wed2', unionId: 'u-lo2', type: 'marriage' }),
      put('event', event('e-lo2-birth', 'lochan2', 'birth', { parts: { calendar: 'gregorian', year: 1960 } })),
      put('attribute', attr('a-lo-g', 'lochan', 'india.gotra', 'Kashyap')),
      put('attribute', attr('a-lo2-g', 'lochan2', 'india.gotra', 'Other')),
      put('attribute', attr('a-lo2-n', 'lochan2', 'india.native', 'Pune')),
      put('tie', { id: 't-god', fromId: 'gf', toId: 'lochan2', kind: 'godparent' }),
      put('tie', { id: 't-god-dup', fromId: 'gf', toId: 'lochan', kind: 'godparent' }),
      put('person', person('kid', { managedBy: ['lochan2'] })),
      put('person', person('other', { privacy: { notes: { only: ['lochan2'] } } })),
      put('note', { id: 'note-lo2', personId: 'lochan2', body: 'x', authorUserId: 'u-owner', createdAt: NOW, audience: { only: ['lochan2'] } }),
      put('media', { id: 'm1', kind: 'photo', storageKey: 'k', mime: 'image/png', bytes: 3, personIds: ['lochan', 'lochan2'], uploadedBy: 'u-owner', createdAt: NOW }),
      { type: 'settings.patch', patch: { founderIds: ['lochan2', 'gf'] } },
    );
  }

  it('re-points every reference, drops duplicates and soft-deletes the duplicate', () => {
    const s0 = deepFreeze(withMember(dupes(), 'u-lo', 'viewer', 'lochan2'));
    expect(validateState(s0)).toEqual([]);
    const r = applyOp(s0, { type: 'person.merge', keepId: 'lochan', mergeId: 'lochan2' }, ctx('u-owner', NOW + 5));
    const s = r.state;
    expect(validateState(s)).toEqual([]);
    expect(s.persons.lochan2?.deletedAt).toBe(NOW + 5);
    expect(s.persons.lochan2?.claimedBy).toBeUndefined();
    expect(s.persons.lochan).toMatchObject({ sex: 'male', living: 'living', claimedBy: 'u-lo' });
    expect(s.members['u-lo']?.personId).toBe('lochan');
    expect(s.claims['claim-u-lo-lochan2']?.personId).toBe('lochan');
    // links: duplicate link to dad dropped, link to mum moved
    expect(s.parentLinks['l-lo2-dad']?.deletedAt).toBe(NOW + 5);
    expect(s.parentLinks['l-lo2-mum']).toMatchObject({ childId: 'lochan', parentId: 'mum' });
    // union with the same partner folded; children and couple events re-pointed
    expect(s.unions['u-lo2']?.deletedAt).toBe(NOW + 5);
    expect(s.parentLinks['l-gk-lo2']).toMatchObject({ parentId: 'lochan', unionId: 'u-lo' });
    expect(s.parentLinks['l-gk-wife']?.unionId).toBe('u-lo');
    expect(s.events['e-wed2']?.unionId).toBe('u-lo');
    // union with another partner re-pointed and order re-keyed
    expect(s.unions['u-lo2b']).toMatchObject({ partners: ['wife2', 'lochan'], order: { lochan: 2 } });
    // names: the duplicate's primary Latn name becomes non-primary, the Deva one stays primary
    expect(s.names['n-lo2']).toMatchObject({ personId: 'lochan', primary: false });
    expect(s.names['n-lo2-deva']).toMatchObject({ personId: 'lochan', primary: true });
    // attributes: keep's value wins; non-clashing moved
    expect(s.attributes['a-lo2-g']?.deletedAt).toBe(NOW + 5);
    expect(s.attributes['a-lo2-n']?.personId).toBe('lochan');
    // ties: duplicate dropped
    expect(s.ties['t-god']?.deletedAt).toBe(NOW + 5);
    // events, notes, media, guardians, audiences, founders
    expect(s.events['e-lo2-birth']?.personId).toBe('lochan');
    expect(s.notes['note-lo2']).toMatchObject({ personId: 'lochan', audience: { only: ['lochan'] } });
    expect(s.media.m1?.personIds).toEqual(['lochan']);
    expect(s.persons.kid?.managedBy).toEqual(['lochan']);
    expect(s.persons.other?.privacy).toEqual({ notes: { only: ['lochan'] } });
    expect(s.settings.founderIds).toEqual(['lochan', 'gf']);

    expect(r.inverse).toHaveLength(1);
    expect(r.inverse[0]?.type).toBe('person.unmerge');
    const back = undo(s, r.inverse);
    expect(back).toStrictEqual(s0);

    // The inverse of the unmerge redoes the merge exactly.
    const un = applyOp(s, r.inverse[0] as OpBody, ctx());
    expect(un.state).toStrictEqual(s0);
    expect(applyOps(un.state, un.inverse, ctx()).state).toStrictEqual(s);
  });

  it('refuses merges that would create self links or cycles', () => {
    const s = family();
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'dad' }, ctx()), 'self-link');
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'dad', mergeId: 'mum' }, ctx()), 'self-link');
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'gf', mergeId: 'me' }, ctx()), 'cycle');
    const s2 = apply(s, put('tie', { id: 't', fromId: 'me', toId: 'bro', kind: 'sworn' }));
    expectOpError(() => applyOp(s2, { type: 'person.merge', keepId: 'me', mergeId: 'bro' }, ctx()), 'self-link');
  });

  it('refuses merges that leave more than two birth parents', () => {
    const s = apply(family(), put('person', person('x')), put('person', person('p1')), put('person', person('p2')), put('parentLink', link('lx1', 'x', 'p1')), put('parentLink', link('lx2', 'x', 'p2')));
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'x' }, ctx()), 'too-many-birth-parents');
  });

  it('error codes for arguments and claims', () => {
    const s = withMember(withMember(family(), 'u1', 'viewer', 'me'), 'u2', 'viewer', 'bro');
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'me' }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'ghost' }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'person.merge', keepId: 'me', mergeId: 'bro' }, ctx()), 'conflict');
    const s2 = apply(s, put('person', person('x')), { type: 'entity.delete', entity: 'person', id: 'x' });
    expectOpError(() => applyOp(s2, { type: 'person.merge', keepId: 'me', mergeId: 'x' }, ctx()), 'deleted');
  });

  it('unmerge rejects records that do not exist and duplicates', () => {
    const s = family();
    expectOpError(
      () => applyOp(s, { type: 'person.unmerge', keepId: 'me', mergeId: 'bro', restore: { person: [person('ghost')] } }, ctx()),
      'not-found',
    );
    expectOpError(
      () => applyOp(s, { type: 'person.unmerge', keepId: 'me', mergeId: 'bro', restore: { person: [person('me'), person('me')] } }, ctx()),
      'invalid',
    );
  });

  it('merging a claimed duplicate into the unclaimed record keeps the claim consistent', () => {
    const s0 = deepFreeze(claim(apply(family(), put('person', person('me2')), { type: 'member.put', member: { userId: 'u9', role: 'viewer', joinedAt: NOW } }), 'u9', 'me2'));
    const r = applyOp(s0, { type: 'person.merge', keepId: 'me', mergeId: 'me2' }, ctx());
    expect(r.state.persons.me?.claimedBy).toBe('u9');
    expect(r.state.members.u9?.personId).toBe('me');
    expect(validateState(r.state)).toEqual([]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('rejects a moved pending claim that would duplicate one on the kept person', () => {
    let s0 = apply(family(), put('person', person('me2')), { type: 'member.put', member: { userId: 'u9', role: 'viewer', joinedAt: NOW } });
    s0 = apply(
      s0,
      { type: 'claim.request', claim: { id: 'c-a', personId: 'me', userId: 'u9', status: 'pending', requestedAt: NOW } },
      { type: 'claim.request', claim: { id: 'c-b', personId: 'me2', userId: 'u9', status: 'pending', requestedAt: NOW } },
    );
    deepFreeze(s0);
    const r = applyOp(s0, { type: 'person.merge', keepId: 'me', mergeId: 'me2' }, ctx('u-owner', NOW + 5));
    expect(r.state.claims['c-a']?.status).toBe('pending');
    expect(r.state.claims['c-b']).toMatchObject({ personId: 'me', status: 'rejected', decidedBy: 'u-owner', decidedAt: NOW + 5 });
    expect(validateState(r.state)).toEqual([]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });
});
