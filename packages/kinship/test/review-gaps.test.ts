/**
 * Gaps found in review of the qualifier, ranking and gendered-possessive work:
 * - sibling steps carry a link kind, but no qualifier could read it, so a
 *   step-sibling recorded through a step link got the plain (full) sibling term;
 * - "~full" also matched step and adoptive siblings, who share no birth parent;
 * - a couple with two ended unions (divorced, then remarried and widowed or
 *   separated) was labelled by whichever union core listed first;
 * - possessive agreement followed the step code, so a word whose grammatical
 *   gender differs from the code's (Hindi संतान is feminine, जीवनसाथी masculine)
 *   got the wrong postposition.
 */
import { describe, expect, it } from 'vitest';
import type { ParentLinkKind, UnionStatus } from '@ft/core';
import {
  checkPattern,
  checkRules,
  compareKinPaths,
  computeKinship,
  describePath,
  findKinPaths,
  isFallbackWord,
  matchPattern,
  type KinPath,
  type KinStep,
  type KinshipFallback,
  type KinshipRuleSet,
  type StepCode,
} from '../src/index';
import { RULES, TreeBuilder } from './fixtures';

const sib = (code: StepCode, link: ParentLinkKind | undefined, opts: { half?: boolean; age?: 'e' | 'y' | 'u' } = {}): KinStep => ({
  code,
  age: opts.age ?? 'u',
  personId: 'x',
  ...(link !== undefined ? { link } : {}),
  ...(opts.half !== undefined ? { half: opts.half } : {}),
});
const lineal = (code: StepCode): KinStep => ({ code, link: 'birth', personId: 'x' });
const spouse = (code: StepCode, unionStatus?: UnionStatus): KinStep => ({ code, link: 'union', personId: 'x', ...(unionStatus !== undefined ? { unionStatus } : {}) });
const kpath = (steps: KinStep[]): KinPath => ({ viewerId: 'v', targetId: 't', viewerSex: 'unknown', targetSex: 'unknown', steps });

describe('link-kind qualifiers on sibling steps', () => {
  it('are valid patterns', () => {
    for (const p of ['B~step', 'Z~adoptive', 'Sb~foster', 'Sib~dattak', 'eB~step', 'ySib~nonbirth', '(eB|yZ)~step', 'F.B~step', 'Sib~birth', 'Sib~unknown']) {
      expect(checkPattern(p), p).toBeNull();
    }
    expect(checkRules([{ pattern: 'B~step', terms: { en: 'stepbrother' } }])).toEqual([]);
  });

  it('read the link kind of the sibling step', () => {
    expect(matchPattern('B~step', [sib('B', 'step')])).toBe(true);
    expect(matchPattern('B~step', [sib('B', 'birth')])).toBe(false);
    expect(matchPattern('B~step', [sib('B', 'birth', { half: true })])).toBe(false);
    expect(matchPattern('eB~step', [sib('B', 'step', { age: 'e' })])).toBe(true);
    expect(matchPattern('eB~step', [sib('B', 'step', { age: 'y' })])).toBe(false);
    expect(matchPattern('Sib~nonbirth', [sib('Z', 'adoptive')])).toBe(true);
    expect(matchPattern('Sib~nonbirth', [sib('Z', 'unknown')])).toBe(false);
    expect(matchPattern('Sib~unknown', [sib('Sb', undefined)])).toBe(true);
    expect(matchPattern('(eB|yZ)~step', [sib('Z', 'step', { age: 'y' })])).toBe(true);
  });

  it('still reject qualifiers that do not apply', () => {
    expect(checkPattern('B~former')).toMatch(/applies only to spouse steps/);
    expect(checkPattern('H~step')).toMatch(/applies only to parent, child and sibling steps/);
    expect(checkPattern('F~half')).toMatch(/applies only to sibling steps/);
  });
});

