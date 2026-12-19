import { describe, expect, it } from 'vitest';
import { validateState, type TreeState } from '../src/index';
import { NOW, attr, family, link, name, person, union, withMember } from './helpers';

/** Directly edits a copy of the state (bypassing applyOp) to simulate corruption. */
function corrupt(mut: (s: TreeState) => void): TreeState {
  const s = structuredClone(family());
  mut(s);
  return s;
}
const codes = (s: TreeState): string[] => validateState(s).map((i) => i.code).sort();

describe('validateState', () => {
  it('accepts valid trees', () => {
    expect(validateState(family())).toEqual([]);
    expect(validateState(withMember(family(), 'u1', 'viewer', 'me'))).toEqual([]);
  });

  it('reports each invariant violation', () => {
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'me', 'me', 'step'))))).toEqual(['self-link']);
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'me', 'me'))))).toEqual(['self-link', 'too-many-birth-parents']);
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'me', 'dad', 'step'))))).toEqual(['duplicate-link']);
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'me', 'gf'))))).toEqual(['too-many-birth-parents']);
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'gf', 'me', 'adoptive'))))).toEqual(['cycle']);
    expect(codes(corrupt((s) => (s.unions.x = union('x', 'me', 'me'))))).toEqual(['self-link']);
    expect(codes(corrupt((s) => (s.names.x = name('x', 'me', 'Dup'))))).toEqual(['duplicate-primary-name']);
    expect(
      codes(
        corrupt((s) => {
          s.attributes.a = attr('a', 'me', 'k', 1);
          s.attributes.b = attr('b', 'me', 'k', 2);
        }),
      ),
    ).toEqual(['duplicate-attribute']);
    expect(codes(corrupt((s) => (s.events.x = { id: 'x', type: 'custom' })))).toEqual(['event-owner']);
    expect(codes(corrupt((s) => (s.ties.x = { id: 'x', fromId: 'me', toId: 'me', kind: 'sworn' })))).toEqual(['self-link']);
    expect(codes(corrupt((s) => (s.parentLinks['l-me-dad'] = { ...link('l-me-dad', 'me', 'dad'), siblingRank: 0 })))).toEqual(['invalid-record']);
    expect(codes(corrupt((s) => (s.persons.x = { ...person('x'), extra: true } as never)))).toEqual(['invalid-record']);
    expect(codes(corrupt((s) => (s.persons.y = person('x'))))).toEqual(['key-mismatch']);
  });

  it('reports missing and deleted references, orphans and dangling refs in deleted records', () => {
    expect(codes(corrupt((s) => (s.names.x = name('x', 'ghost', 'G'))))).toEqual(['orphan-name']);
    expect(codes(corrupt((s) => (s.persons.me = { ...person('me', { sex: 'female' }), deletedAt: NOW }))).filter((c) => c === 'orphan-name' || c === 'orphan-event')).toEqual(['orphan-event', 'orphan-name']);
    expect(codes(corrupt((s) => (s.parentLinks.x = link('x', 'me', 'ghost', 'step'))))).toEqual(['missing-ref']);
    expect(codes(corrupt((s) => (s.events.x = { id: 'x', unionId: 'ghost', type: 'marriage' })))).toEqual(['orphan-event']);
    expect(codes(corrupt((s) => (s.names.x = { ...name('x', 'ghost', 'G'), deletedAt: NOW })))).toEqual(['dangling-ref']);
    expect(codes(corrupt((s) => (s.settings.founderIds = ['ghost'])))).toEqual(['dangling-ref']);
  });

  it('reports governance mismatches', () => {
    const ok = withMember(family(), 'u1', 'viewer', 'me');
    const c1 = structuredClone(ok);
    delete c1.members.u1?.personId;
    expect(codes(c1)).toContain('member-mismatch');
    const c2 = structuredClone(ok);
    delete c2.persons.me?.claimedBy;
    expect(codes(c2)).toEqual(expect.arrayContaining(['member-mismatch', 'claim-mismatch']));
    const c3 = structuredClone(ok);
    c3.claims['claim-u1-me'] = { ...c3.claims['claim-u1-me']!, status: 'pending' };
    expect(codes(c3)).toContain('claim-mismatch');
    const c4 = structuredClone(ok);
    c4.members['u-owner'] = { ...c4.members['u-owner']!, role: 'admin' };
    expect(codes(c4)).toEqual(['no-owner']);
    const c5 = structuredClone(ok);
    c5.suggestions.s = { id: 's', authorUserId: 'u1', ops: [], status: 'pending', createdAt: NOW };
    expect(codes(c5)).toEqual(['invalid-record']);
  });

  it('never throws on garbage', () => {
    expect(validateState(null as never)[0]?.code).toBe('invalid-state');
    const s = corrupt((x) => {
      (x as unknown as Record<string, unknown>).names = { a: 5, b: { id: 'b', personId: 7 } };
      (x.settings as unknown as Record<string, unknown>).privacy = 'nope';
    });
    expect(() => validateState(s)).not.toThrow();
    expect(codes(s)).toEqual(expect.arrayContaining(['invalid-record', 'invalid-settings']));
  });
});
