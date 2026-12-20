/**
 * Pack data for engagements: union-kind qualifiers in patterns ("H~engaged",
 * "Spo~engaged~former"), engagement fallback words ("H~engaged": fiancé) and describe
 * rules ("describe": true, terms may be empty) pass the schema and the semantic checks.
 */
import { describe, expect, it } from 'vitest';
import { checkRules, computeKinship } from '@ft/kinship';
import { applyOps, emptyTree, type OpBody } from '@ft/core';
import { checkPack, loadPack, validatePack, type CulturePack } from '../src/index';
import { NOW, OWNER, richPack } from './fixtures';

type Json = Record<string, unknown>;

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected an error');
}

/** The rich pack with engagement rules first and engagement words for en-IN and mr. */
function engagedPack(): CulturePack {
  const p = richPack();
  p.kinship.rules.unshift(
    { pattern: 'Spo~engaged~former', describe: true, terms: {}, review: { status: 'draft', confidence: { 'en-IN': 'high' } }, note: 'A broken engagement is described.' },
    { pattern: 'H~engaged', terms: { 'en-IN': 'fiancé', mr: 'होणारा नवरा', hi: 'मंगेतर' }, review: { status: 'draft', confidence: { 'en-IN': 'high', mr: 'medium', hi: 'high' } } },
    { pattern: 'W~married~current', terms: { 'en-IN': 'wife' } },
    { pattern: 'Spo~engaged.*', describe: true, terms: {} },
    { pattern: '*.Spo~engaged', describe: true, terms: { 'en-IN': 'would-be in-law' } },
  );
  p.kinship.fallback.words['en-IN'] = {
    ...p.kinship.fallback.words['en-IN'],
    'H~engaged': 'fiancé',
    'W~engaged': 'fiancée',
    'Sp~engaged': 'fiancé(e)',
    'H~engaged~former': 'ex-fiancé',
    'W~engaged~former': 'ex-fiancée',
    'Sp~engaged~former': 'ex-fiancé(e)',
  };
  p.kinship.fallback.words.mr = {
    ...p.kinship.fallback.words.mr,
    'H~engaged': { word: 'होणारा नवरा', oblique: 'होणाऱ्या नवऱ्या' },
    'Sp~engaged': { word: 'होणारा जोडीदार', oblique: 'होणाऱ्या जोडीदारा', gender: 'm' },
  };
  return p;
}

