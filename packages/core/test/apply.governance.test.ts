import { describe, expect, it } from 'vitest';
import { applyOp, applyOps, validateState, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, apply, ctx, deepFreeze, expectOpError, family, name, person, put, withMember, withoutNewRecords } from './helpers';

const undo = (s: TreeState, inv: OpBody[]): TreeState => applyOps(s, inv, ctx(OWNER, NOW + 1)).state;

describe('settings.patch', () => {
  it('shallow-merges and undoes exactly, including removal of new optional keys', () => {
    const s0 = deepFreeze(family());
    const r = applyOp(
      s0,
      { type: 'settings.patch', patch: { name: 'Renamed', founderIds: ['gf'], referenceLocation: { lat: 18.5, lng: 73.8, tz: 'Asia/Kolkata' } } },
      ctx(),
    );
    expect(r.state.settings).toMatchObject({ name: 'Renamed', founderIds: ['gf'] });
    expect(r.inverse).toEqual([{ type: 'settings.patch', patch: { name: 'Test tree' }, unset: ['founderIds', 'referenceLocation'] }]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
    const r2 = applyOp(r.state, { type: 'settings.patch', patch: {}, unset: ['founderIds'] }, ctx());
    expect(r2.state.settings.founderIds).toBeUndefined();
    expect(undo(r2.state, r2.inverse)).toStrictEqual(r.state);
  });

  it('validates', () => {
    const s = family();
    expectOpError(() => applyOp(s, { type: 'settings.patch', patch: { minorAge: -1 } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'settings.patch', patch: { bogus: 1 } as never }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'settings.patch', patch: {}, unset: ['name'] }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'settings.patch', patch: { privacy: { livingAdult: {} } as never } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'settings.patch', patch: { founderIds: ['ghost'] } }, ctx()), 'not-found');
  });
});

describe('members', () => {
  it('put / patch / remove with exact inverses', () => {
    const s0 = deepFreeze(family());
    const put1 = applyOp(s0, { type: 'member.put', member: { userId: 'u1', role: 'editor', joinedAt: NOW } }, ctx());
    expect(put1.inverse).toEqual([{ type: 'member.remove', userId: 'u1' }]);
    expect(withoutNewRecords(undo(put1.state, put1.inverse), s0)).toStrictEqual(s0);
    const s1 = deepFreeze(put1.state);
    const p = applyOp(s1, { type: 'member.patch', userId: 'u1', patch: { role: 'admin', displayName: 'Uma' } }, ctx());
    expect(p.state.members.u1).toMatchObject({ role: 'admin', displayName: 'Uma' });
    expect(undo(p.state, p.inverse)).toStrictEqual(s1);
    const rm = applyOp(s1, { type: 'member.remove', userId: 'u1' }, ctx());
    expect(rm.state.members.u1?.removedAt).toBe(NOW);
    expect(undo(rm.state, rm.inverse)).toStrictEqual(s1);
    // re-adding a removed member replaces the record and undoes to the removed one
    const s2 = deepFreeze(rm.state);
    const re = applyOp(s2, { type: 'member.put', member: { userId: 'u1', role: 'viewer', joinedAt: NOW + 9 } }, ctx());
    expect(re.state.members.u1).toEqual({ userId: 'u1', role: 'viewer', joinedAt: NOW + 9 });
    expect(undo(re.state, re.inverse)).toStrictEqual(s2);
  });

  it('error codes and owner rules', () => {
    const s = withMember(family(), 'u1', 'editor');
    expectOpError(() => applyOp(s, { type: 'member.put', member: { userId: 'u1', role: 'viewer', joinedAt: NOW } }, ctx()), 'already-exists');
    expectOpError(() => applyOp(s, { type: 'member.put', member: { userId: 'u2', role: 'owner', joinedAt: NOW } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'member.put', member: { userId: 'u2', role: 'boss' as never, joinedAt: NOW } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'member.patch', userId: 'ghost', patch: {} }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'member.remove', userId: 'ghost' }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'member.remove', userId: OWNER }, ctx()), 'forbidden');
    expectOpError(() => applyOp(s, { type: 'member.patch', userId: OWNER, patch: { removedAt: NOW } }, ctx()), 'forbidden');
    expectOpError(() => applyOp(s, { type: 'member.patch', userId: OWNER, patch: { role: 'admin' } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'member.patch', userId: 'u1', patch: { personId: 'me' } }, ctx()), 'invalid');
    const removed = apply(s, { type: 'member.remove', userId: 'u1' });
    expectOpError(() => applyOp(removed, { type: 'member.remove', userId: 'u1' }, ctx()), 'deleted');
  });

  it('ownership transfer in one batch', () => {
    const s = withMember(family(), 'u1', 'admin');
    const t = apply(s, { type: 'batch', ops: [{ type: 'member.patch', userId: 'u1', patch: { role: 'owner' } }, { type: 'member.patch', userId: OWNER, patch: { role: 'admin' } }] });
    expect(t.members.u1?.role).toBe('owner');
    expect(validateState(t)).toEqual([]);
  });
});

