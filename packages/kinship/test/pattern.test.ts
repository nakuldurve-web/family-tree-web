import { describe, expect, it } from 'vitest';
import { checkPattern, checkRules, compilePattern, matchPattern, patternCacheSize, ruleMatches, type KinPath, type KinStep, type KinshipRule } from '../src/index';

/** Steps from a key-like string: "F.eB.W" → steps (ages only on sibling codes). */
function steps(key: string): KinStep[] {
  if (key === '') return [];
  return key.split('.').map((tok, i) => {
    const m = /^([eyu]?)(F|M|P|S|D|C|B|Z|Sb|H|W|Sp)$/.exec(tok);
    if (!m) throw new Error(`bad token ${tok}`);
    const code = m[2] as KinStep['code'];
    const sibling = code === 'B' || code === 'Z' || code === 'Sb';
    return { code, personId: `p${i}`, ...(sibling ? { age: (m[1] || 'u') as KinStep['age'] } : {}) };
  });
}

const path = (key: string, viewerSex: KinPath['viewerSex'] = 'male', targetSex: KinPath['targetSex'] = 'male'): KinPath => ({
  viewerId: 'v',
  targetId: 't',
  viewerSex,
  targetSex,
  steps: steps(key),
});

describe('matchPattern', () => {
  it('matches plain codes exactly and against the whole path', () => {
    expect(matchPattern('F', steps('F'))).toBe(true);
    expect(matchPattern('F', steps('M'))).toBe(false);
    expect(matchPattern('F', steps('F.B'))).toBe(false);
    expect(matchPattern('F.B', steps('F'))).toBe(false);
    expect(matchPattern('F.B.W', steps('F.eB.W'))).toBe(true);
  });

  it('treats a missing age prefix as any age, and an explicit one as exact', () => {
    for (const k of ['F.eB', 'F.yB', 'F.B', 'F.uB']) expect(matchPattern('F.B', steps(k))).toBe(true);
    expect(matchPattern('F.eB', steps('F.eB'))).toBe(true);
    expect(matchPattern('F.eB', steps('F.yB'))).toBe(false);
    expect(matchPattern('F.eB', steps('F.B'))).toBe(false);
    expect(matchPattern('F.uB', steps('F.B'))).toBe(true);
    expect(matchPattern('F.uB', steps('F.eB'))).toBe(false);
    // A sibling step without an age field counts as unknown.
    expect(matchPattern('uZ', [{ code: 'Z', personId: 'x' }])).toBe(true);
    expect(matchPattern('eSb', steps('eSb'))).toBe(true);
    expect(matchPattern('ySb', steps('eSb'))).toBe(false);
  });

  it('supports alternation groups, including age-marked alternatives', () => {
    expect(matchPattern('(F|M).Z', steps('F.Z'))).toBe(true);
    expect(matchPattern('(F|M).Z', steps('M.eZ'))).toBe(true);
    expect(matchPattern('(F|M).Z', steps('P.Z'))).toBe(false);
    expect(matchPattern('(eB|eZ)', steps('eZ'))).toBe(true);
    expect(matchPattern('(eB|eZ)', steps('yZ'))).toBe(false);
    expect(matchPattern('(F)', steps('F'))).toBe(true);
    expect(matchPattern('(Par|Spo).F', steps('W.F'))).toBe(true);
  });

  it('supports the group aliases', () => {
    for (const k of ['F', 'M', 'P']) expect(matchPattern('Par', steps(k))).toBe(true);
    for (const k of ['S', 'D', 'C']) expect(matchPattern('Ch', steps(k))).toBe(true);
    for (const k of ['B', 'eZ', 'ySb']) expect(matchPattern('Sib', steps(k))).toBe(true);
    for (const k of ['H', 'W', 'Sp']) expect(matchPattern('Spo', steps(k))).toBe(true);
    expect(matchPattern('Par', steps('S'))).toBe(false);
    expect(matchPattern('M.Sib.Ch', steps('M.yB.D'))).toBe(true);
    expect(matchPattern('Spo.F', steps('H.F'))).toBe(true);
    expect(matchPattern('eSib', steps('eZ'))).toBe(true);
    expect(matchPattern('eSib', steps('yZ'))).toBe(false);
  });

  it('distinguishes the sex-neutral codes from the aliases', () => {
    expect(matchPattern('P', steps('F'))).toBe(false);
    expect(matchPattern('P', steps('P'))).toBe(true);
    expect(matchPattern('Sb', steps('B'))).toBe(false);
    expect(matchPattern('Sp', steps('W'))).toBe(false);
  });

  it('"*" matches exactly one step of any kind', () => {
    expect(matchPattern('*', steps('W'))).toBe(true);
    expect(matchPattern('*', steps('eB'))).toBe(true);
    expect(matchPattern('*', steps('F.M'))).toBe(false);
    expect(matchPattern('*.*', steps('F.M'))).toBe(true);
    expect(matchPattern('F.*.S', steps('F.yB.S'))).toBe(true);
    expect(matchPattern('F.*.S', steps('F.S'))).toBe(false);
  });

  it('ignores whitespace around tokens', () => {
    expect(matchPattern(' F . ( eB | yB ) . W ', steps('F.eB.W'))).toBe(true);
  });

  it('throws on invalid patterns', () => {
    expect(() => matchPattern('F..B', steps('F.B'))).toThrow(/empty step/);
    expect(() => matchPattern('', [])).toThrow(/empty/);
  });

  it('compilePattern returns a reusable matcher', () => {
    const m = compilePattern('Par.Sib');
    expect(m(steps('F.eB'))).toBe(true);
    expect(m(steps('M.Z'))).toBe(true);
    expect(m(steps('W.B'))).toBe(false);
    expect(() => compilePattern('Q')).toThrow(/unknown step "Q"/);
  });
});

