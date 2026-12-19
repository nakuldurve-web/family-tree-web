/**
 * Regression tests for defects found in review. Each block names the defect it pins.
 */
import { describe, expect, it } from 'vitest';
import type { GraphPath } from '@ft/core';
import {
  checkPattern,
  checkRules,
  computeKinship,
  findKinPaths,
  normalizePath,
  patternCacheSize,
  ruleMatches,
  termForPath,
  type KinPath,
  type KinshipRule,
  type KinshipRuleSet,
} from '../src/index';
import { RULES, TreeBuilder, bigFamily } from './fixtures';

const hyb = (viewerSex: KinPath['viewerSex']): KinPath => ({
  viewerId: 'v',
  targetId: 't',
  viewerSex,
  targetSex: 'male',
  steps: [
    { code: 'H', link: 'union', personId: 'h' },
    { code: 'B', age: 'y', link: 'birth', personId: 't' },
  ],
});

describe('checkRules never throws on malformed rule lists', () => {
  it('reports a null or non-object "when" instead of crashing', () => {
    expect(() => checkRules([{ pattern: 'F', when: null as never, terms: { en: 'x' } }])).not.toThrow();
    expect(checkRules([{ pattern: 'F', when: null as never, terms: { en: 'x' } }])).toEqual(['rule 1: when must be an object']);
    expect(checkRules([{ pattern: 'F', when: 'female' as never, terms: { en: 'x' } }])).toEqual(['rule 1: when must be an object']);
    expect(checkRules([{ pattern: 'F', when: ['female'] as never, terms: { en: 'x' } }])).toEqual(['rule 1: when must be an object']);
  });

  it('reports a rule list that is not an array', () => {
    expect(checkRules(null as never)).toEqual(['rules must be an array']);
    expect(checkRules({} as never)).toEqual(['rules must be an array']);
  });

  it('reports a non-string note', () => {
    expect(checkRules([{ pattern: 'F', terms: { en: 'x' }, note: 5 as never }])).toEqual(['rule 1: note must be a string']);
  });
});

describe('unknown "when" conditions fail closed', () => {
  // A typo ("viewersex") or a condition this engine does not implement ("side", which the plan
  // mentions) must not silently turn a guarded rule into an unconditional one.
  const typo = { pattern: 'H.yB', when: { viewersex: 'female' }, terms: { hi: 'devar' } } as unknown as KinshipRule;
  const side = { pattern: 'H.yB', when: { viewerSex: 'female', side: 'paternal' }, terms: { hi: 'devar' } } as unknown as KinshipRule;

  it('checkRules names the unknown condition', () => {
    expect(checkRules([typo])).toEqual(['rule 1: unknown condition when.viewersex (supported: viewerSex, targetSex)']);
    expect(checkRules([side])).toEqual(['rule 1: unknown condition when.side (supported: viewerSex, targetSex)']);
  });

  it('ruleMatches never matches a rule with an unknown or malformed condition', () => {
    expect(ruleMatches(typo, hyb('male'))).toBe(false);
    expect(ruleMatches(typo, hyb('female'))).toBe(false);
    expect(ruleMatches(side, hyb('female'))).toBe(false);
    expect(ruleMatches({ pattern: 'H.yB', when: 'female', terms: { hi: 'devar' } } as unknown as KinshipRule, hyb('male'))).toBe(false);
  });

  it('a null "when" (JSON null) or an undefined-valued key means no conditions', () => {
    expect(ruleMatches({ pattern: 'H.yB', when: null, terms: { hi: 'devar' } } as unknown as KinshipRule, hyb('male'))).toBe(true);
    const undef = { pattern: 'H.yB', when: { viewerSex: 'female', side: undefined }, terms: { hi: 'devar' } } as unknown as KinshipRule;
    expect(ruleMatches(undef, hyb('female'))).toBe(true);
    expect(ruleMatches(undef, hyb('male'))).toBe(false);
    expect(checkRules([undef])).toEqual([]);
  });

  it('termForPath falls through to the next rule', () => {
    const rules: KinshipRuleSet = { rules: [typo, { pattern: 'Spo.Sib', terms: { hi: 'rishtedar' } }], fallback: RULES.fallback };
    expect(termForPath(hyb('male'), rules, 'hi')).toEqual({ term: 'rishtedar', source: 'rule' });
  });
});