describe('claims', () => {
  const request = (id: string, personId: string, userId: string): OpBody => ({
    type: 'claim.request',
    claim: { id, personId, userId, status: 'pending', requestedAt: NOW },
  });

  it('request, approve, revoke with exact governance inverses', () => {
    const s0 = deepFreeze(withMember(family(), 'u1', 'viewer'));
    const r1 = applyOp(s0, request('c1', 'me', 'u1'), ctx('u1'));
    expect(r1.inverse).toEqual([{ type: 'claim.decide', id: 'c1', status: 'rejected' }]);
    expect(withoutNewRecords(undo(r1.state, r1.inverse), s0)).toStrictEqual(s0);
    const s1 = deepFreeze(r1.state);
    const r2 = applyOp(s1, { type: 'claim.decide', id: 'c1', status: 'approved' }, ctx());
    expect(r2.state.persons.me?.claimedBy).toBe('u1');
    expect(r2.state.members.u1?.personId).toBe('me');
    expect(r2.state.claims.c1).toMatchObject({ status: 'approved', decidedBy: OWNER, decidedAt: NOW });
    expect(validateState(r2.state)).toEqual([]);
    expect(r2.inverse[0]).toMatchObject({ type: 'governance.restore', claims: [s1.claims.c1], members: [s1.members.u1], persons: [s1.persons.me] });
    expect(undo(r2.state, r2.inverse)).toStrictEqual(s1);
    const s2 = deepFreeze(r2.state);
    const r3 = applyOp(s2, { type: 'claim.decide', id: 'c1', status: 'revoked' }, ctx());
    expect(r3.state.persons.me?.claimedBy).toBeUndefined();
    expect(r3.state.members.u1?.personId).toBeUndefined();
    expect(validateState(r3.state)).toEqual([]);
    expect(undo(r3.state, r3.inverse)).toStrictEqual(s2);
  });

  it('error codes', () => {
    const s = withMember(withMember(apply(family(), put('person', person('ph', { placeholder: true }))), 'u1', 'viewer', 'me'), 'u2', 'viewer');
    expectOpError(() => applyOp(s, request('claim-u1-me', 'bro', 'u3'), ctx()), 'already-exists');
    expectOpError(() => applyOp(s, request('c', 'ghost', 'u2'), ctx()), 'not-found');
    expectOpError(() => applyOp(s, request('c', 'ph', 'u2'), ctx()), 'invalid');
    expectOpError(() => applyOp(s, request('c', 'me', 'u2'), ctx()), 'conflict');
    expectOpError(() => applyOp(s, request('c', 'bro', 'u1'), ctx()), 'conflict');
    expectOpError(() => applyOp(s, { type: 'claim.request', claim: { id: 'c', personId: 'bro', userId: 'u2', status: 'approved', requestedAt: NOW } }, ctx()), 'invalid');
    const s2 = apply(s, request('c2', 'bro', 'u2'));
    expectOpError(() => applyOp(s2, request('c3', 'bro', 'u2'), ctx()), 'conflict');
    expectOpError(() => applyOp(s2, { type: 'claim.decide', id: 'ghost', status: 'approved' }, ctx()), 'not-found');
    expectOpError(() => applyOp(s2, { type: 'claim.decide', id: 'c2', status: 'revoked' }, ctx()), 'conflict');
    expectOpError(() => applyOp(s2, { type: 'claim.decide', id: 'claim-u1-me', status: 'approved' }, ctx()), 'conflict');
    // approval needs an existing, active member
    const s3 = apply(s, request('c4', 'bro', 'u-nobody'));
    expectOpError(() => applyOp(s3, { type: 'claim.decide', id: 'c4', status: 'approved' }, ctx()), 'not-found');
    const s4 = apply(s2, { type: 'member.remove', userId: 'u2' });
    expectOpError(() => applyOp(s4, { type: 'claim.decide', id: 'c2', status: 'approved' }, ctx()), 'deleted');
    const s5 = apply(s2, { type: 'claim.decide', id: 'c2', status: 'rejected' });
    expectOpError(() => applyOp(s5, { type: 'claim.decide', id: 'c2', status: 'approved' }, ctx()), 'conflict');
  });
});

