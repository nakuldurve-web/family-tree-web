/**
 * Regression tests for defects found in review. Each block names the defect it pins down.
 */
import { describe, expect, it } from 'vitest';
import {
  applyOp,
  authorize,
  emptyTree,
  generationOf,
  isMinor,
  projectState,
  validateState,
  type Member,
  type OpBody,
  type TreeState,
} from '../src/index';
import { NOW, OWNER, TODAY, apply, attr, ctx, deepFreeze, event, expectOpError, family, gdate, link, name, person, put, union, withMember } from './helpers';

describe('union partner changes keep child links consistent', () => {
  it('rejects re-partnering a union that children are attached to through the dropped partner', () => {
    const s = apply(family(), put('person', person('other')));
    // l-me-mum has unionId u-p; swapping mum out would leave it pointing at a union mum is not in.
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'union', id: 'u-p', patch: { partners: ['dad', 'other'] } }, ctx()), 'invalid');
  });

  it('allows re-partnering when no active link depends on the dropped partner', () => {
    const s = apply(family(), put('person', person('a')), put('person', person('b')), put('person', person('c')), put('union', union('u-x', 'a', 'b')));
    const r = applyOp(s, { type: 'entity.patch', entity: 'union', id: 'u-x', patch: { partners: ['a', 'c'] } }, ctx());
    expect(validateState(r.state)).toEqual([]);
  });
});

describe('moving a name to another person keeps variants consistent', () => {
  it("rejects moving a name whose script variants would point at another person's name", () => {
    const s = apply(family(), put('name', name('n-me-deva', 'me', 'आशा', { script: 'Deva', variantOf: 'n-me' })));
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { personId: 'bro' } }, ctx()), 'invalid');
  });
});

