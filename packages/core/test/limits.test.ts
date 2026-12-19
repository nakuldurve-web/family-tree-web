/** Record id rule, wire size limits, cumulative op nesting and JSON-safe stored values. */
import { describe, expect, it } from 'vitest';
import { RECORD_LIMITS, applyOp, applyOps, validateState, type OpBody, type TreeState } from '../src/index';
import { NOW, OWNER, apply, attr, ctx, expectOpError, family, link, name, person, put, withMember } from './helpers';

const corrupt = (mut: (s: TreeState) => void): TreeState => {
  const s = structuredClone(family());
  mut(s);
  return s;
};
const codes = (s: TreeState): string[] => validateState(s).map((i) => i.code).sort();

describe('record ids: 1–64 characters of [A-Za-z0-9_-]', () => {
  const UUID = '3f2b8c1e-9a4d-4e5f-8b6a-1c2d3e4f5a6b';

  it('accepts UUIDs and other ids within the rule', () => {
    for (const id of [UUID, 'x'.repeat(64), 'A_b-9', '0']) {
      const s = apply(family(), put('person', person(id)), put('name', name(`n-${id.slice(0, 50)}`, id, 'Kiran')));
      expect(validateState(s)).toEqual([]);
    }
  });

  it('rejects other characters, empty ids and ids over 64 characters', () => {
    for (const id of ['a.b', 'a:b', 'a~b', 'a b', 'a/b', 'ü', '', 'x'.repeat(65), '__proto__']) {
      expectOpError(() => applyOp(family(), put('person', person(id)), ctx()), 'invalid');
    }
    // References are ids too.
    expectOpError(() => applyOp(family(), put('name', name('n-x', 'me.2', 'Kiran')), ctx()), 'invalid');
    expectOpError(() => applyOp(family(), { type: 'member.put', member: { userId: 'u:1', role: 'viewer', joinedAt: NOW } }, ctx()), 'invalid');
  });

  it('validateState reports records with such ids', () => {
    expect(codes(corrupt((s) => (s.persons['a.b'] = person('a.b'))))).toEqual(['invalid-record']);
    expect(codes(corrupt((s) => (s.parentLinks['l~1'] = link('l~1', 'bro', 'gf', 'step'))))).toEqual(['invalid-record']);
    const long = 'y'.repeat(65);
    expect(codes(corrupt((s) => (s.names[long] = name(long, 'gf', 'Old', { primary: false }))))).toContain('invalid-record');
  });
});

describe('wire limits', () => {
  const text = (n: number): string => 'a'.repeat(n);
  const note = (body: string, extra: object = {}): OpBody => put('note', { id: 'nt', body, authorUserId: OWNER, createdAt: NOW, ...extra });

  it('free text is at most MAX_STRING (10,000) characters', () => {
    expect(RECORD_LIMITS.text).toBe(10_000);
    applyOp(family(), note(text(10_000)), ctx());
    expectOpError(() => applyOp(family(), note(text(10_001)), ctx()), 'invalid');
    expectOpError(() => applyOp(family(), { type: 'entity.patch', entity: 'name', id: 'n-me', patch: { parts: [{ type: 'given', value: text(10_001) }] } }, ctx()), 'invalid');
    expectOpError(() => applyOp(family(), put('attribute', attr('a-x', 'me', 'occupation', text(10_001))), ctx()), 'invalid');
    expect(codes(corrupt((s) => (s.events['e-me-birth'] = { ...s.events['e-me-birth']!, description: text(10_001) })))).toEqual(['invalid-record']);
  });

  it('display names are at most MAX_NAME (200) and tokens at most MAX_TOKEN (256)', () => {
    expectOpError(() => applyOp(family(), { type: 'settings.patch', patch: { name: text(201) } }, ctx()), 'invalid');
    expectOpError(() => applyOp(family(), { type: 'member.put', member: { userId: 'u-1', role: 'viewer', joinedAt: NOW, displayName: text(201) } }, ctx()), 'invalid');
    expectOpError(() => applyOp(family(), put('attribute', attr('a-x', 'me', text(257), 'v')), ctx()), 'invalid');
    applyOp(family(), put('attribute', attr('a-x', 'me', text(256), 'v')), ctx());
  });

  it('ranks and orders are safe integers', () => {
    const rank = (siblingRank: number): OpBody => ({ type: 'entity.patch', entity: 'parentLink', id: 'l-me-dad', patch: { siblingRank } });
    applyOp(family(), rank(Number.MAX_SAFE_INTEGER), ctx());
    expectOpError(() => applyOp(family(), rank(Number.MAX_SAFE_INTEGER + 1), ctx()), 'invalid');
    expectOpError(() => applyOp(family(), { type: 'entity.patch', entity: 'union', id: 'u-p', patch: { order: { dad: 2 ** 60 } } }, ctx()), 'invalid');
    expect(codes(corrupt((s) => (s.parentLinks['l-me-dad'] = { ...s.parentLinks['l-me-dad']!, siblingRank: 2 ** 53 })))).toEqual(['invalid-record']);
  });

  it('timestamps are integer milliseconds within the Date range', () => {
    expect(RECORD_LIMITS.millis).toBe(8_640_000_000_000_000);
    for (const at of [-1, 1.5, 8_640_000_000_000_001, Number.MAX_VALUE]) {
      expectOpError(() => applyOp(family(), note('x', { createdAt: at }), ctx()), 'invalid');
      expectOpError(() => applyOp(family(), { type: 'entity.delete', entity: 'name', id: 'n-me', at }, ctx()), 'invalid');
    }
    applyOp(family(), note('x', { createdAt: 8_640_000_000_000_000 }), ctx());
    expect(codes(corrupt((s) => (s.persons.me = { ...s.persons.me!, createdAt: 0.5 })))).toEqual(['invalid-record']);
    expect(codes(corrupt((s) => (s.settings.createdAt = -5)))).toEqual(['invalid-settings']);
  });

  it('the apply time is a storable timestamp too, even for ops that write none', () => {
    // A put stores no time of its own; accepting it at an unstorable time would let its author push
    // every replica's clock (HLCs follow the latest op) past what deletes and decisions can store.
    const putTie = put('tie', { id: 't-x', fromId: 'me', toId: 'bro', kind: 'sworn' });
    for (const now of [-1, 1.5, 8_640_000_000_000_001, 9_000_000_000_000_000, Number.NaN]) {
      expectOpError(() => applyOp(family(), putTie, { actor: OWNER, now }), 'invalid');
      expectOpError(() => applyOps(family(), [putTie], { actor: OWNER, now }), 'invalid');
    }
    expect(applyOp(family(), putTie, { actor: OWNER, now: 8_640_000_000_000_000 }).state.ties['t-x']).toBeDefined();
  });
});

