import { describe, expect, it } from 'vitest';
import { applyOp, applyOps, validateState, type OpBody, type TreeState } from '../src/index';
import {
  NOW,
  apply,
  attr,
  base,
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
  withoutNewRecords,
} from './helpers';

function undo(after: TreeState, inverse: OpBody[], now = NOW + 1): TreeState {
  return applyOps(after, inverse, ctx('u-owner', now)).state;
}

describe('entity.put', () => {
  it('creates a record, shares untouched collections, inverse deletes it', () => {
    const s0 = deepFreeze(family());
    const r = applyOp(s0, put('person', person('x')), ctx());
    expect(r.state.persons.x).toEqual(person('x'));
    expect(r.state.names).toBe(s0.names);
    expect(r.state.persons).not.toBe(s0.persons);
    expect(s0.persons.x).toBeUndefined();
    expect(r.inverse).toEqual([{ type: 'entity.delete', entity: 'person', id: 'x' }]);
    const back = undo(r.state, r.inverse);
    expect(back.persons.x?.deletedAt).toBe(NOW + 1);
    expect(withoutNewRecords(back, s0)).toStrictEqual(s0);
  });

  it('error codes', () => {
    const s = family();
    expectOpError(() => applyOp(s, put('person', person('me')), ctx()), 'already-exists');
    expectOpError(() => applyOp(s, put('name', name('n2', 'ghost', 'X')), ctx()), 'not-found');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'me')), ctx()), 'self-link');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'dad', 'adoptive')), ctx()), 'duplicate-link');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'gf')), ctx()), 'too-many-birth-parents');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'gf', 'me', 'adoptive')), ctx()), 'cycle');
    expectOpError(() => applyOp(s, put('union', union('u', 'me', 'me')), ctx()), 'self-link');
    expectOpError(() => applyOp(s, put('tie', { id: 't', fromId: 'me', toId: 'me', kind: 'godparent' }), ctx()), 'self-link');
    expectOpError(() => applyOp(s, put('name', name('n2', 'me', 'Other')), ctx()), 'conflict');
    expectOpError(() => applyOp(s, put('person', { ...person('y'), claimedBy: 'u1' }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('person', { ...person('y'), deletedAt: 1 }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('person', { ...person('y'), sex: 'x' as never }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('person', { ...person('y'), extra: 1 } as never), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'gf', 'step', { siblingRank: 0 })), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'gf', 'step', { siblingRank: 1.5 })), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('event', { id: 'e', type: 'custom' }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('event', { id: 'e', type: 'custom', personId: 'me', unionId: 'u-p' }), ctx()), 'invalid');
    expectOpError(() => applyOp(s, put('parentLink', link('l', 'me', 'gf', 'step', { unionId: 'u-p' })), ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'nope' } as never, ctx()), 'invalid');
    expectOpError(() => applyOp(s, JSON.parse('{"type":"entity.put","entity":"person","value":{"__proto__":{"x":1},"id":"z"}}'), ctx()), 'invalid');
  });

  it('enforces at most one active attribute per key', () => {
    const s = apply(family(), put('attribute', attr('a1', 'me', 'india.gotra', 'Kashyap', { sensitivity: 'special' })));
    expectOpError(() => applyOp(s, put('attribute', attr('a2', 'me', 'india.gotra', 'Bharadwaj')), ctx()), 'conflict');
    const s2 = apply(s, { type: 'entity.delete', entity: 'attribute', id: 'a1' });
    expect(() => apply(s2, put('attribute', attr('a2', 'me', 'india.gotra', 'Bharadwaj')))).not.toThrow();
  });

  it('references to deleted records are rejected with "deleted"', () => {
    const s = apply(family(), put('person', person('x')), { type: 'entity.delete', entity: 'person', id: 'x' });
    expectOpError(() => applyOp(s, put('name', name('nx', 'x', 'X')), ctx()), 'deleted');
  });
});