describe('person.unmerge cannot be forged to change governance', () => {
  function tree(): TreeState {
    let s = apply(family(), put('person', person('loose')));
    s = withMember(s, 'u-admin', 'admin');
    s = withMember(s, 'u-ed', 'editor');
    s = withMember(s, 'u-me', 'contributor', 'me');
    return deepFreeze(s);
  }
  const forged = (members: Member[], extra: Record<string, unknown> = {}): OpBody =>
    ({ type: 'person.unmerge', keepId: 'dad', mergeId: 'loose', restore: {}, members, ...extra }) as unknown as OpBody;

  it('an editor cannot promote themselves to owner through unmerge members', () => {
    const s = tree();
    const body = forged([{ userId: 'u-ed', role: 'owner', joinedAt: NOW, displayName: 'u-ed' }]);
    expect(authorize(s, 'u-ed', body).kind).toBe('deny');
  });

  it('an admin cannot make themselves owner or demote the owner through unmerge members', () => {
    const s = tree();
    expect(authorize(s, 'u-admin', forged([{ userId: 'u-admin', role: 'owner', joinedAt: NOW, displayName: 'u-admin' }])).kind).toBe('deny');
    expect(authorize(s, 'u-admin', forged([{ userId: OWNER, role: 'viewer', joinedAt: NOW }])).kind).toBe('deny');
  });

  it('an editor cannot move or drop a claim through unmerge', () => {
    const s = tree();
    const me = s.persons.me;
    if (!me) throw new Error('fixture');
    const { claimedBy: _c, ...unclaimed } = me;
    expect(authorize(s, 'u-ed', { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: { person: [unclaimed] } }).kind).toBe('deny');
    const claim = s.claims['claim-u-me-me'];
    if (!claim) throw new Error('fixture');
    expect(authorize(s, 'u-ed', { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: {}, claims: [{ ...claim, personId: 'loose' }] }).kind).toBe('deny');
  });

  it("an editor cannot rewrite a claimed person's privacy through unmerge", () => {
    const s = tree();
    const me = s.persons.me;
    if (!me) throw new Error('fixture');
    const body: OpBody = { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: { person: [{ ...me, privacy: { special: 'members' } }] } };
    expect(authorize(s, 'u-ed', body).kind).toBe('deny');
  });

  it("an editor cannot move a claimed person's records away through unmerge", () => {
    let s = tree();
    s = apply(s, put('attribute', attr('a-me-gotra', 'me', 'india.gotra', 'G', { sensitivity: 'special' })));
    const a = s.attributes['a-me-gotra'];
    if (!a) throw new Error('fixture');
    const moved: OpBody = { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: { attribute: [{ ...a, personId: 'bro' }] } };
    expect(authorize(s, 'u-ed', moved).kind).toBe('deny');
    const demoted: OpBody = { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: { attribute: [{ ...a, sensitivity: 'normal' }] } };
    expect(authorize(s, 'u-ed', demoted).kind).toBe('deny');
    // Even a move that looks like re-pointing between keepId and mergeId would carry a claimed
    // person's record onto an unclaimed node whose privacy the editor controls.
    const undoLike: OpBody = { type: 'person.unmerge', keepId: 'me', mergeId: 'loose', restore: { attribute: [{ ...a, personId: 'loose' }] } };
    expect(authorize(s, 'u-ed', undoLike).kind).toBe('deny');
    expect(authorize(s, OWNER, undoLike).kind).toBe('allow');
  });

  it("an editor cannot swap an `only` grant from an unclaimed node to their own node through unmerge", () => {
    let s = tree();
    s = withMember(s, 'u-ed2', 'editor', 'dad');
    s = apply(s, put('attribute', attr('a-me-gotra', 'me', 'india.gotra', 'G', { sensitivity: 'special' })));
    // u-me lets the (unclaimed) grandmother's future claimant see their special fields.
    s = apply(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { privacy: { special: { only: ['gm'] } } } });
    const me = s.persons.me;
    if (!me) throw new Error('fixture');
    const swap: OpBody = { type: 'person.unmerge', keepId: 'dad', mergeId: 'gm', restore: { person: [{ ...me, privacy: { special: { only: ['dad'] } } }] } };
    expect(authorize(s, 'u-ed2', swap).kind).toBe('deny');
  });

  it('an editor can still undo an ordinary merge of unclaimed people', () => {
    let s = tree();
    s = apply(s, put('person', person('dup', { sex: 'male' })), put('name', name('n-dup', 'dup', 'Ravi2', { primary: false })), put('parentLink', link('l-dup-gf', 'dup', 'gf')));
    const r = applyOp(s, { type: 'person.merge', keepId: 'dad', mergeId: 'dup' }, ctx('u-ed'));
    for (const inv of r.inverse) expect(authorize(r.state, 'u-ed', inv).kind).toBe('allow');
  });

  it('an editor can undo a merge that moved a pending claim when the moved claim is not approved', () => {
    let s = tree();
    s = apply(s, put('person', person('dup')), { type: 'claim.request', claim: { id: 'c-pend', personId: 'dup', userId: 'u-admin', status: 'pending', requestedAt: NOW } });
    const r = applyOp(s, { type: 'person.merge', keepId: 'loose', mergeId: 'dup' }, ctx('u-ed'));
    for (const inv of r.inverse) expect(authorize(r.state, 'u-ed', inv).kind).toBe('allow');
  });
});

describe("admins cannot change the owner's claim", () => {
  it("revoking the owner's approved claim (which rewrites the owner's member record) is owner-only", () => {
    let s = withMember(family(), 'u-admin', 'admin');
    s = apply(s, { type: 'claim.request', claim: { id: 'c-own', personId: 'me', userId: OWNER, status: 'pending', requestedAt: NOW } });
    expect(authorize(s, 'u-admin', { type: 'claim.decide', id: 'c-own', status: 'approved' }).kind).toBe('allow');
    s = apply(s, { type: 'claim.decide', id: 'c-own', status: 'approved' });
    expect(authorize(s, 'u-admin', { type: 'claim.decide', id: 'c-own', status: 'revoked' }).kind).toBe('deny');
    expect(authorize(s, OWNER, { type: 'claim.decide', id: 'c-own', status: 'revoked' }).kind).toBe('allow');
  });
});

describe('authorize never throws on malformed bodies', () => {
  it('returns a decision for non-array fields', () => {
    let s = family();
    s = withMember(s, 'u-admin', 'admin');
    const bad = [
      { type: 'governance.restore', members: 'x' },
      { type: 'settings.patch', patch: {}, unset: 5 },
      { type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: {}, members: 7 },
    ] as unknown as OpBody[];
    for (const b of bad) expect(() => authorize(s, 'u-admin', b)).not.toThrow();
  });
});