describe('pattern cache memory is bounded', () => {
  it('does not retain very long patterns', () => {
    const before = patternCacheSize();
    const long = `${'F.'.repeat(5000)}!`;
    expect(checkPattern(long)).toMatch(/unexpected "!"/);
    const validLong = Array.from({ length: 2000 }, () => 'F').join('.');
    expect(checkPattern(validLong)).toBeNull();
    expect(patternCacheSize()).toBe(before);
  });
});

describe('whitespace-only terms count as missing', () => {
  // checkRules already rejects them; the runtime must not show a blank label either.
  it('skips a whitespace-only rule term and keeps looking', () => {
    const rules: KinshipRuleSet = { rules: [{ pattern: 'F', terms: { en: '   ' } }, { pattern: 'F', terms: { en: 'dad' } }], fallback: RULES.fallback };
    const p: KinPath = { viewerId: 'v', targetId: 't', viewerSex: 'male', targetSex: 'male', steps: [{ code: 'F', personId: 't' }] };
    expect(termForPath(p, rules, 'en')).toEqual({ term: 'dad', source: 'rule' });
    expect(termForPath(p, rules, 'en', [{ scope: 'user', path: 'F', variant: 'en', term: ' \t' }])).toEqual({ term: 'dad', source: 'rule' });
  });

  it('a whitespace-only rule term falls back to the description', () => {
    const s = new TreeBuilder().people('male', 'dad', 'me').child('me', ['dad']).build();
    const rules: KinshipRuleSet = { rules: [{ pattern: 'F', terms: { en: ' ' } }], fallback: RULES.fallback };
    expect(computeKinship(s, 'me', 'dad', rules, 'en')).toMatchObject({ term: null, source: 'fallback', label: 'father' });
  });
});

describe('robustness at the API boundary', () => {
  const state = bigFamily();

  it('computeKinship tolerates a rule set without rules or fallback, like termForPath and describePath do', () => {
    const broken = undefined as unknown as KinshipRuleSet;
    expect(computeKinship(state, 'me', 'me', broken, 'en')).toMatchObject({ source: 'self', label: 'self' });
    expect(computeKinship(state, 'me', 'dad', broken, 'en')).toMatchObject({ source: 'fallback', label: 'F', pathKey: 'F' });
  });

  it('normalizePath rejects an unknown raw step kind instead of returning an undefined step', () => {
    const bad = { from: 'me', to: 'dad', steps: [{ kind: 'sideways', personId: 'dad' }] } as unknown as GraphPath;
    expect(() => normalizePath(state, bad)).toThrow(/unknown step kind "sideways"/);
  });

  it('findKinPaths never returns more than maxPaths, even for a fractional maxPaths', () => {
    expect(findKinPaths(state, 'me', 'cousin', { maxPaths: 2.5 }).length).toBeLessThanOrEqual(2);
    expect(findKinPaths(state, 'me', 'cousin', { maxPaths: 0.5 })).toEqual([]);
  });
});

describe('coverage: relative age of the father’s brothers from birth dates', () => {
  // The spec asks for father's elder vs younger brother both by rank and by birth date; the
  // existing golden cases cover dates only on the mother's side.
  const s = new TreeBuilder()
    .people('male', 'gf', 'me')
    .people('female', 'gm')
    .person('dad', 'male', [1960, 4, 2])
    .person('older', 'male', [1955])
    .person('younger', 'male', [1965])
    .person('ranked', 'male', [1958])
    .person('twin', 'male', [1960, 4, 2])
    .child('dad', ['gf', 'gm'])
    .child('older', ['gf', 'gm'])
    .child('younger', ['gf', 'gm'])
    .child('me', ['dad'])
    // Dates separate them, so dates win over a contradicting rank.
    .link('ranked', 'gf', 'birth', { siblingRank: 9 })
    .link('ranked', 'gm', 'birth', { siblingRank: 9 })
    .child('twin', ['gf', 'gm'])
    .build();

  it.each([
    ['older', 'F.eB', 'tau'],
    ['younger', 'F.yB', 'chacha'],
    ['ranked', 'F.eB', 'tau'],
    // Same birth day and no ranks: age unknown, so the generic rule answers.
    ['twin', 'F.B', 'chacha-tau'],
  ])('%s is %s (%s)', (target, key, term) => {
    expect(computeKinship(s, 'me', target, RULES, 'hi')).toMatchObject({ pathKey: key, term, source: 'rule' });
  });
});