describe('checkPattern', () => {
  it('accepts valid patterns', () => {
    for (const p of ['F', 'F.eB', '(F|M).Z', 'M.Sib.Ch', 'Spo.F', '*', '*.*.W', 'uSb', 'eSib.Spo', '(eB|yZ|Sp)', 'Sb.Sp.Sib']) {
      expect(checkPattern(p), p).toBeNull();
    }
  });

  const cases: Array<[string, RegExp]> = [
    ['', /pattern is empty/],
    ['   ', /pattern is empty/],
    ['F.', /ends with "\."/],
    ['.F', /empty step at position 1/],
    ['F..M', /empty step at position 3/],
    ['X', /unknown step "X"/],
    ['f', /unknown step "f"/],
    ['Fa', /unknown step "Fa"/],
    ['e', /unknown step "e"/],
    ['eF', /age mark "e" at position 1 is only allowed before B, Z, Sb or Sib, not "F"/],
    ['F.yM', /age mark "y" at position 3/],
    ['F.Q', /unknown step "Q" at position 3 \(codes F M P/],
    ['yPar', /age mark "y" at position 1 is only allowed/],
    ['xB', /unknown step "xB"/],
    ['(F|M', /unclosed "\("/],
    ['(F|', /unclosed "\("/],
    ['(', /unclosed "\("/],
    ['()', /empty alternative/],
    ['(F||M)', /empty alternative/],
    ['(|F)', /empty alternative/],
    ['((F))', /cannot be nested/],
    ['(F|*)', /"\*" cannot be used inside a group/],
    ['F|M', /outside a group/],
    ['F M', /missing "\." before position 3/],
    ['F(M)', /missing "\."/],
    ['F)', /unexpected "\)"/],
    ['F.B!', /unexpected "!"/],
    ['(F M)', /expected "\|" or "\)"/],
    ['e(B|Z)', /unknown step "e"|missing/],
    ['**', /missing "\."/],
  ];
  it.each(cases)('rejects %j with a readable message', (pattern, re) => {
    const err = checkPattern(pattern);
    expect(err).not.toBeNull();
    expect(err).toMatch(re);
    expect(err).toContain(`invalid pattern "${pattern}"`);
  });

  it('rejects non-strings without throwing', () => {
    expect(checkPattern(42 as unknown as string)).toBe('pattern must be a string');
  });

  it('caches compiled patterns and stays bounded', () => {
    checkPattern('F.M.F.M');
    const n = patternCacheSize();
    checkPattern('F.M.F.M');
    expect(patternCacheSize()).toBe(n);
    for (let i = 0; i < 1500; i++) checkPattern(`F.${'M.'.repeat(i % 50)}B${' '.repeat(Math.floor(i / 50))}`);
    expect(patternCacheSize()).toBeLessThanOrEqual(1024);
    // Results are unchanged after eviction.
    expect(matchPattern('F.M.F.M', steps('F.M.F.M'))).toBe(true);
  });
});

describe('ruleMatches', () => {
  const rule: KinshipRule = { pattern: 'H.yB', when: { viewerSex: 'female' }, terms: { hi: 'devar' } };

  it('checks the pattern and the when conditions', () => {
    expect(ruleMatches(rule, path('H.yB', 'female'))).toBe(true);
    expect(ruleMatches(rule, path('H.yB', 'male'))).toBe(false);
    expect(ruleMatches(rule, path('H.eB', 'female'))).toBe(false);
    const byTarget: KinshipRule = { pattern: 'Par.Sib.Ch', when: { targetSex: 'female' }, terms: { en: 'cousin sister' } };
    expect(ruleMatches(byTarget, path('F.B.D', 'male', 'female'))).toBe(true);
    expect(ruleMatches(byTarget, path('F.B.S', 'male', 'male'))).toBe(false);
    const both: KinshipRule = { pattern: 'W.B', when: { viewerSex: 'male', targetSex: 'male' }, terms: { hi: 'saala' } };
    expect(ruleMatches(both, path('W.yB', 'male', 'male'))).toBe(true);
    expect(ruleMatches(both, path('W.yB', 'unknown', 'male'))).toBe(false);
  });

  it('never matches an invalid pattern instead of throwing', () => {
    expect(ruleMatches({ pattern: 'F..', terms: { en: 'x' } }, path('F'))).toBe(false);
  });
});

describe('checkRules', () => {
  it('reports every problem with the rule number', () => {
    const problems = checkRules([
      { pattern: 'F', terms: { en: 'father' } },
      { pattern: 'F..B', terms: { en: 'x' } },
      { pattern: 'M', terms: {} },
      { pattern: 'M', when: { viewerSex: 'man' as never }, terms: { en: '' } },
      null as unknown as KinshipRule,
    ]);
    expect(problems).toHaveLength(5);
    expect(problems[0]).toMatch(/^rule 2: invalid pattern "F\.\.B"/);
    expect(problems[1]).toBe('rule 3: has no terms');
    expect(problems[2]).toMatch(/^rule 4: when\.viewerSex/);
    expect(problems[3]).toMatch(/^rule 4: term for "en"/);
    expect(problems[4]).toBe('rule 5: not an object');
    expect(checkRules([{ pattern: '(F|M).Sib', terms: { en: 'aunt or uncle' } }])).toEqual([]);
  });
});