describe('deleted minors keep minor privacy', () => {
  it("an editor does not see a deleted minor's attributes under adult defaults", () => {
    let s = apply(
      family(),
      put('person', person('kid2')),
      put('event', event('e-kid2', 'kid2', 'birth', gdate(2016, 1, 1))),
      put('attribute', attr('a-kid2', 'kid2', 'india.native', 'KidSecretNative')),
    );
    s = withMember(s, 'u-ed', 'editor');
    expect(isMinor(s, 'kid2', TODAY)).toBe(true);
    expect(JSON.stringify(projectState(s, 'u-ed', TODAY))).not.toContain('KidSecretNative');
    const del = apply(s, { type: 'entity.delete', entity: 'person', id: 'kid2' });
    expect(isMinor(del, 'kid2', TODAY)).toBe(true);
    expect(JSON.stringify(projectState(del, 'u-ed', TODAY))).not.toContain('KidSecretNative');
  });
});

describe('emptyTree', () => {
  it('applies defaults for explicitly undefined settings', () => {
    const t = emptyTree({ name: 'X', minorAge: undefined, packs: undefined, defaultVariant: undefined, createdAt: undefined }, 'u1', 5);
    expect(t.settings.minorAge).toBe(18);
    expect(t.settings.packs).toEqual([]);
    expect(t.settings.defaultVariant).toBe('');
    expect(t.settings.createdAt).toBe(5);
    expect(validateState(t)).toEqual([]);
  });
});

describe('founders are soft references', () => {
  // Deleting a founder must stay undoable by the editor who did it, so it does not rewrite
  // settings.founderIds (an admin-only setting); generationOf skips inactive founders instead.
  it('a deleted founder is ignored by generationOf and counts again once restored', () => {
    const s = apply(family(), { type: 'settings.patch', patch: { founderIds: ['gf'] } });
    expect(generationOf(s, 'me')).toBe(3);
    const r = applyOp(s, { type: 'entity.delete', entity: 'person', id: 'gf' }, ctx());
    expect(validateState(r.state)).toEqual([]);
    expect(r.state.settings.founderIds).toEqual(['gf']);
    expect(generationOf(r.state, 'me')).toBeNull();
    expect(generationOf(apply(r.state, ...r.inverse), 'me')).toBe(3);
  });
});

