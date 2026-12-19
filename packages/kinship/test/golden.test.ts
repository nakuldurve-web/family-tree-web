import { describe, expect, it } from 'vitest';
import { createGraph } from '@ft/core';
import { computeKinship, kinshipBothWays, overridesFromState, type KinshipResult } from '../src/index';
import { RULES, TreeBuilder, bigFamily } from './fixtures';

const state = bigFamily();
const kin = (viewer: string, target: string, variant = 'hi'): KinshipResult => computeKinship(state, viewer, target, RULES, variant);

/** [viewer, target, variant, expected pathKey, expected label, expected source] */
const GOLDEN: Array<[string, string, string, string, string, KinshipResult['source']]> = [
  // Father's elder vs younger brother: rank-based.
  ['me', 'tau', 'hi', 'F.eB', 'tau', 'rule'],
  ['me', 'chacha', 'hi', 'F.yB', 'chacha', 'rule'],
  // Unknown age falls through to the generic rule.
  ['me', 'uncleU', 'hi', 'F.B', 'chacha-tau', 'rule'],
  // A variant with no age-specific term also falls through to the generic rule.
  ['me', 'tau', 'en', 'F.eB', 'uncle', 'rule'],
  ['me', 'chacha', 'en', 'F.yB', 'uncle', 'rule'],
  // Language-tag fallback: en-IN has its own term for F.eB, otherwise uses en.
  ['me', 'tau', 'en-IN', 'F.eB', "father's elder brother", 'rule'],
  ['me', 'chacha', 'en-IN', 'F.yB', 'uncle', 'rule'],
  // Mother's brothers: birth-date based age.
  ['me', 'mamaE', 'hi', 'M.eB', 'mama', 'rule'],
  ['me', 'mamaY', 'hi', 'M.yB', 'mama', 'rule'],
  // Paternal vs maternal grandparents.
  ['me', 'gf', 'hi', 'F.F', 'dada', 'rule'],
  ['me', 'gm', 'hi', 'F.M', 'dadi', 'rule'],
  ['me', 'mgf', 'hi', 'M.F', 'nana', 'rule'],
  ['me', 'mgm', 'hi', 'M.M', 'nani', 'rule'],
  ['me', 'mgm', 'en', 'M.M', 'maternal grandmother', 'rule'],
  // Aunt by blood, aunt by marriage.
  // "F.Z" has no age mark, so it covers the younger sister (rank 4 vs dad's 2).
  ['me', 'bua', 'hi', 'F.yZ', 'bua', 'rule'],
  ['me', 'taui', 'hi', 'F.eB.W', 'tai', 'rule'],
  // In-laws through a spouse, with viewer-sex conditions.
  ['wife', 'yb', 'hi', 'H.yB', 'devar', 'rule'],
  ['wife', 'eb', 'hi', 'H.eB', 'jeth', 'rule'],
  ['me', 'wb', 'hi', 'W.yB', 'saala', 'rule'],
  // A sister-in-law viewing her husband's sister: the female-only rules do not apply to H.eZ,
  // and the male-only W.B rule never applies to her.
  ['wife', 'sis', 'en', 'H.eZ', 'sibling-in-law', 'rule'],
  // Siblings.
  ['me', 'eb', 'hi', 'eB', 'bhaiya', 'rule'],
  ['me', 'sis', 'hi', 'eZ', 'didi', 'rule'],
  ['me', 'yb', 'en', 'yB', 'sibling', 'rule'],
  // Half-sibling is still a sister by key; the step records half.
  ['me', 'half', 'en', 'yZ', 'sibling', 'rule'],
  // Step-mother: father's wife who is not the mother.
  ['me', 'ex', 'en', 'F.W', 'stepmother', 'rule'],
  ['me', 'ex', 'hi', 'F.W', 'sauteli maa', 'rule'],
  // Spouse.
  ['me', 'wife', 'hi', 'W', 'patni', 'rule'],
  ['wife', 'me', 'en', 'H', 'husband', 'rule'],
  // Cousin with a target-sex condition, en-IN specific term.
  ['me', 'cousin', 'en-IN', 'F.eB.S', 'cousin brother', 'rule'],
  ['me', 'cousin', 'en', 'F.eB.S', 'cousin', 'rule'],
  // No rule: composed descriptions, age-qualified where known.
  ['wb', 'me', 'en', 'eZ.H', "elder sister's husband", 'fallback'],
  ['tau', 'me', 'en', 'yB.S', "younger brother's son", 'fallback'],
  ['eb', 'taui', 'en', 'F.eB.W', "father's elder brother's wife", 'fallback'],
  // The cousin rule is sex-conditioned on the target only, so it also covers a cousin viewing a cousin.
  ['cousin', 'eb', 'en', 'F.yB.S', 'cousin', 'rule'],
  ['gf', 'me', 'hi', 'S.S', 'beta ke beta', 'fallback'],
];