describe('engagements in pack data', () => {
  it('the schema accepts union-kind qualifiers, engagement words and describe rules unchanged', () => {
    const input = engagedPack();
    expect(validatePack(JSON.parse(JSON.stringify(input)))).toEqual(input);
  });

  it('checkPack finds no problem, and kinship agrees about the rules', () => {
    expect(checkPack(engagedPack())).toEqual([]);
    expect(checkRules(engagedPack().kinship.rules)).toEqual([]);
    expect(() => loadPack(JSON.parse(JSON.stringify(engagedPack())))).not.toThrow();
  });

  it.each(['H~engaged', 'W~married', 'Spo~engaged~former', 'W~former~engaged', '(H|W)~married~current', 'Spo~engaged.*', '*.*.Spo~engaged'])(
    'accepts the pattern %j',
    (pattern) => {
      const p = engagedPack();
      p.kinship.rules[1]!.pattern = pattern;
      expect(checkPack(p)).toEqual([]);
    },
  );

  it.each([
    ['B~engaged', /applies only to spouse steps/],
    ['H~engaged~married', /only one qualifier per step .*a spouse step may combine one union kind/],
    ['H~former~widowed', /only one qualifier per step/],
    ['*~engaged', /use "Spo~engaged"/],
  ])('reports the bad pattern %j with kinship\'s message', (pattern, message) => {
    const p = engagedPack();
    p.kinship.rules[1]!.pattern = pattern;
    const problems = checkPack(p);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^kinship\.rules\[1\]\.pattern: /);
    expect(problems[0]).toMatch(message);
  });

  it('a describe rule needs no terms; any other rule still does', () => {
    expect(checkPack(engagedPack()).filter((m) => m.includes('no terms'))).toEqual([]);
    const p = engagedPack();
    p.kinship.rules[1]!.terms = {};
    expect(checkPack(p)).toEqual(['kinship.rules[1].terms: the rule has no terms']);
    const q = engagedPack();
    q.kinship.rules[3]!.describe = false;
    expect(checkPack(q)).toEqual(['kinship.rules[3].terms: the rule has no terms']);
  });

  it('the terms and confidence keys of a describe rule are checked like any other', () => {
    const p = engagedPack();
    p.kinship.rules[4]!.terms = { gu: 'x' };
    p.kinship.rules[0]!.review = { status: 'draft', confidence: { gu: 'low' } };
    expect(checkPack(p)).toEqual([
      'kinship.rules[0].review.confidence.gu: "gu" is not a variant of this pack',
      'kinship.rules[4].terms.gu: "gu" is not a variant of this pack',
    ]);
  });

  const mutated = (edit: (p: Json) => void): Json => {
    const p = JSON.parse(JSON.stringify(engagedPack())) as Json;
    edit(p);
    return p;
  };
  const rules = (p: Json) => (p.kinship as { rules: Json[] }).rules;
  const words = (p: Json) => (p.kinship as { fallback: { words: Record<string, Json> } }).fallback.words;

  it.each<[string, (p: Json) => void, string]>([
    ['describe that is not a boolean', (p) => (rules(p)[0]!.describe = 'yes'), 'kinship.rules[0].describe: Expected boolean, received string'],
    ['an engagement word key for a status other than former', (p) => (words(p)['en-IN']!['H~engaged~current'] = 'x'), `kinship.fallback.words["en-IN"]: Unrecognized key(s) in object: 'H~engaged~current'`],
    ['a married word key', (p) => (words(p)['en-IN']!['W~married'] = 'x'), `kinship.fallback.words["en-IN"]: Unrecognized key(s) in object: 'W~married'`],
    ['an engagement word for a non-spouse code', (p) => (words(p)['en-IN']!['B~engaged'] = 'x'), `kinship.fallback.words["en-IN"]: Unrecognized key(s) in object: 'B~engaged'`],
    ['an empty engagement word', (p) => (words(p)['en-IN']!['W~engaged'] = ''), 'kinship.fallback.words["en-IN"]["W~engaged"]: must not be empty'],
    ['an engagement word object without a word', (p) => (words(p).mr!['H~engaged'] = { oblique: 'x' }), 'kinship.fallback.words.mr["H~engaged"]: must be a word or { "word": "…", "oblique": "…" } (word: Required)'],
  ])('rejects %s', (_name, edit, expected) => {
    const msg = errorOf(() => validatePack(mutated(edit)));
    expect(msg).toMatch(/^Invalid culture pack \(\d+ problems?\):/);
    expect(msg).toContain(expected);
  });

  it('a validated pack labels an engagement through kinship', () => {
    const pack = loadPack(JSON.parse(JSON.stringify(engagedPack())));
    const put = (value: Json): OpBody => ({ type: 'entity.put', entity: value.entity, value: value.value }) as OpBody;
    const state = applyOps(
      emptyTree({ name: 'Engaged' }, OWNER, NOW),
      [
        put({ entity: 'person', value: { id: 'her', sex: 'female', living: 'living', createdBy: OWNER, createdAt: NOW } }),
        put({ entity: 'person', value: { id: 'him', sex: 'male', living: 'living', createdBy: OWNER, createdAt: NOW } }),
        put({ entity: 'person', value: { id: 'mum', sex: 'female', living: 'living', createdBy: OWNER, createdAt: NOW } }),
        put({ entity: 'union', value: { id: 'u1', partners: ['her', 'him'], kind: 'engagement', status: 'current' } }),
        put({ entity: 'parentLink', value: { id: 'l1', childId: 'him', parentId: 'mum', kind: 'birth' } }),
      ],
      { actor: OWNER, now: NOW },
    ).state;
    expect(computeKinship(state, 'her', 'him', pack.kinship, 'testpack/en-IN')).toMatchObject({ term: 'fiancé', source: 'rule' });
    expect(computeKinship(state, 'her', 'mum', pack.kinship, 'testpack/en-IN')).toMatchObject({ term: null, source: 'fallback', label: "fiancé's mother" });
    expect(computeKinship(state, 'her', 'mum', pack.kinship, 'testpack/mr')).toMatchObject({ term: null, label: 'होणाऱ्या नवऱ्याची आई' });
  });
});
