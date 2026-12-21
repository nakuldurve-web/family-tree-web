/** Projection-only bodies: entity.forget, and suggestions carrying hiddenOps. */
import { describe, expect, it } from 'vitest';
import { applyOp, authorize, opAffectsVisibility, validateState, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, apply, ctx, deepFreeze, event, expectOpError, family, name, put, withMember } from './helpers';

const forget = (entity: string, id: string): OpBody => ({ type: 'entity.forget', entity, id }) as OpBody;

function tree(): TreeState {
  return deepFreeze(
    apply(
      family(),
      put('place', { id: 'pune', name: 'Pune' }),
      put('event', event('e-res', 'bro', 'residence', undefined, { placeId: 'pune' })),
      put('name', name('n-dad-deva', 'dad', 'रवि', { script: 'Deva', variantOf: 'n-dad' })),
      put('tie', { id: 't-1', fromId: 'gf', toId: 'bro', kind: 'godparent' }),
    ),
  );
}

describe('entity.forget', () => {
  it('removes the record outright, with no tombstone and no inverse', () => {
    const r = applyOp(tree(), forget('tie', 't-1'), ctx());
    expect(r.state.ties['t-1']).toBeUndefined();
    expect('t-1' in r.state.ties).toBe(false);
    expect(r.inverse).toEqual([]);
    expect(validateState(r.state)).toEqual([]);
    // Tombstones too.
    const s = apply(tree(), { type: 'entity.delete', entity: 'tie', id: 't-1' });
    expect('t-1' in applyOp(s, forget('tie', 't-1'), ctx()).state.ties).toBe(false);
  });

  it('is idempotent: forgetting a missing record changes nothing', () => {
    const s = tree();
    const r = applyOp(s, forget('tie', 'never'), ctx());
    expect(r.state).toStrictEqual(s);
    expect(r.inverse).toEqual([]);
  });

  it('refuses to leave records pointing at what it removes', () => {
    expectOpError(() => applyOp(tree(), forget('place', 'pune'), ctx()), 'conflict');
    expectOpError(() => applyOp(tree(), forget('person', 'bro'), ctx()), 'conflict');
    expectOpError(() => applyOp(tree(), forget('union', 'u-p'), ctx()), 'conflict');
    expectOpError(() => applyOp(tree(), forget('name', 'n-dad'), ctx()), 'conflict');
    // In a batch, after the referrers are gone, it succeeds.
    const r = applyOp(tree(), { type: 'batch', ops: [forget('event', 'e-res'), forget('place', 'pune')] }, ctx());
    expect(r.state.places.pune).toBeUndefined();
    expect(validateState(r.state)).toEqual([]);
  });

  it('rejects malformed bodies', () => {
    expectOpError(() => applyOp(tree(), forget('nope', 't-1'), ctx()), 'invalid');
    expectOpError(() => applyOp(tree(), forget('tie', 'a.b'), ctx()), 'invalid');
  });

  it('is never accepted from a client, never suggested, and treated as visibility-changing', () => {
    const s = withMember(tree(), 'u-ed', 'editor');
    for (const actor of [OWNER, 'u-ed']) {
      expect(authorize(s, actor, forget('tie', 't-1')).kind).toBe('deny');
      expect(authorize(s, actor, { type: 'batch', ops: [forget('tie', 't-1')] }).kind).toBe('deny');
    }
    expectOpError(
      () => applyOp(s, { type: 'suggestion.create', suggestion: { id: 's-f', authorUserId: OWNER, ops: [forget('tie', 't-1')], status: 'pending', createdAt: NOW } }, ctx()),
      'invalid',
    );
    expect(opAffectsVisibility(forget('tie', 't-1'))).toBe(true);
  });
});

describe('Suggestion.hiddenOps', () => {
  const sugg = (extra: object, ops: OpBody[] = []): OpBody =>
    ({ type: 'suggestion.create', suggestion: { id: 's-h', authorUserId: OWNER, ops, status: 'pending', createdAt: NOW, ...extra } }) as OpBody;

  it('lets a projected copy have no visible ops', () => {
    expectOpError(() => applyOp(tree(), sugg({}), ctx()), 'invalid');
    expectOpError(() => applyOp(tree(), sugg({ hiddenOps: 0 }), ctx()), 'invalid');
    expectOpError(() => applyOp(tree(), sugg({ hiddenOps: 1.5 }), ctx()), 'invalid');
    const s = applyOp(tree(), sugg({ hiddenOps: 2 }), ctx()).state;
    expect(validateState(s)).toEqual([]);
    const bad = structuredClone(s);
    delete bad.suggestions['s-h']!.hiddenOps;
    expect(validateState(bad).map((i) => i.code)).toEqual(['invalid-record']);
  });

  it('is refused from clients in governance.restore too, as is a projection-only op inside a restored suggestion', () => {
    const s = withMember(applyOp(tree(), sugg({}, [put('tie', { id: 't-2', fromId: 'gm', toId: 'me', kind: 'sworn' })]), ctx()).state, 'u-adm', 'admin');
    const stored = s.suggestions['s-h']!;
    const restore = (sug: object): OpBody => ({ type: 'governance.restore', suggestions: [sug] }) as OpBody;
    for (const actor of [OWNER, 'u-adm']) {
      // The server's own inverse of a decision restores the full record: allowed.
      expect(authorize(s, actor, restore(stored), undefined, { fromLog: true }).kind).toBe('allow');
      // A projected copy would replace the full suggestion with its redaction.
      expect(authorize(s, actor, restore({ ...stored, ops: [], hiddenOps: 1 }), undefined, { fromLog: true }).kind).toBe('deny');
      expect(authorize(s, actor, { type: 'batch', ops: [restore({ ...stored, hiddenOps: 2 })] }, undefined, { fromLog: true }).kind).toBe('deny');
      // entity.forget is never applied on a server, so it may not wait inside a suggestion either.
      expect(authorize(s, actor, restore({ ...stored, ops: [forget('tie', 't-1')] }), undefined, { fromLog: true }).kind).toBe('deny');
      expect(authorize(s, actor, restore({ ...stored, ops: [{ type: 'batch', ops: [forget('tie', 't-1')] }] }), undefined, { fromLog: true }).kind).toBe('deny');
    }
  });

  it('approving a projected copy applies only its visible ops', () => {
    const s = applyOp(tree(), sugg({ hiddenOps: 1 }, [put('tie', { id: 't-2', fromId: 'gm', toId: 'me', kind: 'sworn' })]), ctx()).state;
    const r = applyOp(s, { type: 'suggestion.decide', id: 's-h', status: 'approved' }, ctx());
    expect(r.state.ties['t-2']).toBeDefined();
    expect(r.state.suggestions['s-h']).toMatchObject({ status: 'approved', hiddenOps: 1 });
    const empty = applyOp(tree(), sugg({ hiddenOps: 3 }), ctx()).state;
    expect(applyOp(empty, { type: 'suggestion.decide', id: 's-h', status: 'approved' }, ctx()).state.suggestions['s-h']?.status).toBe('approved');
  });
});