describe('computeKinship golden cases', () => {
  it.each(GOLDEN)('%s → %s (%s) is %s = %j', (viewer, target, variant, key, label, source) => {
    const r = kin(viewer, target, variant);
    expect(r.pathKey).toBe(key);
    expect(r.label).toBe(label);
    expect(r.source).toBe(source);
    expect(r.path?.targetId).toBe(target);
    if (source === 'fallback') {
      expect(r.term).toBeNull();
      expect(r.label).toBe(r.description);
    } else expect(r.term).toBe(label);
  });

  it('records the half flag on half-sibling steps only', () => {
    expect(kin('me', 'half').path?.steps[0]?.half).toBe(true);
    expect(kin('me', 'sis').path?.steps[0]?.half).toBeUndefined();
  });

  it('prefers the father’s wife over the half-sister’s mother for a stepmother', () => {
    const r = kin('me', 'ex', 'en');
    expect(r.pathKey).toBe('F.W');
    expect(r.alternatives.map((a) => a.pathKey)).toContain('yZ.M');
    expect(r.alternatives.find((a) => a.pathKey === 'yZ.M')?.description).toBe("younger sister's mother");
  });

  it('without the half-sister, the stepmother is reachable only as F.W', () => {
    const s = new TreeBuilder().people('male', 'dad', 'me').people('female', 'mum', 'step').marry('dad', 'mum').marry('dad', 'step').child('me', ['dad', 'mum']).build();
    const r = computeKinship(s, 'me', 'step', RULES, 'en');
    expect(r).toMatchObject({ pathKey: 'F.W', term: 'stepmother', source: 'rule' });
    expect(r.alternatives).toEqual([{ pathKey: 'M.H.W', term: null, description: "mother's husband's wife" }]);
    expect(computeKinship(s, 'me', 'mum', RULES, 'en').pathKey).toBe('M');
  });

  it('a user viewing herself is "self"', () => {
    const r = kin('me', 'me', 'hi');
    expect(r).toMatchObject({ term: 'aap', source: 'self', label: 'aap', description: 'aap', pathKey: '', alternatives: [] });
    expect(r.path?.steps).toEqual([]);
    expect(kin('me', 'me', 'fr').label).toBe('you');
  });

  it('returns "none" when there is no path or no such person', () => {
    const s = new TreeBuilder().people('male', 'a', 'b').build();
    expect(computeKinship(s, 'a', 'b', RULES, 'en')).toEqual({
      term: null,
      source: 'none',
      label: '',
      description: '',
      path: null,
      pathKey: null,
      alternatives: [],
    });
    expect(computeKinship(state, 'me', 'ghost', RULES, 'en').source).toBe('none');
    expect(computeKinship(state, 'ghost', 'ghost', RULES, 'en').source).toBe('none');
  });

  it('respects maxDepth', () => {
    expect(computeKinship(state, 'me', 'cousin', RULES, 'en', { maxDepth: 3 }).source).toBe('none');
    expect(computeKinship(state, 'me', 'cousin', RULES, 'en', { maxDepth: 4 }).pathKey).toBe('F.eB.S');
  });
});

describe('pedigree collapse', () => {
  /** "me" marries his father's younger sister's daughter. */
  function cousinMarriage() {
    return new TreeBuilder()
      .people('male', 'gf', 'dad', 'me', 'phupha')
      .people('female', 'gm', 'mum', 'bua', 'cuz')
      .marry('gf', 'gm')
      .marry('dad', 'mum')
      .marry('bua', 'phupha')
      .marry('me', 'cuz')
      .child('dad', ['gf', 'gm'], 1)
      .child('bua', ['gf', 'gm'], 2)
      .child('me', ['dad', 'mum'])
      .child('cuz', ['bua', 'phupha'])
      .build();
  }

  it('a wife who is also a cousin: wife is chosen, cousin is an alternative', () => {
    const s = cousinMarriage();
    const r = computeKinship(s, 'me', 'cuz', RULES, 'en');
    expect(r.pathKey).toBe('W');
    expect(r.label).toBe('wife');
    expect(r.alternatives[0]).toEqual({ pathKey: 'F.yZ.D', term: 'cousin', description: "father's younger sister's daughter" });
    // Distinct keys only: the cousin path exists through both grandparents but is listed once.
    const keys = r.alternatives.map((a) => a.pathKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => k === 'F.yZ.D')).toHaveLength(1);
    expect(keys).not.toContain('W');
  });

  it('the in-law relation shows up as an alternative too', () => {
    const s = cousinMarriage();
    // For cuz, dad is her mother's elder brother and also her husband's father.
    const r = computeKinship(s, 'cuz', 'dad', RULES, 'en');
    expect(r.pathKey).toBe('M.eB');
    expect(r.label).toBe('uncle');
    expect(r.alternatives.map((a) => a.pathKey)).toContain('H.F');
  });
});

