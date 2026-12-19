/**
 * Review metadata on rules: never affects matching; copied onto the result of the rule that answered.
 */
import { describe, expect, it } from 'vitest';
import { checkRules, computeKinship, ruleMatches, termForPath, type KinPath, type KinshipRule, type KinshipRuleSet } from '../src/index';
import { RULES, TreeBuilder } from './fixtures';

const fpath: KinPath = { viewerId: 'v', targetId: 't', viewerSex: 'male', targetSex: 'male', steps: [{ code: 'F', link: 'birth', personId: 't' }] };

const REVIEW: NonNullable<KinshipRule['review']> = { status: 'reviewed', confidence: { hi: 'high', mr: 'low' }, by: 'native speaker (fictional)', note: 'regional' };

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

describe('rule review metadata', () => {
  const state = new TreeBuilder().people('male', 'dad', 'me', 'gf').child('me', ['dad']).child('dad', ['gf']).build();
  const rules: KinshipRuleSet = deepFreeze<KinshipRuleSet>({
    rules: [
      { pattern: 'F', terms: { en: 'father' }, review: { status: 'draft', confidence: { hi: 'low' } } },
      { pattern: 'F', terms: { hi: 'pita' }, review: REVIEW },
      { pattern: 'F.F', terms: { hi: 'dada', en: 'grandfather' } },
    ],
    fallback: RULES.fallback,
  });

  it('never affects matching', () => {
    const disputed: KinshipRule = { pattern: 'F', terms: { en: 'x' }, review: { status: 'disputed' } };
    expect(ruleMatches(disputed, fpath)).toBe(true);
    expect(ruleMatches({ pattern: 'M', terms: { en: 'x' }, review: { status: 'reviewed' } }, fpath)).toBe(false);
  });

  it('termForPath returns the review of the rule that produced the term', () => {
    expect(termForPath(fpath, rules, 'en')).toEqual({ term: 'father', source: 'rule', review: { status: 'draft', confidence: { hi: 'low' } } });
    // The first rule has no hi term, so the second one answers, with its own review.
    expect(termForPath(fpath, rules, 'hi')).toEqual({ term: 'pita', source: 'rule', review: REVIEW });
  });

  it('computeKinship copies the review onto the result', () => {
    const r = computeKinship(state, 'me', 'dad', rules, 'hi');
    expect(r).toMatchObject({ term: 'pita', source: 'rule', review: REVIEW });
    // A copy: changing the result never reaches the (frozen, shared) rule.
    expect(r.review).not.toBe(REVIEW);
    expect(r.review?.confidence).not.toBe(REVIEW.confidence);
    r.review!.confidence!.hi = 'low';
    expect(REVIEW.confidence?.hi).toBe('high');
  });

  it('is absent when no reviewed rule answered', () => {
    expect(computeKinship(state, 'me', 'gf', rules, 'hi')).not.toHaveProperty('review');
    expect(computeKinship(state, 'me', 'dad', rules, 'fr')).not.toHaveProperty('review');
    expect(computeKinship(state, 'me', 'me', rules, 'hi')).not.toHaveProperty('review');
    const overridden = computeKinship(state, 'me', 'dad', rules, 'hi', { overrides: [{ scope: 'user', path: 'F', variant: 'hi', term: 'Papa' }] });
    expect(overridden).toMatchObject({ term: 'Papa', source: 'override-user' });
    expect(overridden).not.toHaveProperty('review');
    expect(termForPath(fpath, { rules: [{ pattern: 'F', terms: { en: 'father' } }], fallback: RULES.fallback }, 'en')).toEqual({ term: 'father', source: 'rule' });
  });

  it('copies only well-formed review fields from unvalidated rules', () => {
    const loose = { rules: [{ pattern: 'F', terms: { en: 'father' }, review: { status: 'reviewed', confidence: { en: 'sure', hi: 'medium' }, by: 5, extra: 1 } }], fallback: RULES.fallback } as unknown as KinshipRuleSet;
    expect(termForPath(fpath, loose, 'en')).toEqual({ term: 'father', source: 'rule', review: { status: 'reviewed', confidence: { hi: 'medium' } } });
    const bad = { rules: [{ pattern: 'F', terms: { en: 'father' }, review: { status: 'approved' } }], fallback: RULES.fallback } as unknown as KinshipRuleSet;
    expect(termForPath(fpath, bad, 'en')).toEqual({ term: 'father', source: 'rule' });
  });

  it('checkRules validates review metadata', () => {
    const rule = (review: unknown): KinshipRule => ({ pattern: 'F', terms: { en: 'father' }, review } as unknown as KinshipRule);
    expect(checkRules([rule(REVIEW), rule({ status: 'draft' }), rule({ status: 'disputed', confidence: {} }), rule(undefined)])).toEqual([]);
    expect(checkRules([rule(null)])).toEqual(['rule 1: review must be an object']);
    expect(checkRules([rule('reviewed')])).toEqual(['rule 1: review must be an object']);
    expect(checkRules([rule({})])).toEqual(['rule 1: review.status must be draft, reviewed or disputed']);
    expect(checkRules([rule({ status: 'ok' })])).toEqual(['rule 1: review.status must be draft, reviewed or disputed']);
    expect(checkRules([rule({ status: 'draft', confidence: 'high' })])).toEqual(['rule 1: review.confidence must be an object of variant → low, medium or high']);
    expect(checkRules([rule({ status: 'draft', confidence: { hi: 'sure', mr: 'low' } })])).toEqual(['rule 1: review.confidence for "hi" must be low, medium or high']);
    expect(checkRules([rule({ status: 'draft', by: 3, note: [] })])).toEqual(['rule 1: review.by must be a string', 'rule 1: review.note must be a string']);
    expect(checkRules([rule({ status: 'draft', reviewer: 'x' })])).toEqual(['rule 1: unknown review field review.reviewer (supported: status, confidence, by, note)']);
  });
});
