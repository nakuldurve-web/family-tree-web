/**
 * Age-generalized overrides: an override written for an unknown-age sibling ("F.B") also names
 * the elder and younger forms of that path ("F.eB", "F.yB") when no exact override exists.
 */
import { describe, expect, it } from 'vitest';
import { computeKinship, overridesFromState, termForPath, type KinPath, type KinStep, type KinTermOverride } from '../src/index';
import { RULES, TreeBuilder, bigFamily } from './fixtures';

function path(key: string): KinPath {
  const steps: KinStep[] = key.split('.').map((tok, i) => {
    const m = /^([eyu]?)(.+)$/.exec(tok) as RegExpExecArray;
    const code = m[2] as KinStep['code'];
    return code === 'B' || code === 'Z' || code === 'Sb' ? { code, age: (m[1] || 'u') as KinStep['age'], personId: `p${i}` } : { code, personId: `p${i}` };
  });
  return { viewerId: 'v', targetId: 't', viewerSex: 'male', targetSex: 'male', steps };
}

const o = (scope: KinTermOverride['scope'], p: string, term: string, variant = 'hi'): KinTermOverride => ({ scope, path: p, variant, term });

describe('age-generalized overrides', () => {
  it('an unknown-age override applies to the elder and younger forms', () => {
    const overrides = [o('family', 'F.B', 'Kaka')];
    expect(termForPath(path('F.eB'), RULES, 'hi', overrides)).toEqual({ term: 'Kaka', source: 'override-family', overridePath: 'F.B' });
    expect(termForPath(path('F.yB'), RULES, 'hi', overrides)).toEqual({ term: 'Kaka', source: 'override-family', overridePath: 'F.B' });
    // The exact match reports no overridePath: it is the path key itself.
    expect(termForPath(path('F.B'), RULES, 'hi', overrides)).toEqual({ term: 'Kaka', source: 'override-family' });
  });

  it('an age-specific override never applies to another age or to the unknown age', () => {
    const overrides = [o('user', 'F.eB', 'Tauji')];
    expect(termForPath(path('F.yB'), RULES, 'hi', overrides)).toEqual({ term: 'chacha', source: 'rule' });
    expect(termForPath(path('F.B'), RULES, 'hi', overrides)).toEqual({ term: 'chacha-tau', source: 'rule' });
  });

  it('only sibling ages generalize: codes must still match', () => {
    const overrides = [o('family', 'F.B', 'Kaka'), o('family', 'B', 'Bhai')];
    expect(termForPath(path('M.eB'), RULES, 'hi', overrides)).toEqual({ term: 'mama', source: 'rule' });
    expect(termForPath(path('F.eZ'), RULES, 'hi', overrides)).toEqual({ term: 'bua', source: 'rule' });
    expect(termForPath(path('yB'), RULES, 'hi', overrides)).toEqual({ term: 'Bhai', source: 'override-family', overridePath: 'B' });
  });

  it('precedence: exact user > exact family > generalized user > generalized family > rules', () => {
    const all = [o('family', 'F.B', 'gen-family'), o('user', 'F.B', 'gen-user'), o('family', 'F.eB', 'exact-family'), o('user', 'F.eB', 'exact-user')];
    const at = (overrides: KinTermOverride[]): string | undefined => termForPath(path('F.eB'), RULES, 'hi', overrides)?.term;
    expect(at(all)).toBe('exact-user');
    expect(at(all.slice(0, 3))).toBe('exact-family');
    expect(at(all.slice(0, 2))).toBe('gen-user');
    expect(at(all.slice(0, 1))).toBe('gen-family');
    expect(at([])).toBe('tau');
    expect(termForPath(path('F.eB'), RULES, 'hi', all.slice(0, 3))?.source).toBe('override-family');
    expect(termForPath(path('F.eB'), RULES, 'hi', all.slice(0, 2))).toEqual({ term: 'gen-user', source: 'override-user', overridePath: 'F.B' });
  });

  it('uses the canonical unknown-age key: a written "u" mark never matches', () => {
    expect(termForPath(path('F.eB'), RULES, 'hi', [o('family', 'F.uB', 'Kaka')])).toEqual({ term: 'tau', source: 'rule' });
  });

  it('generalizes any subset of sibling steps, most specific first', () => {
    const p = path('eB.yZ');
    expect(termForPath(p, RULES, 'en', [o('family', 'B.Z', 'both', 'en')])).toMatchObject({ term: 'both', overridePath: 'B.Z' });
    // One generalized step beats two.
    expect(termForPath(p, RULES, 'en', [o('family', 'B.Z', 'both', 'en'), o('family', 'B.yZ', 'first', 'en')])?.term).toBe('first');
    // Equally specific: the one keeping the earlier ages wins.
    expect(termForPath(p, RULES, 'en', [o('family', 'B.yZ', 'first', 'en'), o('family', 'eB.Z', 'second', 'en')])?.term).toBe('second');
    // Scope still comes first: a less specific user override beats a more specific family one.
    expect(termForPath(p, RULES, 'en', [o('family', 'eB.Z', 'family', 'en'), o('user', 'B.Z', 'user', 'en')])?.term).toBe('user');
  });

  it('keeps the variant rules of exact overrides', () => {
    expect(termForPath(path('F.eB'), RULES, 'india/hi', [o('family', 'F.B', 'Kaka', 'hi')])?.term).toBe('Kaka');
    expect(termForPath(path('F.eB'), RULES, 'mr', [o('family', 'F.B', 'Kaka', 'hi')])).toBeNull();
    const both = [o('family', 'F.B', 'loose', 'india/hi'), o('family', 'F.B', 'exact', 'hi')];
    expect(termForPath(path('F.eB'), RULES, 'hi', both)?.term).toBe('exact');
  });

  it('computeKinship reports the generalized override path', () => {
    const state = new TreeBuilder()
      .people('male', 'gf', 'tau', 'dad', 'chacha', 'me')
      .people('female', 'gm')
      .child('tau', ['gf', 'gm'], 1)
      .child('dad', ['gf', 'gm'], 2)
      .child('chacha', ['gf', 'gm'], 3)
      .child('me', ['dad'])
      .override('ov1', 'F.B', 'india/hi', 'Kaka')
      .build();
    const overrides = overridesFromState(state, null, 'india/hi');
    for (const target of ['tau', 'chacha']) {
      expect(computeKinship(state, 'me', target, RULES, 'india/hi', { overrides })).toMatchObject({ term: 'Kaka', source: 'override-family', label: 'Kaka', overridePath: 'F.B' });
    }
    const exact = computeKinship(state, 'me', 'tau', RULES, 'india/hi', { overrides: [o('user', 'F.eB', 'Tauji')] });
    expect(exact).toMatchObject({ term: 'Tauji', source: 'override-user' });
    expect(exact).not.toHaveProperty('overridePath');
    expect(computeKinship(state, 'me', 'tau', RULES, 'india/hi')).not.toHaveProperty('overridePath');
  });

  it('leave out a word kept for one person, whatever path it carries', () => {
    const state = bigFamily();
    state.termOverrides.one = { id: 'one', scope: { userId: 'u1' }, personId: 'tau', path: 'F.eB', variant: 'india/hi', term: 'Bade' };
    expect(overridesFromState(state, 'u1', 'india/hi').map((x) => x.term)).not.toContain('Bade');
  });

  it('apply inside longer paths', () => {
    const state = bigFamily();
    const r = computeKinship(state, 'me', 'taui', RULES, 'hi', { overrides: [o('family', 'F.B.W', 'Chachi')] });
    expect(r).toMatchObject({ pathKey: 'F.eB.W', term: 'Chachi', source: 'override-family', overridePath: 'F.B.W' });
  });
});