describe('"~full" means a full sibling: not half, and not through a non-birth link', () => {
  it('excludes step, adoptive, foster and dattak siblings', () => {
    for (const link of ['step', 'adoptive', 'foster', 'dattak'] as const) {
      expect(matchPattern('Sib~full', [sib('B', link)]), link).toBe(false);
    }
  });

  it('keeps birth siblings, and siblings whose link kind is unknown or missing', () => {
    expect(matchPattern('Sib~full', [sib('B', 'birth')])).toBe(true);
    expect(matchPattern('Sib~full', [sib('B', 'unknown')])).toBe(true);
    expect(matchPattern('Sib~full', [sib('B', undefined)])).toBe(true);
    expect(matchPattern('Sib~full', [sib('B', 'birth', { half: true })])).toBe(false);
  });
});

describe('step-siblings recorded through a step link', () => {
  /**
   * Kunal married Pallavi (current). Pallavi's son Ishaan (by the late Sachin) is linked to
   * Kunal by a step link. Riya is Kunal and Pallavi's daughter; Xena is Kunal's daughter by an
   * earlier marriage to Fatima (divorced).
   */
  const s = new TreeBuilder()
    .people('male', 'kunal', 'sachin')
    .people('female', 'pallavi', 'fatima')
    .person('xena', 'female', [2004])
    .person('ishaan', 'male', [2010])
    .person('riya', 'female', [2016])
    .marry('sachin', 'pallavi', 'widowed')
    .marry('kunal', 'fatima', 'divorced')
    .marry('kunal', 'pallavi')
    .child('ishaan', ['sachin', 'pallavi'])
    .link('ishaan', 'kunal', 'step')
    .child('riya', ['kunal', 'pallavi'])
    .child('xena', ['kunal', 'fatima'])
    .build();
  const rules: KinshipRuleSet = {
    rules: [
      { pattern: 'B~step', terms: { en: 'stepbrother' } },
      { pattern: 'Z~step', terms: { en: 'stepsister' } },
      { pattern: 'Sib~half', terms: { en: 'half-sibling' } },
      { pattern: 'Sib~full', terms: { en: 'full sibling' } },
      { pattern: 'Sib', terms: { en: 'sibling' } },
    ],
    fallback: RULES.fallback,
  };
  const label = (a: string, b: string): string => computeKinship(s, a, b, rules, 'en').label;

  it('get the step-sibling term both ways, never the full-sibling one', () => {
    expect(label('xena', 'ishaan')).toBe('stepbrother');
    expect(label('ishaan', 'xena')).toBe('stepsister');
  });

  it('a half-sibling who is also step-linked stays a half-sibling (the birth route ranks first)', () => {
    expect(label('riya', 'ishaan')).toBe('half-sibling');
    expect(label('ishaan', 'riya')).toBe('half-sibling');
    expect(label('xena', 'riya')).toBe('half-sibling');
  });

  it('without the step rules, a step-sibling is not a full sibling', () => {
    const plain: KinshipRuleSet = { rules: rules.rules.slice(2), fallback: RULES.fallback };
    expect(computeKinship(s, 'xena', 'ishaan', plain, 'en').label).toBe('sibling');
  });
});

