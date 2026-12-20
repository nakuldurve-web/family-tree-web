/**
 * Engagements are not marriages. Spouse steps carry the kind of the union crossed
 * (KinStep.unionKind), rules can ask for it ("~engaged", "~married", and a kind combined
 * with a status: "H~engaged~former"), descriptions use the pack's engagement words
 * ("H~engaged": fiancé), and a rule can choose the description over later rules
 * ("describe": true), so a fiancé's mother is not called mother-in-law.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { findPaths, type GraphPath, type TreeState, type UnionKind, type UnionStatus } from '@ft/core';
import {
  FALLBACK_WORD_KEYS,
  checkPattern,
  checkRules,
  compareKinPaths,
  computeKinship,
  describePath,
  findKinPaths,
  matchPattern,
  normalizePath,
  pathKey,
  stepWords,
  termForPath,
  type KinPath,
  type KinStep,
  type KinshipFallback,
  type KinshipRuleSet,
  type StepCode,
} from '../src/index';
import { RULES, TreeBuilder } from './fixtures';

const KINDS: UnionKind[] = ['marriage', 'partnership', 'engagement', 'unknown'];
const STATUSES: UnionStatus[] = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'];
const FORMER: ReadonlySet<UnionStatus> = new Set<UnionStatus>(['divorced', 'annulled', 'ended']);
const MARRIED: ReadonlySet<UnionKind> = new Set<UnionKind>(['marriage', 'partnership']);

const spouse = (code: StepCode, unionKind?: UnionKind, unionStatus?: UnionStatus): KinStep => ({
  code,
  link: 'union',
  personId: 'x',
  ...(unionKind !== undefined ? { unionKind } : {}),
  ...(unionStatus !== undefined ? { unionStatus } : {}),
});
const lineal = (code: StepCode): KinStep => ({ code, link: 'birth', personId: 'x' });
const sib = (code: StepCode, age: KinStep['age'] = 'u'): KinStep => ({ code, age, link: 'birth', personId: 'x' });
const path = (steps: KinStep[], viewerSex: KinPath['viewerSex'] = 'female'): KinPath => ({ viewerId: 'v', targetId: 't', viewerSex, targetSex: 'unknown', steps });

describe('spouse steps carry the kind of the union', () => {
  const s = new TreeBuilder()
    .people('female', 'her', 'pat', 'kim', 'wed')
    .people('male', 'him', 'lee', 'groom')
    .union('her', 'him', 'engagement')
    .union('pat', 'lee', 'partnership')
    .union('kim', 'lee', 'unknown')
    .marry('wed', 'groom')
    .build();
  const first = (state: TreeState, from: string, to: string): KinStep | undefined => normalizePath(state, findPaths(state, from, to)[0] as GraphPath).steps[0];

  it('from Union.kind, beside the status; the path key never shows it', () => {
    const k = normalizePath(s, findPaths(s, 'her', 'him')[0] as GraphPath);
    expect(k.steps).toEqual([{ code: 'H', link: 'union', unionKind: 'engagement', unionStatus: 'current', personId: 'him' }]);
    expect(pathKey(k)).toBe('H');
    expect(first(s, 'pat', 'lee')?.unionKind).toBe('partnership');
    expect(first(s, 'kim', 'lee')?.unionKind).toBe('unknown');
    expect(first(s, 'wed', 'groom')?.unionKind).toBe('marriage');
  });

  it('no kind for a spouse step without a recorded union, or with a malformed kind', () => {
    expect(normalizePath(s, { from: 'her', to: 'him', steps: [{ kind: 'spouse', personId: 'him' }] }).steps[0]).toEqual({ code: 'H', link: 'union', personId: 'him' });
    expect(normalizePath(s, { from: 'her', to: 'him', steps: [{ kind: 'spouse', personId: 'him', unionId: 'nope' }] }).steps[0]?.unionKind).toBeUndefined();
    expect(normalizePath(s, { from: 'her', to: 'him', steps: [{ kind: 'spouse', personId: 'him', unionId: 'constructor' }] }).steps[0]?.unionKind).toBeUndefined();
    const bad = JSON.parse(JSON.stringify(s)) as TreeState;
    (bad.unions['u-her-him'] as unknown as { kind: unknown }).kind = 'betrothal';
    const step = normalizePath(bad, { from: 'her', to: 'him', steps: [{ kind: 'spouse', personId: 'him', unionId: 'u-her-him' }] }).steps[0];
    expect(step).toEqual({ code: 'H', link: 'union', unionStatus: 'current', personId: 'him' });
  });

  it('only spouse steps carry it', () => {
    const t = new TreeBuilder().people('male', 'dad', 'kid').link('kid', 'dad').build();
    expect(first(t, 'kid', 'dad')).toEqual({ code: 'F', link: 'birth', personId: 'dad' });
  });
});

describe('"~engaged" and "~married" qualifiers on spouse steps', () => {
  it('match the kind of the union whatever its status; unqualified spouse tokens still match engagements', () => {
    for (const kind of [...KINDS, undefined]) {
      for (const status of [...STATUSES, undefined]) {
        const at = `${String(kind)} ${String(status)}`;
        expect(matchPattern('H~engaged', [spouse('H', kind, status)]), at).toBe(kind === 'engagement');
        expect(matchPattern('W~married', [spouse('W', kind, status)]), at).toBe(kind !== undefined && MARRIED.has(kind));
        expect(matchPattern('Spo~engaged', [spouse('Sp', kind, status)]), at).toBe(kind === 'engagement');
        expect(matchPattern('Spo~married', [spouse('H', kind, status)]), at).toBe(kind !== undefined && MARRIED.has(kind));
        // Backward compatible: packs written before union kinds were visible keep matching every union.
        expect(matchPattern('H', [spouse('H', kind, status)]), at).toBe(true);
        expect(matchPattern('Spo', [spouse('W', kind, status)]), at).toBe(true);
      }
    }
  });

  it('a union of unknown kind, or one not recorded, matches neither', () => {
    for (const q of ['engaged', 'married']) {
      expect(matchPattern(`H~${q}`, [spouse('H', 'unknown', 'current')])).toBe(false);
      expect(matchPattern(`H~${q}`, [spouse('H')])).toBe(false);
    }
  });

  it('"~former" alone still matches a broken engagement, as before', () => {
    expect(matchPattern('H~former', [spouse('H', 'engagement', 'ended')])).toBe(true);
    expect(matchPattern('H~current', [spouse('H', 'engagement', 'current')])).toBe(true);
  });

  it('a spouse step may combine one kind with one status: "H~engaged~former" is a broken engagement', () => {
    for (const kind of [...KINDS, undefined]) {
      for (const status of [...STATUSES, undefined]) {
        const at = `${String(kind)} ${String(status)}`;
        const broken = kind === 'engagement' && status !== undefined && FORMER.has(status);
        expect(matchPattern('H~engaged~former', [spouse('H', kind, status)]), at).toBe(broken);
        // Either order.
        expect(matchPattern('H~former~engaged', [spouse('H', kind, status)]), at).toBe(broken);
        expect(matchPattern('W~married~current', [spouse('W', kind, status)]), at).toBe(kind !== undefined && MARRIED.has(kind) && status === 'current');
        expect(matchPattern('Spo~engaged~widowed', [spouse('Sp', kind, status)]), at).toBe(kind === 'engagement' && status === 'widowed');
      }
    }
  });

  it('combined qualifiers work after a group, inside one, and anywhere in the path', () => {
    expect(matchPattern('(H|W)~engaged~former', [spouse('W', 'engagement', 'ended')])).toBe(true);
    expect(matchPattern('(H|W)~engaged~former', [spouse('W', 'engagement', 'current')])).toBe(false);
    expect(matchPattern('(H~engaged~former|W~married)', [spouse('W', 'marriage', 'divorced')])).toBe(true);
    expect(matchPattern('(H~engaged~former|W~married)', [spouse('H', 'marriage', 'divorced')])).toBe(false);
    expect(matchPattern('F.W~engaged.S', [lineal('F'), spouse('W', 'engagement', 'current'), lineal('S')])).toBe(true);
    expect(matchPattern('F.W~engaged.S', [lineal('F'), spouse('W', 'marriage', 'current'), lineal('S')])).toBe(false);
    expect(matchPattern(' H ~ engaged ~ former ', [spouse('H', 'engagement', 'annulled')])).toBe(true);
  });
});

describe('checkPattern: union-kind qualifiers', () => {
  it('accepts kinds, and a kind combined with a status', () => {
    for (const p of [
      'H~engaged',
      'W~married',
      'Sp~engaged',
      'Spo~married',
      '(H|W)~engaged',
      'H~engaged~former',
      'H~former~engaged',
      'W~married~current',
      'Spo~engaged~widowed',
      '(H|W)~engaged~former',
      '(H~engaged~former|W~married)',
      'Spo~engaged.*',
      '*.*.Spo~engaged',
      ' H ~ engaged ~ former ',
    ]) {
      expect(checkPattern(p), p).toBeNull();
    }
  });

  const COMBINE = 'a spouse step may combine one union kind \\(~engaged, ~married\\) with one union status \\(~current, ~former, ~widowed\\)';
  const cases: Array<[string, RegExp]> = [
    ['B~engaged', /qualifier "~engaged" at position 2 applies only to spouse steps \(H W Sp, Spo\), not "B"/],
    ['Par~married', /qualifier "~married" at position 4 applies only to spouse steps/],
    ['(H|B)~engaged~former', /applies only to spouse steps .*not "B"/],
    ['H~engaged~married', new RegExp(`only one qualifier per step \\(position 10\\); ${COMBINE}`)],
    ['H~former~current', new RegExp(`only one qualifier per step \\(position 9\\); ${COMBINE}`)],
    ['H~engaged~former~current', new RegExp(`only one qualifier per step \\(position 17\\); ${COMBINE}`)],
    ['H~engaged~step', new RegExp(`only one qualifier per step \\(position 10\\); ${COMBINE}`)],
    ['F~step~engaged', /only one qualifier per step \(position 7\)$/],
    ['F~step~birth', /only one qualifier per step \(position 7\)$/],
    ['(H~engaged|W)~former', /qualifier both inside and after the group/],
    ['*~engaged', /qualifiers cannot be used on "\*"/],
    ['H~engaged~', /missing qualifier after "~" at position 10/],
    ['H~engaged~foo', /unknown qualifier "~foo" at position 10/],
  ];
  it.each(cases)('rejects %j with a readable message', (pattern, re) => {
    const err = checkPattern(pattern);
    expect(err).not.toBeNull();
    expect(err).toMatch(re);
    expect(err).toContain(`invalid pattern "${pattern}"`);
  });

  it('the unknown-qualifier message lists the union kinds with the spouse qualifiers', () => {
    expect(checkPattern('H~fiance')).toMatch(/spouse steps: current former widowed engaged married\)$/);
  });

  it('checkRules reports them with the rule number', () => {
    expect(checkRules([{ pattern: 'H~engaged~former', terms: { en: 'ex-fiancé' } }])).toEqual([]);
    expect(checkRules([{ pattern: 'S~engaged', terms: { en: 'x' } }])[0]).toMatch(/^rule 1: invalid pattern "S~engaged": qualifier "~engaged"/);
  });

  it('kind and status combine exactly: a combined token matches when both hold (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<StepCode>('H', 'W', 'Sp'),
        fc.option(fc.constantFrom(...KINDS), { nil: undefined }),
        fc.option(fc.constantFrom(...STATUSES), { nil: undefined }),
        fc.option(fc.constantFrom('engaged', 'married'), { nil: undefined }),
        fc.option(fc.constantFrom('current', 'former', 'widowed'), { nil: undefined }),
        fc.boolean(),
        (code, kind, status, kq, sq, statusFirst) => {
          const quals: string[] = [kq, sq].filter((q) => q !== undefined);
          if (statusFirst) quals.reverse();
          const pattern = [code, ...quals].join('~');
          expect(checkPattern(pattern)).toBeNull();
          const kindOk = kq === undefined || (kq === 'engaged' ? kind === 'engagement' : kind !== undefined && MARRIED.has(kind));
          const statusOk =
            sq === undefined || (sq === 'former' ? status !== undefined && FORMER.has(status) : status === sq);
          expect(matchPattern(pattern, [spouse(code, kind, status)])).toBe(kindOk && statusOk);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('ranking: the couple is named by the stronger tie', () => {
  type U = [UnionKind, UnionStatus, string];
  const couple = (unions: U[]): TreeState => {
    const b = new TreeBuilder().people('male', 'him').people('female', 'her');
    for (const [kind, status, id] of unions) b.union('her', 'him', kind, status, id);
    return b.build();
  };
  const best = (unions: U[]): Pick<KinStep, 'unionKind' | 'unionStatus'> | undefined => {
    const paths = findKinPaths(couple(unions), 'her', 'him');
    expect(paths.map(pathKey)).toEqual(['H']);
    const s = paths[0]?.steps[0];
    return s === undefined ? undefined : { unionKind: s.unionKind, unionStatus: s.unionStatus };
  };

  // Core lists a couple's unions by id here (no order or start dates), so both orders are tried.
  it.each<[string, U[], UnionKind, UnionStatus]>([
    ['a current marriage, with a stale engagement listed first', [['engagement', 'current', 'u-a'], ['marriage', 'current', 'u-b']], 'marriage', 'current'],
    ['a current marriage, with a stale engagement listed second', [['marriage', 'current', 'u-a'], ['engagement', 'current', 'u-b']], 'marriage', 'current'],
    ['engaged, then married', [['engagement', 'ended', 'u-a'], ['marriage', 'current', 'u-b']], 'marriage', 'current'],
    ['a marriage of unknown status beats an engagement', [['engagement', 'current', 'u-a'], ['marriage', 'unknown', 'u-b']], 'marriage', 'unknown'],
    ['a marriage ended by death beats an engagement', [['engagement', 'current', 'u-a'], ['marriage', 'widowed', 'u-b']], 'marriage', 'widowed'],
    ['a partnership beats an engagement', [['engagement', 'current', 'u-a'], ['partnership', 'current', 'u-b']], 'partnership', 'current'],
    ['a union of unknown kind beats an engagement', [['engagement', 'current', 'u-a'], ['unknown', 'current', 'u-b']], 'unknown', 'current'],
    ['engaged again after a divorce: the engagement is the live tie', [['marriage', 'divorced', 'u-a'], ['engagement', 'current', 'u-b']], 'engagement', 'current'],
    ['both ended: they did marry, so the former marriage names them', [['engagement', 'ended', 'u-a'], ['marriage', 'divorced', 'u-b']], 'marriage', 'divorced'],
    ['a current engagement beats a broken one', [['engagement', 'ended', 'u-a'], ['engagement', 'current', 'u-b']], 'engagement', 'current'],
    ['only a broken engagement', [['engagement', 'ended', 'u-a']], 'engagement', 'ended'],
  ])('%s', (_name, unions, kind, status) => {
    expect(best(unions)).toEqual({ unionKind: kind, unionStatus: status });
    expect(best([...unions].reverse().map(([k, s], i): U => [k, s, `u-${String.fromCharCode(97 + i)}`]))).toEqual({ unionKind: kind, unionStatus: status });
  });

  it('compareKinPaths: the kind only breaks ties between paths with the same key', () => {
    const p = (kind: UnionKind | undefined, status: UnionStatus | undefined): KinPath => path([lineal('F'), spouse('W', kind, status)]);
    expect(compareKinPaths(p('marriage', 'current'), p('engagement', 'current'))).toBeLessThan(0);
    expect(compareKinPaths(p('engagement', 'current'), p(undefined, undefined))).toBeGreaterThan(0);
    expect(compareKinPaths(p('engagement', 'current'), p('marriage', 'divorced'))).toBeLessThan(0);
    expect(compareKinPaths(p('engagement', 'ended'), p('marriage', 'divorced'))).toBeGreaterThan(0);
    expect(compareKinPaths(p('engagement', 'current'), p('engagement', 'current'))).toBe(0);
    // The key still decides between different keys.
    expect(compareKinPaths(path([lineal('F'), spouse('W', 'engagement', 'current')]), path([lineal('M'), spouse('H', 'marriage', 'current')]))).toBeLessThan(0);
  });
});

describe('descriptions use the engagement words', () => {
  const fallback: KinshipFallback = {
    words: {
      en: {
        F: 'father',
        M: 'mother',
        S: 'son',
        B: 'brother',
        H: 'husband',
        W: 'wife',
        Sp: 'spouse',
        'H~engaged': 'fiancé',
        'W~engaged': 'fiancée',
        'Sp~engaged': 'fiancé(e)',
        'H~engaged~former': 'ex-fiancé',
        'W~engaged~former': 'ex-fiancée',
        'Sp~engaged~former': 'ex-fiancé(e)',
      },
      // Engagement words, but none for a broken engagement.
      'en-GB': { 'H~engaged': 'intended' },
      mr: {
        M: 'आई',
        B: { word: 'भाऊ', oblique: 'भावा' },
        H: 'पती',
        'H~engaged': { word: 'होणारा नवरा', oblique: 'होणाऱ्या नवऱ्या' },
        'W~engaged': { word: 'होणारी बायको', oblique: 'होणाऱ्या बायको' },
      },
      hi: { B: 'भाई', H: 'पति', 'Sp~engaged': { word: 'मंगेतर', gender: 'm' } },
      // A pack written before engagement words existed.
      xx: { H: 'hubby', W: 'wifey', M: 'mum' },
    },
    possessive: {
      en: "{owner}'s {thing}",
      mr: { m: '{owner}चा {thing}', f: '{owner}ची {thing}', n: '{owner}चे {thing}', oblique: '{owner}च्या {thing}' },
      hi: { m: '{owner} का {thing}', f: '{owner} की {thing}', n: '{owner} के {thing}' },
    },
    self: { en: 'you' },
  };
  const d = (steps: KinStep[], variant: string): string => describePath(path(steps), fallback, variant);

  it.each<[string, KinStep[], string]>([
    ["fiancé's mother", [spouse('H', 'engagement', 'current'), lineal('M')], 'en'],
    ["brother's fiancée", [sib('B'), spouse('W', 'engagement', 'current')], 'en'],
    ["brother's fiancé(e)", [sib('B'), spouse('Sp', 'engagement')], 'en'],
    // An engagement whose status is separated, unknown or not recorded is still an engagement.
    ['fiancé', [spouse('H', 'engagement', 'separated')], 'en'],
    ['fiancé', [spouse('H', 'engagement')], 'en'],
    // A broken engagement: "<code>~engaged~former" first (former = divorced, annulled or ended).
    ['ex-fiancé', [spouse('H', 'engagement', 'ended')], 'en'],
    ["ex-fiancée's mother", [spouse('W', 'engagement', 'annulled'), lineal('M')], 'en'],
    // Marriages, partnerships and unions of unknown kind keep the spouse words.
    ['husband', [spouse('H', 'marriage', 'current')], 'en'],
    ['husband', [spouse('H', 'marriage', 'divorced')], 'en'],
    ['wife', [spouse('W', 'partnership', 'current')], 'en'],
    ['husband', [spouse('H', 'unknown', 'current')], 'en'],
    ['husband', [spouse('H')], 'en'],
  ])('%s', (want, steps, variant) => {
    expect(d(steps, variant)).toBe(want);
  });

  it('a table without the broken-engagement word falls back to its engagement word, then to the spouse word', () => {
    expect(d([spouse('H', 'engagement', 'ended')], 'en-GB')).toBe('intended');
    expect(d([spouse('H', 'engagement', 'current')], 'en-GB')).toBe('intended');
    // "en-GB" has no W~engaged and no W: its language ("en") answers, with the engagement word.
    expect(d([spouse('W', 'engagement', 'current')], 'en-GB')).toBe('fiancée');
  });

  it('a pack without engagement words falls back to its own spouse word, never to English', () => {
    expect(d([spouse('H', 'engagement', 'current'), lineal('M')], 'xx')).toBe("hubby's mum");
    expect(d([spouse('W', 'engagement', 'ended')], 'xx')).toBe('wifey');
    // A variant's own plain word wins over an engagement word found only in English.
    expect(d([sib('B'), spouse('H', 'engagement', 'current')], 'hi')).toBe('भाई का पति');
  });

  it('engagement words take oblique forms and their own gender', () => {
    expect(d([spouse('H', 'engagement', 'current'), lineal('M')], 'mr')).toBe('होणाऱ्या नवऱ्याची आई');
    expect(d([spouse('W', 'engagement', 'current'), lineal('M')], 'mr')).toBe('होणाऱ्या बायकोची आई');
    expect(d([sib('B'), spouse('W', 'engagement', 'current')], 'mr')).toBe('भावाची होणारी बायको');
    expect(d([sib('B'), spouse('H', 'engagement', 'current')], 'mr')).toBe('भावाचा होणारा नवरा');
    // Sp is sex-neutral (the n template, के) but मंगेतर says it takes masculine agreement.
    expect(d([sib('B'), spouse('Sp', 'engagement', 'current')], 'hi')).toBe('भाई का मंगेतर');
  });

  it('stepWords gives the engagement word', () => {
    expect(stepWords(path([sib('B'), spouse('W', 'engagement', 'current')]), fallback, 'en')).toEqual(['brother', 'fiancée']);
    expect(stepWords(path([spouse('W', 'engagement', 'divorced')]), fallback, 'en')).toEqual(['ex-fiancée']);
  });

  it('the word keys are exported, engagement keys included', () => {
    for (const k of ['F', 'Sp', 'eB', 'ySb', 'H~engaged', 'W~engaged', 'Sp~engaged', 'H~engaged~former', 'W~engaged~former', 'Sp~engaged~former']) {
      expect(FALLBACK_WORD_KEYS).toContain(k);
    }
    expect(FALLBACK_WORD_KEYS).toHaveLength(24);
  });
});

describe('"describe": a rule that chooses the description', () => {
  const fallback: KinshipFallback = {
    words: { en: { ...RULES.fallback.words.en, 'H~engaged': 'fiancé', 'W~engaged': 'fiancée' } },
    possessive: { en: "{owner}'s {thing}" },
    self: { en: 'you' },
  };
  const rules: KinshipRuleSet = {
    rules: [
      { pattern: 'Spo~engaged.*', describe: true, terms: {}, review: { status: 'draft' } },
      { pattern: '*.Spo~engaged', describe: true, terms: { 'en-IN': "brother's intended" } },
      { pattern: 'H~engaged', terms: { en: 'fiancé' } },
      { pattern: 'Spo.M', terms: { en: 'mother-in-law', 'en-IN': 'mother-in-law' } },
      { pattern: 'B.W', terms: { en: 'sister-in-law', 'en-IN': 'sister-in-law' } },
      { pattern: 'H', terms: { en: 'husband' } },
    ],
    fallback,
  };
  // her (female) is engaged to him; his mother hm; her brother bro is married to sil; his fiancée fi.
  const s = new TreeBuilder()
    .people('female', 'her', 'hm', 'sil', 'fi')
    .people('male', 'him', 'hf', 'bro', 'pa')
    .union('her', 'him', 'engagement')
    .marry('hf', 'hm')
    .child('him', ['hf', 'hm'])
    .marry('bro', 'sil', 'divorced')
    .union('bro', 'fi', 'engagement')
    .person('ma', 'female')
    .marry('pa', 'ma')
    .child('her', ['pa', 'ma'], 2)
    .child('bro', ['pa', 'ma'], 1)
    .build();

  it('ends the search: the path gets the composed description, not a later rule', () => {
    const r = computeKinship(s, 'her', 'hm', rules, 'en');
    expect(r).toMatchObject({ pathKey: 'H.M', term: null, source: 'fallback', label: "fiancé's mother", description: "fiancé's mother" });
    expect(r.review).toBeUndefined();
    expect(termForPath(r.path as KinPath, rules, 'en')).toBeNull();
    // Without the describe rule the in-law rule answers: that is what it prevents.
    expect(computeKinship(s, 'her', 'hm', { ...rules, rules: rules.rules.slice(1) }, 'en').label).toBe('mother-in-law');
  });

  it('a variant the rule has a term for gets the term; the others get the description', () => {
    expect(computeKinship(s, 'her', 'fi', rules, 'en-IN')).toMatchObject({ pathKey: 'eB.W', term: "brother's intended", source: 'rule' });
    expect(computeKinship(s, 'her', 'fi', rules, 'en')).toMatchObject({ pathKey: 'eB.W', term: null, source: 'fallback', label: "elder brother's fiancée" });
    // A married sister-in-law is not affected (the brother's divorced wife: B.W, any status).
    expect(computeKinship(s, 'her', 'sil', rules, 'en')).toMatchObject({ pathKey: 'eB.W', term: 'sister-in-law', source: 'rule' });
  });

  it('only rules stop: an override for the path still applies', () => {
    const r = computeKinship(s, 'her', 'hm', rules, 'en', { overrides: [{ scope: 'family', path: 'H.M', variant: 'en', term: 'Aai' }] });
    expect(r).toMatchObject({ term: 'Aai', source: 'override-family' });
  });

  it('a rule with describe false, or without it, falls through as before', () => {
    const through: KinshipRuleSet = { ...rules, rules: [{ pattern: 'Spo~engaged.*', describe: false, terms: { xx: 'x' } }, ...rules.rules.slice(1)] };
    expect(computeKinship(s, 'her', 'hm', through, 'en').label).toBe('mother-in-law');
  });

  it('alternatives use describe rules too', () => {
    const p = path([spouse('H', 'engagement', 'current'), lineal('M')]);
    expect(termForPath(p, rules, 'en')).toBeNull();
    expect(termForPath(path([spouse('H', 'marriage', 'current'), lineal('M')]), rules, 'en')?.term).toBe('mother-in-law');
  });

  it('checkRules: a describe rule needs no terms; describe must be a boolean', () => {
    expect(checkRules([{ pattern: 'Spo~engaged.*', describe: true, terms: {} }])).toEqual([]);
    expect(checkRules([{ pattern: 'F', terms: {} }])).toEqual(['rule 1: has no terms']);
    expect(checkRules([{ pattern: 'F', describe: false, terms: {} }])).toEqual(['rule 1: has no terms']);
    expect(checkRules([{ pattern: 'F', describe: 'yes' as unknown as boolean, terms: { en: 'x' } }])).toEqual(['rule 1: describe must be true or false']);
  });
});