describe('entity.patch', () => {
  it('shallow-merges, unsets, and produces an exact inverse', () => {
    const s0 = deepFreeze(apply(family(), put('person', person('x', { placeholder: true }))));
    const r = applyOp(s0, { type: 'entity.patch', entity: 'person', id: 'x', patch: { sex: 'male', managedBy: ['dad'] }, unset: ['placeholder'] }, ctx());
    expect(r.state.persons.x).toEqual({ ...person('x'), sex: 'male', managedBy: ['dad'] });
    expect(r.inverse).toEqual([
      { type: 'entity.patch', entity: 'person', id: 'x', patch: { sex: 'unknown', placeholder: true }, unset: ['managedBy'] },
    ]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('treats undefined patch values as removal', () => {
    const s0 = apply(family(), put('person', person('x', { placeholder: true })));
    const r = applyOp(s0, { type: 'entity.patch', entity: 'person', id: 'x', patch: { placeholder: undefined } }, ctx());
    expect('placeholder' in (r.state.persons.x ?? {})).toBe(false);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('error codes', () => {
    const s = apply(family(), put('person', person('x')), { type: 'entity.delete', entity: 'person', id: 'x' });
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'ghost', patch: {} }, ctx()), 'not-found');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'x', patch: { sex: 'male' } }, ctx()), 'deleted');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { id: 'y' } as never }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { deletedAt: 5 } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { claimedBy: 'u' } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: {}, unset: ['claimedBy'] }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: {}, unset: ['sex'] }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'parentLink', id: 'l-me-dad', patch: { parentId: 'me' } }, ctx()), 'self-link');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'parentLink', id: 'l-dad-gf', patch: { parentId: 'me' }, unset: ['unionId'] }, ctx()), 'cycle');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'parentLink', id: 'l-dad-gf', patch: { parentId: 'mum' } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'parentLink', id: 'l-me-dad', patch: { siblingRank: -1 } }, ctx()), 'invalid');
    expectOpError(() => applyOp(s, { type: 'entity.patch', entity: 'person', id: 'me', patch: { managedBy: ['me'] } }, ctx()), 'self-link');
  });
});