describe('same-key ranking by union status', () => {
  const rules: KinshipRuleSet = {
    rules: [
      { pattern: 'H~former', terms: { en: 'ex-husband' } },
      { pattern: 'H~widowed', terms: { en: 'late husband' } },
      { pattern: 'H', terms: { en: 'husband' } },
    ],
    fallback: RULES.fallback,
  };
  const couple = (first: UnionStatus, second: UnionStatus) =>
    new TreeBuilder().people('male', 'him').people('female', 'her').marry('him', 'her', first, 'u-a1').marry('him', 'her', second, 'u-b2').build();

  it('a couple who divorced, remarried and were widowed is labelled by the widowed marriage, in either id order', () => {
    expect(computeKinship(couple('divorced', 'widowed'), 'her', 'him', rules, 'en').label).toBe('late husband');
    expect(computeKinship(couple('widowed', 'divorced'), 'her', 'him', rules, 'en').label).toBe('late husband');
  });

  it('a couple who divorced, remarried and separated are still married, in either id order', () => {
    expect(computeKinship(couple('divorced', 'separated'), 'her', 'him', rules, 'en').label).toBe('husband');
    expect(computeKinship(couple('separated', 'divorced'), 'her', 'him', rules, 'en').label).toBe('husband');
    expect(computeKinship(couple('annulled', 'unknown'), 'her', 'him', rules, 'en').label).toBe('husband');
  });

  it('only former unions between them: the couple is former', () => {
    expect(computeKinship(couple('divorced', 'annulled'), 'her', 'him', rules, 'en').label).toBe('ex-husband');
    expect(findKinPaths(couple('divorced', 'annulled'), 'her', 'him')).toHaveLength(1);
  });

  it('compareKinPaths orders the statuses of the same key: current, widowed, separated, unrecorded, former', () => {
    const p = (st: UnionStatus | undefined): KinPath => kpath([lineal('F'), spouse('W', st)]);
    const order: Array<UnionStatus | undefined> = ['current', 'widowed', 'separated', 'unknown', 'divorced'];
    for (let i = 0; i + 1 < order.length; i++) expect(compareKinPaths(p(order[i]), p(order[i + 1])), `${order[i]} < ${order[i + 1]}`).toBeLessThan(0);
    expect(compareKinPaths(p(undefined), p('unknown'))).toBe(0);
    expect(compareKinPaths(p('annulled'), p('ended'))).toBe(0);
    expect(compareKinPaths(p('current'), p(undefined))).toBeLessThan(0);
  });
});

describe('possessive agreement with the word, not only the step code', () => {
  const fallback: KinshipFallback = {
    words: {
      hi: {
        F: 'पिता',
        M: 'माँ',
        S: { word: 'बेटा', oblique: 'बेटे' },
        C: { word: 'संतान', gender: 'f' },
        Sp: { word: 'जीवनसाथी', gender: 'm' },
        Sb: 'भाई/बहन',
        P: { word: 'माता/पिता', gender: 'x' as never },
      },
      mr: {
        F: { word: 'वडील', oblique: 'वडिलां', gender: 'n' },
        M: 'आई',
        B: { word: 'भाऊ', oblique: 'भावा' },
      },
    },
    possessive: {
      hi: { m: '{owner} का {thing}', f: '{owner} की {thing}', n: '{owner} के {thing}', oblique: { m: '{owner} के {thing}', f: '{owner} की {thing}', n: '{owner} के {thing}' } },
      mr: { m: '{owner}चा {thing}', f: '{owner}ची {thing}', n: '{owner}चे {thing}', oblique: '{owner}च्या {thing}' },
    },
    self: { hi: 'आप', mr: 'तुम्ही' },
  };
  const d = (codes: StepCode[], variant: string): string =>
    describePath(kpath(codes.map((code) => (code === 'Sp' ? spouse(code) : lineal(code)))), fallback, variant);

  it('a word may name its own gender, which picks the template', () => {
    expect(d(['F', 'C'], 'hi')).toBe('पिता की संतान');
    expect(d(['C', 'C'], 'hi')).toBe('संतान की संतान');
    expect(d(['F', 'C', 'S'], 'hi')).toBe('पिता की संतान का बेटा');
    expect(d(['F', 'Sp'], 'hi')).toBe('पिता का जीवनसाथी');
    expect(d(['F', 'Sp', 'S'], 'hi')).toBe('पिता के जीवनसाथी का बेटा');
    expect(d(['M', 'F'], 'mr')).toBe('आईचे वडील');
    expect(d(['M', 'F', 'B'], 'mr')).toBe('आईच्या वडिलांचा भाऊ');
  });

  it('without a gender (or with an unusable one) the step code decides, as before', () => {
    expect(d(['F', 'Sb'], 'hi')).toBe('पिता के भाई/बहन');
    expect(d(['F', 'P'], 'hi')).toBe('पिता के माता/पिता');
    expect(d(['F', 'S'], 'hi')).toBe('पिता का बेटा');
  });

  it('a word with a gender is still a usable fallback word', () => {
    expect(isFallbackWord({ word: 'संतान', gender: 'f' })).toBe(true);
    expect(isFallbackWord({ gender: 'f' })).toBe(false);
  });
});