describe('overrides', () => {
  const withOverrides = new TreeBuilder()
    .people('male', 'gf', 'dad', 'tau', 'me')
    .people('female', 'gm', 'bua')
    .child('dad', ['gf', 'gm'], 2)
    .child('tau', ['gf', 'gm'], 1)
    .child('bua', ['gf', 'gm'], 3)
    .child('me', ['dad'])
    .override('o-fam', 'F.yZ', 'india/hi', 'Akka')
    .override('o-fam-tau', 'F.eB', 'hi', 'Bade Papa')
    .override('o-user', 'F.eB', 'india/hi', 'Tauji', { userId: 'u-me' })
    .override('o-other-user', 'F.yZ', 'hi', 'Phuppo', { userId: 'u-other' })
    .override('o-deleted', 'F.F', 'hi', 'Baba', 'family', true)
    .build();

  it('user override beats family override beats rules', () => {
    const mine = overridesFromState(withOverrides, 'u-me', 'india/hi');
    expect(computeKinship(withOverrides, 'me', 'tau', RULES, 'hi', { overrides: mine })).toMatchObject({ term: 'Tauji', source: 'override-user', label: 'Tauji' });
    const other = overridesFromState(withOverrides, 'u-other', 'india/hi');
    expect(computeKinship(withOverrides, 'me', 'tau', RULES, 'hi', { overrides: other })).toMatchObject({ term: 'Bade Papa', source: 'override-family' });
    expect(computeKinship(withOverrides, 'me', 'bua', RULES, 'hi', { overrides: mine })).toMatchObject({ term: 'Akka', source: 'override-family' });
    expect(computeKinship(withOverrides, 'me', 'bua', RULES, 'hi', { overrides: other })).toMatchObject({ term: 'Phuppo', source: 'override-user' });
    expect(computeKinship(withOverrides, 'me', 'tau', RULES, 'hi')).toMatchObject({ term: 'tau', source: 'rule' });
  });

  it('deleted overrides and other variants are ignored', () => {
    const mine = overridesFromState(withOverrides, 'u-me', 'hi');
    expect(computeKinship(withOverrides, 'me', 'gf', RULES, 'hi', { overrides: mine })).toMatchObject({ term: 'dada', source: 'rule' });
    const mr = overridesFromState(withOverrides, 'u-me', 'india/mr');
    expect(mr).toEqual([]);
  });

  it('overrides apply to alternatives as well', () => {
    const s = new TreeBuilder()
      .people('male', 'gf', 'dad', 'me', 'phupha')
      .people('female', 'gm', 'mum', 'bua', 'cuz')
      .marry('me', 'cuz')
      .child('dad', ['gf', 'gm'], 1)
      .child('bua', ['gf', 'gm'], 2)
      .child('me', ['dad', 'mum'])
      .child('cuz', ['bua', 'phupha'])
      .override('o1', 'F.yZ.D', 'en', 'Cousin-wife')
      .build();
    const r = computeKinship(s, 'me', 'cuz', RULES, 'en', { overrides: overridesFromState(s, null, 'en') });
    expect(r.alternatives.find((a) => a.pathKey === 'F.yZ.D')?.term).toBe('Cousin-wife');
  });
});

describe('batch use', () => {
  it('a shared graph gives the same answers as fresh graphs', () => {
    const graph = createGraph(state);
    for (const target of Object.keys(state.persons)) {
      expect(computeKinship(state, 'me', target, RULES, 'hi', { graph })).toEqual(kin('me', target, 'hi'));
    }
  });

  it('does not mutate the state', () => {
    const before = structuredClone(state);
    for (const target of Object.keys(state.persons)) computeKinship(state, 'wife', target, RULES, 'en');
    expect(state).toEqual(before);
  });
});

describe('kinshipBothWays', () => {
  it('answers both directions', () => {
    const { forward, reverse } = kinshipBothWays(state, 'me', 'tau', RULES, 'en');
    expect(forward.pathKey).toBe('F.eB');
    expect(reverse.pathKey).toBe('yB.S');
    expect(reverse.label).toBe("younger brother's son");
  });
});