describe('entity.delete / entity.restore', () => {
  it('soft-deletes simple records and restores exactly', () => {
    const s0 = deepFreeze(family());
    const r = applyOp(s0, { type: 'entity.delete', entity: 'name', id: 'n-me' }, ctx());
    expect(r.state.names['n-me']?.deletedAt).toBe(NOW);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
    expectOpError(() => applyOp(r.state, { type: 'entity.delete', entity: 'name', id: 'n-me' }, ctx()), 'deleted');
    expectOpError(() => applyOp(s0, { type: 'entity.delete', entity: 'name', id: 'ghost' }, ctx()), 'not-found');
    expectOpError(() => applyOp(s0, { type: 'entity.restore', entity: 'name', id: 'n-me' }, ctx()), 'invalid');
    expectOpError(() => applyOp(s0, { type: 'entity.restore', entity: 'name', id: 'ghost' }, ctx()), 'not-found');
  });

  it('restore re-validates references and its inverse keeps the original deletedAt', () => {
    const s1 = apply(family(), { type: 'entity.delete', entity: 'name', id: 'n-me' });
    const r = applyOp(s1, { type: 'entity.restore', entity: 'name', id: 'n-me' }, ctx('u-owner', NOW + 50));
    expect(r.state.names['n-me']?.deletedAt).toBeUndefined();
    expect(r.inverse).toEqual([{ type: 'entity.delete', entity: 'name', id: 'n-me', at: NOW }]);
    expect(undo(r.state, r.inverse, NOW + 99)).toStrictEqual(s1);
    const s2 = apply(s1, put('name', name('n-me2', 'me', 'Asha2')));
    expectOpError(() => applyOp(s2, { type: 'entity.restore', entity: 'name', id: 'n-me' }, ctx()), 'conflict');
    const s3 = apply(family(), { type: 'entity.delete', entity: 'person', id: 'me' });
    expectOpError(() => applyOp(s3, { type: 'entity.restore', entity: 'name', id: 'n-me' }, ctx()), 'deleted');
  });

  it('deleting a person cascades and the inverse restores everything exactly', () => {
    const s0 = deepFreeze(
      apply(
        family(),
        put('person', person('kid', { managedBy: ['dad', 'me'] })),
        put('person', person('sp', { sex: 'male' })),
        put('union', union('u-me', 'me', 'sp')),
        put('parentLink', link('l-kid-me', 'kid', 'me', 'birth', { unionId: 'u-me' })),
        put('parentLink', link('l-kid-sp', 'kid', 'sp', 'birth', { unionId: 'u-me' })),
        put('event', { id: 'e-wed', unionId: 'u-me', type: 'marriage' }),
        put('tie', { id: 't1', fromId: 'gf', toId: 'me', kind: 'godparent' }),
        put('attribute', attr('a-me', 'me', 'contact.email', 'a@x')),
        put('name', name('n-me-deva', 'me', 'आशा', { script: 'Deva', variantOf: 'n-me' })),
        put('note', { id: 'note1', personId: 'me', body: 'hi', authorUserId: 'u-owner', createdAt: NOW }),
        put('note', { id: 'note2', body: 'tree note', authorUserId: 'u-owner', createdAt: NOW }),
        put('media', { id: 'm-solo', kind: 'photo', storageKey: 'k1', mime: 'image/jpeg', bytes: 1, personIds: ['me'], uploadedBy: 'u-owner', createdAt: NOW }),
        put('media', { id: 'm-group', kind: 'photo', storageKey: 'k2', mime: 'image/jpeg', bytes: 1, personIds: ['me', 'bro'], uploadedBy: 'u-owner', createdAt: NOW }),
      ),
    );
    expect(validateState(s0)).toEqual([]);
    const r = applyOp(s0, { type: 'entity.delete', entity: 'person', id: 'me' }, ctx('u-owner', NOW + 10));
    const s1 = r.state;
    expect(validateState(s1)).toEqual([]);
    const at = NOW + 10;
    for (const [coll, id] of [
      ['persons', 'me'], ['names', 'n-me'], ['names', 'n-me-deva'], ['parentLinks', 'l-me-dad'], ['parentLinks', 'l-me-mum'],
      ['parentLinks', 'l-kid-me'], ['unions', 'u-me'], ['events', 'e-wed'], ['events', 'e-me-birth'], ['ties', 't1'],
      ['attributes', 'a-me'], ['notes', 'note1'], ['media', 'm-solo'],
    ] as const) {
      expect((s1[coll] as Record<string, { deletedAt?: number }>)[id]?.deletedAt, `${coll}/${id}`).toBe(at);
    }
    expect(s1.parentLinks['l-kid-sp']?.unionId).toBeUndefined();
    expect(s1.parentLinks['l-kid-sp']?.deletedAt).toBeUndefined();
    expect(s1.persons.kid?.managedBy).toEqual(['dad']);
    expect(s1.media['m-group']?.personIds).toEqual(['bro']);
    expect(s1.notes.note2?.deletedAt).toBeUndefined();
    expect(s1.media['m-solo']?.personIds).toEqual(['me']);
    expect(undo(s1, r.inverse)).toStrictEqual(s0);
  });

  it('deleting the only guardian unsets managedBy', () => {
    const s0 = apply(family(), put('person', person('kid', { managedBy: ['me'] })));
    const r = applyOp(s0, { type: 'entity.delete', entity: 'person', id: 'me' }, ctx());
    expect(r.state.persons.kid?.managedBy).toBeUndefined();
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('deleting a claimed person is a conflict', () => {
    const s = apply(
      family(),
      { type: 'member.put', member: { userId: 'u1', role: 'viewer', joinedAt: NOW } },
      { type: 'claim.request', claim: { id: 'c1', personId: 'me', userId: 'u1', status: 'pending', requestedAt: NOW } },
      { type: 'claim.decide', id: 'c1', status: 'approved' },
    );
    expectOpError(() => applyOp(s, { type: 'entity.delete', entity: 'person', id: 'me' }, ctx()), 'conflict');
  });

  it('deleting a union deletes couple events and detaches children', () => {
    const s0 = deepFreeze(apply(family(), put('event', { id: 'e-wed', unionId: 'u-p', type: 'marriage' })));
    const r = applyOp(s0, { type: 'entity.delete', entity: 'union', id: 'u-p' }, ctx());
    expect(r.state.events['e-wed']?.deletedAt).toBe(NOW);
    expect(r.state.parentLinks['l-me-dad']?.unionId).toBeUndefined();
    expect(validateState(r.state)).toEqual([]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s0);
  });

  it('deleting a place detaches events; deleting a name detaches its variants', () => {
    const s0 = deepFreeze(
      apply(
        family(),
        put('place', { id: 'pune', name: 'Pune' }),
        put('event', event('e-x', 'me', 'residence', undefined, { placeId: 'pune' })),
        put('name', name('n-deva', 'me', 'आशा', { script: 'Deva', variantOf: 'n-me' })),
      ),
    );
    const r1 = applyOp(s0, { type: 'entity.delete', entity: 'place', id: 'pune' }, ctx());
    expect(r1.state.events['e-x']?.placeId).toBeUndefined();
    expect(undo(r1.state, r1.inverse)).toStrictEqual(s0);
    const r2 = applyOp(s0, { type: 'entity.delete', entity: 'name', id: 'n-me' }, ctx());
    expect(r2.state.names['n-deva']?.variantOf).toBeUndefined();
    expect(validateState(r2.state)).toEqual([]);
    expect(undo(r2.state, r2.inverse)).toStrictEqual(s0);
  });

  it('restoring a person restores only the person', () => {
    const s1 = apply(family(), { type: 'entity.delete', entity: 'person', id: 'me' });
    const r = applyOp(s1, { type: 'entity.restore', entity: 'person', id: 'me' }, ctx());
    expect(r.state.persons.me?.deletedAt).toBeUndefined();
    expect(r.state.names['n-me']?.deletedAt).toBe(NOW);
    expect(validateState(r.state)).toEqual([]);
    expect(undo(r.state, r.inverse)).toStrictEqual(s1);
  });
});

describe('batch atomicity', () => {
  it('fails as a whole and leaves the input untouched', () => {
    const s0 = deepFreeze(family());
    expectOpError(
      () => applyOp(s0, { type: 'batch', ops: [put('person', person('a')), put('person', person('b')), put('name', name('nn', 'ghost', 'X'))] }, ctx()),
      'not-found',
    );
    expect(s0.persons.a).toBeUndefined();
  });

  it('applies sequentially; each step is validated; inverse undoes in reverse', () => {
    const s0 = deepFreeze(family());
    const body: OpBody = {
      type: 'batch',
      ops: [
        put('person', person('a')),
        put('parentLink', link('la', 'a', 'me')),
        { type: 'entity.patch', entity: 'person', id: 'a', patch: { sex: 'female' } },
        { type: 'entity.delete', entity: 'parentLink', id: 'la' },
      ],
    };
    const r = applyOp(s0, body, ctx());
    expect(r.state.persons.a?.sex).toBe('female');
    expect(r.state.parentLinks.la?.deletedAt).toBe(NOW);
    expect(r.inverse.map((b) => b.type)).toEqual(['entity.restore', 'entity.patch', 'entity.delete', 'entity.delete']);
    expect(withoutNewRecords(undo(r.state, r.inverse), s0)).toStrictEqual(s0);
    expect(applyOps(s0, [], ctx()).state).toBe(s0);
  });

  it('rejects intermediate invalid states even if the end state would be valid', () => {
    const s = family();
    expectOpError(
      () =>
        applyOp(
          s,
          { type: 'batch', ops: [put('parentLink', link('x1', 'me', 'gf')), { type: 'entity.delete', entity: 'parentLink', id: 'l-me-dad' }] },
          ctx(),
        ),
      'too-many-birth-parents',
    );
  });
});