describe('editors cannot widen a protected person\'s visibility', () => {
  function tree(): TreeState {
    let s = apply(
      family(),
      put('person', person('kid', { managedBy: ['me'] })),
      put('attribute', attr('a-kid', 'kid', 'india.native', 'KidNative')),
      put('attribute', attr('a-me-special', 'me', 'india.gotra', 'MeGotra', { sensitivity: 'special' })),
    );
    s = withMember(s, 'u-ed', 'editor', 'dad');
    s = withMember(s, 'u-me', 'contributor', 'me');
    return deepFreeze(s);
  }
  const seen = (s: TreeState, v: string): string => JSON.stringify(projectState(s, v, TODAY));

  it("marking a guarded minor deceased would expose the minor's data, so editors are denied", () => {
    const s = tree();
    expect(seen(s, 'u-ed')).not.toContain('KidNative');
    const body: OpBody = { type: 'entity.patch', entity: 'person', id: 'kid', patch: { living: 'deceased' } };
    expect(seen(apply(s, body), 'u-ed')).toContain('KidNative'); // the leak the rule prevents
    expect(authorize(s, 'u-ed', body).kind).toBe('deny');
    expect(authorize(s, 'u-me', body).kind).toBe('allow'); // the guardian may
    expect(authorize(s, OWNER, body).kind).toBe('allow');
  });

  it('merging a claimed person into a node with wider privacy would expose them, so editors are denied', () => {
    let s = tree();
    s = apply(s, put('person', person('wide', { sex: 'female', privacy: { special: 'members' } })));
    const body: OpBody = { type: 'person.merge', keepId: 'wide', mergeId: 'me' };
    expect(seen(s, 'u-ed')).not.toContain('MeGotra');
    expect(seen(apply(s, body), 'u-ed')).toContain('MeGotra'); // the leak the rule prevents
    expect(authorize(s, 'u-ed', body).kind).toBe('deny');
    expect(authorize(s, OWNER, body).kind).toBe('allow');
  });

  it("merging a node guarded by the editor into a claimed person would make the editor 'self', so editors are denied", () => {
    let s = tree();
    s = apply(s, put('person', person('decoy', { sex: 'female', managedBy: ['dad'] })));
    const body: OpBody = { type: 'person.merge', keepId: 'me', mergeId: 'decoy' };
    expect(seen(apply(s, body), 'u-ed')).toContain('MeGotra'); // the leak the rule prevents
    expect(authorize(s, 'u-ed', body).kind).toBe('deny');
  });

  it('editors cannot re-point the fields that grant visibility on records of a protected person', () => {
    let s = tree();
    s = apply(
      s,
      put('media', { id: 'm-me', kind: 'photo', storageKey: 'k', mime: 'image/jpeg', bytes: 1, personIds: ['me'], uploadedBy: 'u-me', createdAt: NOW, audience: 'self' }),
      put('note', { id: 'nt-me', personId: 'me', body: 'MyDiary', authorUserId: 'u-me', createdAt: NOW, audience: 'self' }),
    );
    const steal: OpBody[] = [
      { type: 'entity.patch', entity: 'media', id: 'm-me', patch: { uploadedBy: 'u-ed' } },
      { type: 'entity.patch', entity: 'note', id: 'nt-me', patch: { authorUserId: 'u-ed' } },
      { type: 'entity.patch', entity: 'note', id: 'nt-me', patch: { personId: 'bro' }, unset: ['audience'] },
      { type: 'entity.patch', entity: 'attribute', id: 'a-me-special', patch: { sensitivity: 'normal' } },
      { type: 'entity.patch', entity: 'attribute', id: 'a-me-special', patch: { key: 'contact.x' } },
      { type: 'entity.patch', entity: 'attribute', id: 'a-me-special', patch: { personId: 'bro' } },
      { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { personId: 'bro' } },
    ];
    for (const b of steal) {
      expect(authorize(s, 'u-ed', b).kind, JSON.stringify(b)).toBe('deny');
      // Authorship is fixed for everyone (security review item 1); owners keep the other powers.
      const authorship = 'uploadedBy' in (b as { patch: object }).patch || 'authorUserId' in (b as { patch: object }).patch;
      expect(authorize(s, OWNER, b).kind).toBe(authorship ? 'deny' : 'allow');
    }
    // Leak check: re-pointing the note to an unclaimed person would show it to the editor.
    expect(seen(s, 'u-ed')).not.toContain('MyDiary');
    expect(seen(apply(s, steal[2] as OpBody), 'u-ed')).toContain('MyDiary');
    // Harmless edits on records the editor can see stay allowed; hidden ones (me's special
    // attribute) cannot be written blind (security review item 2).
    expect(authorize(s, 'u-ed', { type: 'entity.patch', entity: 'attribute', id: 'a-me-special', patch: { value: 'x' } }).kind).toBe('deny');
    expect(authorize(s, 'u-ed', { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { primary: false } }).kind).toBe('allow');
  });

  it('editors may still merge unprotected people and their own node', () => {
    let s = tree();
    s = apply(s, put('person', person('dup1')), put('person', person('dup2')), put('person', person('dad2', { sex: 'male' })));
    expect(authorize(s, 'u-ed', { type: 'person.merge', keepId: 'dup1', mergeId: 'dup2' }).kind).toBe('allow');
    expect(authorize(s, 'u-ed', { type: 'person.merge', keepId: 'dad', mergeId: 'dad2' }).kind).toBe('allow');
  });
});

describe('projection scales with tree size', () => {
  // isMinor used to scan every event for every person (O(persons x events)): about 3 s here.
  it('projects a 2500-person tree quickly', () => {
    const ops: OpBody[] = [];
    for (let i = 0; i < 2500; i++) {
      ops.push(put('person', person(`p${i}`)), put('event', event(`b${i}`, `p${i}`, 'birth', gdate(1940 + (i % 80)))), put('event', event(`r${i}`, `p${i}`, 'residence')));
    }
    const s = apply(family(), ...ops);
    const t = performance.now();
    projectState(s, OWNER, TODAY);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