describe('suggestions', () => {
  const sug = (id: string, ops: OpBody[], author = 'u-c'): OpBody => ({
    type: 'suggestion.create',
    suggestion: { id, authorUserId: author, ops, status: 'pending', createdAt: NOW },
  });

  it('approval applies the ops atomically; undo reverts both', () => {
    const s0 = deepFreeze(apply(withMember(family(), 'u-c', 'contributor'), sug('s1', [put('person', person('new')), put('name', name('n-new', 'new', 'Neel'))])));
    const r = applyOp(s0, { type: 'suggestion.decide', id: 's1', status: 'approved', comment: 'thanks' }, ctx());
    expect(r.state.persons.new).toBeDefined();
    expect(r.state.suggestions.s1).toMatchObject({ status: 'approved', decidedBy: OWNER, comment: 'thanks' });
    expect(r.inverse[0]).toEqual({ type: 'governance.restore', suggestions: [s0.suggestions.s1] });
    expect(withoutNewRecords(undo(r.state, r.inverse), s0)).toStrictEqual(s0);
  });

  it('a failing suggestion is not applied and stays pending', () => {
    const s0 = apply(withMember(family(), 'u-c', 'contributor'), sug('s1', [put('person', person('new')), put('name', name('n', 'ghost', 'X'))]));
    expectOpError(() => applyOp(s0, { type: 'suggestion.decide', id: 's1', status: 'approved' }, ctx()), 'not-found');
  });

  it('reject / withdraw only change the status', () => {
    const s0 = deepFreeze(apply(family(), sug('s1', [put('person', person('new'))])));
    for (const status of ['rejected', 'withdrawn'] as const) {
      const r = applyOp(s0, { type: 'suggestion.decide', id: 's1', status }, ctx());
      expect(r.state.persons.new).toBeUndefined();
      expect(r.state.suggestions.s1?.status).toBe(status);
      expect(undo(r.state, r.inverse)).toStrictEqual(s0);
    }
  });

  it('error codes', () => {
    const s = apply(family(), sug('s1', [put('person', person('new'))]));
    expectOpError(() => applyOp(s, sug('s1', [put('person', person('x'))]), ctx()), 'already-exists');
    expectOpError(() => applyOp(s, sug('s2', []), ctx()), 'invalid');
    expectOpError(() => applyOp(s, sug('s2', [{ type: 'governance.restore' }]), ctx()), 'invalid');
    expectOpError(() => applyOp(s, sug('s2', [{ type: 'batch', ops: [{ type: 'suggestion.decide', id: 's1', status: 'approved' }] }]), ctx()), 'invalid');
    expectOpError(() => applyOp(s, sug('s2', [{ type: 'oops' } as never]), ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'suggestion.decide', id: 'ghost', status: 'rejected' }, ctx()), 'not-found');
    const s2 = apply(s, { type: 'suggestion.decide', id: 's1', status: 'rejected' });
    expectOpError(() => applyOp(s2, { type: 'suggestion.decide', id: 's1', status: 'approved' }, ctx()), 'conflict');
  });
});

describe('governance.restore', () => {
  it('restores records verbatim and is its own kind of inverse', () => {
    const s0 = deepFreeze(withMember(family(), 'u1', 'viewer'));
    const r = applyOp(s0, { type: 'governance.restore', members: [{ userId: 'u1', role: 'editor', joinedAt: 1 }] }, ctx());
    expect(r.state.members.u1).toEqual({ userId: 'u1', role: 'editor', joinedAt: 1 });
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
    expectOpError(() => applyOp(s0, { type: 'governance.restore', members: [{ userId: 'nobody', role: 'viewer', joinedAt: 1 }] }, ctx()), 'not-found');
    expectOpError(() => applyOp(s0, { type: 'governance.restore', persons: [{ ...person('me'), claimedBy: 'u1' }] }, ctx()), 'invalid');
  });
});