describe('op nesting is counted through suggestions', () => {
  const leaf = put('person', person('deep'));
  const nest = (n: number, body: OpBody): OpBody => (n === 0 ? body : { type: 'batch', ops: [nest(n - 1, body)] });
  const suggest = (op: OpBody, id = 's-deep'): OpBody => ({
    type: 'suggestion.create',
    suggestion: { id, authorUserId: OWNER, ops: [op], status: 'pending', createdAt: NOW },
  });

  it('allows 16 levels below the top-level body and no more', () => {
    expect(RECORD_LIMITS.opDepth).toBe(16);
    applyOp(family(), nest(16, leaf), ctx());
    expectOpError(() => applyOp(family(), nest(17, leaf), ctx()), 'invalid');
  });

  it('a suggestion’s ops sit one level below its create body, wherever that is', () => {
    applyOp(family(), suggest(nest(15, leaf)), ctx());
    expectOpError(() => applyOp(family(), suggest(nest(16, leaf)), ctx()), 'invalid');
    applyOp(family(), nest(3, suggest(nest(12, leaf))), ctx());
    expectOpError(() => applyOp(family(), nest(3, suggest(nest(13, leaf))), ctx()), 'invalid');
  });

  it('every suggestion that can be created can be approved', () => {
    const s = apply(family(), suggest(nest(15, leaf)));
    const after = applyOp(s, { type: 'suggestion.decide', id: 's-deep', status: 'approved' }, ctx()).state;
    expect(after.persons.deep).toBeDefined();
    // ...also when the decide itself is nested (the ops are then deeper still).
    const s2 = apply(family(), suggest(nest(13, leaf)));
    applyOp(s2, nest(2, { type: 'suggestion.decide', id: 's-deep', status: 'approved' }), ctx());
    expectOpError(() => applyOp(s2, nest(3, { type: 'suggestion.decide', id: 's-deep', status: 'approved' }), ctx()), 'invalid');
  });

  it('stored suggestion records are validated the same way', () => {
    const ok = apply(family(), suggest(nest(15, leaf)));
    expect(validateState(ok)).toEqual([]);
    const bad = structuredClone(ok);
    bad.suggestions['s-deep']!.ops = [nest(16, leaf)];
    expect(codes(bad)).toEqual(['invalid-record']);
  });
});

describe('stored values are JSON-safe', () => {
  it('undefined entries inside nested values are dropped, so states and inverses survive JSON', () => {
    const s = withMember(family(), 'u-1', 'viewer');
    const body = { type: 'entity.patch', entity: 'person', id: 'bro', patch: { privacy: { names: 'admins', dates: undefined } } } as unknown as OpBody;
    const r = applyOp(s, body, ctx());
    expect(Object.keys(r.state.persons.bro?.privacy ?? {})).toEqual(['names']);
    expect(JSON.parse(JSON.stringify(r.state))).toStrictEqual(r.state);
    // Undo, then redo through JSON: the same state as redoing directly.
    const undo = applyOps(r.state, r.inverse, ctx());
    const redo = applyOps(undo.state, undo.inverse, ctx());
    const redoViaJson = applyOps(undo.state, JSON.parse(JSON.stringify(undo.inverse)) as OpBody[], ctx());
    expect(redoViaJson.state).toStrictEqual(redo.state);
  });

  it('puts drop undefined entries too', () => {
    const value = { ...person('p-u'), privacy: { notes: 'admins', places: undefined } };
    const r = applyOp(family(), put('person', value as never), ctx());
    expect(JSON.parse(JSON.stringify(r.state))).toStrictEqual(r.state);
  });
});
