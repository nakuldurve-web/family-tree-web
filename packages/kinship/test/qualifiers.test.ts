/**
 * Link-kind, half/full and marriage-status qualifiers in rule patterns ("F~step", "Sib~half", "H~former").
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { findPaths, type GraphPath, type ParentLinkKind, type UnionStatus } from '@ft/core';
import {
  checkPattern,
  checkRules,
  compareKinPaths,
  computeKinship,
  findKinPaths,
  matchPattern,
  normalizePath,
  pathKey,
  ruleMatches,
  termForPath,
  type KinPath,
  type KinStep,
  type KinshipRuleSet,
  type StepCode,
} from '../src/index';
import { RULES, TreeBuilder, bigFamily } from './fixtures';

const LINKS: ParentLinkKind[] = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'];
const STATUSES: UnionStatus[] = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'];

const lineal = (code: StepCode, link?: ParentLinkKind): KinStep => ({ code, personId: 'x', ...(link !== undefined ? { link } : {}) });
const sib = (code: StepCode, age: KinStep['age'] = 'u', half?: boolean): KinStep => ({ code, age, link: 'birth', personId: 'x', ...(half !== undefined ? { half } : {}) });
const spouse = (code: StepCode, unionStatus?: UnionStatus): KinStep => ({ code, link: 'union', personId: 'x', ...(unionStatus !== undefined ? { unionStatus } : {}) });

const path = (steps: KinStep[], viewerSex: KinPath['viewerSex'] = 'male'): KinPath => ({ viewerId: 'v', targetId: 't', viewerSex, targetSex: 'unknown', steps });

describe('link-kind qualifiers on parent and child steps', () => {
  it('restrict the step to one link kind', () => {
    expect(matchPattern('F~step', [lineal('F', 'step')])).toBe(true);
    expect(matchPattern('F~step', [lineal('F', 'birth')])).toBe(false);
    expect(matchPattern('F~step', [lineal('M', 'step')])).toBe(false);
    expect(matchPattern('M~adoptive', [lineal('M', 'adoptive')])).toBe(true);
    expect(matchPattern('M~adoptive', [lineal('M', 'foster')])).toBe(false);
    expect(matchPattern('S~dattak', [lineal('S', 'dattak')])).toBe(true);
    expect(matchPattern('D~foster', [lineal('D', 'foster')])).toBe(true);
    expect(matchPattern('C~birth', [lineal('C', 'birth')])).toBe(true);
    expect(matchPattern('C~birth', [lineal('C', 'adoptive')])).toBe(false);
    for (const link of LINKS) {
      for (const other of LINKS) expect(matchPattern(`P~${link}`, [lineal('P', other)]), `${link} vs ${other}`).toBe(link === other);
    }
  });

  it('treat a missing link as unknown (as normalisation does)', () => {
    expect(matchPattern('F~unknown', [lineal('F')])).toBe(true);
    expect(matchPattern('F~birth', [lineal('F')])).toBe(false);
    expect(matchPattern('F~step', [lineal('F')])).toBe(false);
  });

  it('"~nonbirth" is any kind except birth and unknown', () => {
    for (const link of LINKS) {
      const expected = link !== 'birth' && link !== 'unknown';
      expect(matchPattern('Par~nonbirth', [lineal('F', link)]), link).toBe(expected);
      expect(matchPattern('Ch~nonbirth', [lineal('D', link)]), link).toBe(expected);
    }
    expect(matchPattern('Par~nonbirth', [lineal('M')])).toBe(false);
    expect(matchPattern('Par~nonbirth', [lineal('S', 'step')])).toBe(false);
  });

  it('unqualified tokens still match every link kind', () => {
    for (const link of [...LINKS, undefined]) {
      expect(matchPattern('F', [lineal('F', link)])).toBe(true);
      expect(matchPattern('Par', [lineal('P', link)])).toBe(true);
      expect(matchPattern('*', [lineal('S', link)])).toBe(true);
    }
  });

  it('a qualifier after a group applies to every alternative', () => {
    expect(matchPattern('(F|M)~step', [lineal('F', 'step')])).toBe(true);
    expect(matchPattern('(F|M)~step', [lineal('M', 'step')])).toBe(true);
    expect(matchPattern('(F|M)~step', [lineal('M', 'birth')])).toBe(false);
    expect(matchPattern('(F|M)~step', [lineal('P', 'step')])).toBe(false);
    expect(matchPattern('(Par|Ch)~adoptive', [lineal('C', 'adoptive')])).toBe(true);
  });

  it('alternatives inside a group may carry their own qualifiers', () => {
    const p = '(F~step|M~adoptive)';
    expect(matchPattern(p, [lineal('F', 'step')])).toBe(true);
    expect(matchPattern(p, [lineal('M', 'adoptive')])).toBe(true);
    expect(matchPattern(p, [lineal('F', 'adoptive')])).toBe(false);
    expect(matchPattern(p, [lineal('M', 'step')])).toBe(false);
    expect(matchPattern('(F~step|M)', [lineal('M', 'birth')])).toBe(true);
  });

  it('qualify one position of a longer path', () => {
    expect(matchPattern('F~step.eB', [lineal('F', 'step'), sib('B', 'e')])).toBe(true);
    expect(matchPattern('F~step.eB', [lineal('F', 'birth'), sib('B', 'e')])).toBe(false);
    expect(matchPattern('F.S~adoptive', [lineal('F', 'birth'), lineal('S', 'adoptive')])).toBe(true);
  });

  it('allow whitespace around "~"', () => {
    expect(matchPattern(' F ~ step . ( B | Z ) ~ half ', [lineal('F', 'step'), sib('Z', 'y', true)])).toBe(true);
  });
});

describe('half / full qualifiers on sibling steps', () => {
  it('"~half" uses KinStep.half; "~full" is its complement', () => {
    expect(matchPattern('Sib~half', [sib('B', 'u', true)])).toBe(true);
    expect(matchPattern('Sib~half', [sib('B')])).toBe(false);
    expect(matchPattern('Sib~half', [sib('Z', 'u', false)])).toBe(false);
    expect(matchPattern('Sib~full', [sib('Sb')])).toBe(true);
    expect(matchPattern('Sib~full', [sib('Sb', 'u', false)])).toBe(true);
    expect(matchPattern('Sib~full', [sib('Sb', 'u', true)])).toBe(false);
    expect(matchPattern('Sib', [sib('B', 'e', true)])).toBe(true);
  });

  it('combine with age marks', () => {
    expect(matchPattern('eB~half', [sib('B', 'e', true)])).toBe(true);
    expect(matchPattern('eB~half', [sib('B', 'y', true)])).toBe(false);
    expect(matchPattern('eB~half', [sib('B', 'e')])).toBe(false);
    expect(matchPattern('F.eB~half', [lineal('F', 'birth'), sib('B', 'e', true)])).toBe(true);
    expect(matchPattern('eSib~full', [sib('Z', 'e')])).toBe(true);
    expect(matchPattern('(eB|yZ)~half', [sib('Z', 'y', true)])).toBe(true);
  });
});

describe('marriage-status qualifiers on spouse steps', () => {
  it('"~current", "~former" (divorced, annulled or ended) and "~widowed"', () => {
    const former = new Set<UnionStatus>(['divorced', 'annulled', 'ended']);
    for (const status of STATUSES) {
      expect(matchPattern('H~current', [spouse('H', status)]), status).toBe(status === 'current');
      expect(matchPattern('H~former', [spouse('H', status)]), status).toBe(former.has(status));
      expect(matchPattern('W~widowed', [spouse('W', status)]), status).toBe(status === 'widowed');
      expect(matchPattern('Spo~former', [spouse('Sp', status)]), status).toBe(former.has(status));
      expect(matchPattern('H', [spouse('H', status)]), status).toBe(true);
    }
  });

  it('a spouse step without a recorded status matches only unqualified tokens', () => {
    for (const q of ['current', 'former', 'widowed']) expect(matchPattern(`Sp~${q}`, [spouse('Sp')])).toBe(false);
    expect(matchPattern('Sp', [spouse('Sp')])).toBe(true);
  });

  it('qualify spouse steps anywhere in the path', () => {
    expect(matchPattern('F.W~former', [lineal('F', 'birth'), spouse('W', 'divorced')])).toBe(true);
    expect(matchPattern('F.W~current', [lineal('F', 'birth'), spouse('W', 'divorced')])).toBe(false);
    expect(matchPattern('(H|W)~current.F', [spouse('W', 'current'), lineal('F', 'birth')])).toBe(true);
  });
});

describe('checkPattern validates qualifiers', () => {
  it('accepts valid qualified patterns', () => {
    for (const p of [
      'F~step',
      'M~adoptive',
      '(F|M)~step',
      'Par~nonbirth',
      'Ch~dattak',
      'P~unknown',
      'S~birth',
      'D~foster',
      'Sib~half',
      'F.eB~half',
      'eSib~full',
      'H~former',
      'W~widowed',
      'Sp~current',
      'Spo~former',
      '(F~step|M~adoptive).Sib~half.Ch',
      '(eB|yZ)~full',
      '(Par|Ch)~nonbirth',
    ]) {
      expect(checkPattern(p), p).toBeNull();
    }
  });

  const cases: Array<[string, RegExp]> = [
    ['F~foo', /unknown qualifier "~foo" at position 2 \(parent, child and sibling steps: birth adoptive step foster dattak unknown nonbirth; sibling steps: half full; spouse steps: current former widowed engaged married\)/],
    ['F~Step', /unknown qualifier "~Step"/],
    ['F~', /missing qualifier after "~" at position 2/],
    ['F~.M', /missing qualifier after "~" at position 2/],
    ['(F|M)~', /missing qualifier after "~" at position 6/],
    // Link kinds apply to sibling steps too ("B~step", see review-gaps.test.ts), never to spouse steps.
    ['Spo~step', /qualifier "~step" at position 4 applies only to parent, child and sibling steps \(F M P S D C B Z Sb, Par, Ch, Sib\), not "Spo"/],
    ['W~nonbirth', /qualifier "~nonbirth" at position 2 applies only to parent, child and sibling steps/],
    ['F~half', /qualifier "~half" at position 2 applies only to sibling steps \(B Z Sb, Sib\), not "F"/],
    ['H~full', /applies only to sibling steps/],
    ['Sib~former', /qualifier "~former" at position 4 applies only to spouse steps \(H W Sp, Spo\), not "Sib"/],
    ['F~current', /applies only to spouse steps/],
    ['H~adoptive', /applies only to parent, child and sibling steps .*not "H"/],
    ['(F|H)~step', /qualifier "~step" at position 6 applies only to parent, child and sibling steps .*not "H"/],
    ['(F|eB)~half', /qualifier "~half" at position 7 applies only to sibling steps .*not "F"/],
    ['*~step', /qualifiers cannot be used on "\*" \(position 2\)/],
    ['F~step~birth', /only one qualifier per step \(position 7\)/],
    ['(F|M)~step~birth', /only one qualifier per step/],
    ['~step', /"~" at position 1 must follow a step/],
    ['F.~step', /"~" at position 3 must follow a step/],
    ['(~step|F)', /"~" at position 2 must follow a step/],
    ['(F~step|M)~adoptive', /qualifier both inside and after the group/],
    ['F~step M', /missing "\." before position 8/],
  ];
  it.each(cases)('rejects %j with a readable message', (pattern, re) => {
    const err = checkPattern(pattern);
    expect(err).not.toBeNull();
    expect(err).toMatch(re);
    expect(err).toContain(`invalid pattern "${pattern}"`);
  });

  it('checkRules reports qualifier problems with the rule number', () => {
    expect(checkRules([{ pattern: 'F~step', terms: { en: 'stepfather' } }])).toEqual([]);
    const problems = checkRules([
      { pattern: 'H~step', terms: { en: 'x' } },
      { pattern: 'H~ex', terms: { en: 'x' } },
    ]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^rule 1: invalid pattern "H~step": qualifier "~step"/);
    expect(problems[1]).toMatch(/^rule 2: invalid pattern "H~ex": unknown qualifier "~ex"/);
  });

  it('ruleMatches never matches a rule with an invalid qualifier', () => {
    expect(ruleMatches({ pattern: 'B~former', terms: { en: 'x' } }, path([sib('B')]))).toBe(false);
  });
});

describe('qualifiers against normalised paths', () => {
  /**
   * "me" (male): birth father dad, stepfather sdad (married to mum), adoptive mother amum.
   * dad + mum → me, kid; dad + other (divorced) → half; sdad + mum (current); gran widowed by gramps.
   */
  const s = new TreeBuilder()
    .people('male', 'me', 'dad', 'sdad', 'kid', 'gramps')
    .people('female', 'mum', 'amum', 'other', 'half', 'gran')
    .child('me', ['dad', 'mum'], 2)
    .child('kid', ['dad', 'mum'], 1)
    .child('half', ['dad', 'other'], 3)
    .link('me', 'sdad', 'step')
    .link('me', 'amum', 'adoptive')
    .marry('dad', 'other', 'divorced')
    .marry('sdad', 'mum')
    .marry('gramps', 'gran', 'widowed')
    .child('dad', ['gramps', 'gran'])
    .build();

  const rules: KinshipRuleSet = {
    rules: [
      { pattern: 'F~step', terms: { en: 'stepfather' } },
      { pattern: 'Par~nonbirth', terms: { en: 'other parent' } },
      { pattern: 'F', terms: { en: 'father' } },
      { pattern: 'M', terms: { en: 'mother' } },
      { pattern: 'Sib~half', terms: { en: 'half-sibling' } },
      { pattern: 'Sib~full', terms: { en: 'full sibling' } },
      { pattern: 'H~former', terms: { en: 'ex-husband' } },
      { pattern: 'W~former', terms: { en: 'ex-wife' } },
      { pattern: 'H~widowed', terms: { en: 'late husband' } },
      { pattern: 'W~widowed', terms: { en: 'widow' } },
      { pattern: 'H~current', terms: { en: 'husband' } },
      { pattern: 'H', terms: { en: 'partner' } },
    ],
    fallback: RULES.fallback,
  };
  const label = (viewer: string, target: string): string => computeKinship(s, viewer, target, rules, 'en').label;

  it('spouse steps carry the union status, and the path key stays unqualified', () => {
    const [toEx] = findPaths(s, 'other', 'dad');
    const k = normalizePath(s, toEx as GraphPath);
    expect(k.steps).toEqual([{ code: 'H', link: 'union', unionStatus: 'divorced', unionKind: 'marriage', personId: 'dad' }]);
    expect(pathKey(k)).toBe('H');
    const cur = normalizePath(s, findPaths(s, 'mum', 'sdad')[0] as GraphPath);
    expect(cur.steps[0]?.unionStatus).toBe('current');
  });

  it('a spouse step with no or an unknown union id has no status', () => {
    expect(normalizePath(s, { from: 'mum', to: 'sdad', steps: [{ kind: 'spouse', personId: 'sdad' }] }).steps[0]).toEqual({ code: 'H', link: 'union', personId: 'sdad' });
    expect(normalizePath(s, { from: 'mum', to: 'sdad', steps: [{ kind: 'spouse', personId: 'sdad', unionId: 'nope' }] }).steps[0]?.unionStatus).toBeUndefined();
    expect(normalizePath(s, { from: 'mum', to: 'sdad', steps: [{ kind: 'spouse', personId: 'sdad', unionId: 'constructor' }] }).steps[0]?.unionStatus).toBeUndefined();
  });

  it('labels by link kind, half/full and marriage status, first match wins', () => {
    expect(label('me', 'sdad')).toBe('stepfather');
    expect(label('me', 'amum')).toBe('other parent');
    expect(label('me', 'dad')).toBe('father');
    expect(label('me', 'mum')).toBe('mother');
    expect(label('me', 'half')).toBe('half-sibling');
    expect(label('me', 'kid')).toBe('full sibling');
    expect(label('other', 'dad')).toBe('ex-husband');
    expect(label('dad', 'other')).toBe('ex-wife');
    expect(label('gran', 'gramps')).toBe('late husband');
    expect(label('gramps', 'gran')).toBe('widow');
    expect(label('mum', 'sdad')).toBe('husband');
  });

  it('the path key, and so the override, ignores the qualifier', () => {
    const r = computeKinship(s, 'me', 'sdad', rules, 'en', { overrides: [{ scope: 'family', path: 'F', variant: 'en', term: 'Papa' }] });
    expect(r).toMatchObject({ pathKey: 'F', term: 'Papa', source: 'override-family' });
    const ex = computeKinship(s, 'other', 'dad', rules, 'en', { overrides: [{ scope: 'user', path: 'H', variant: 'en', term: 'Him' }] });
    expect(ex).toMatchObject({ pathKey: 'H', term: 'Him', source: 'override-user' });
  });

  it('an unqualified rule placed first shadows the qualified one', () => {
    const shadowed: KinshipRuleSet = { rules: [{ pattern: 'F', terms: { en: 'father' } }, { pattern: 'F~step', terms: { en: 'stepfather' } }], fallback: RULES.fallback };
    expect(computeKinship(s, 'me', 'sdad', shadowed, 'en').label).toBe('father');
  });

  it('the half-sibling flag and qualifiers agree in the big fixture', () => {
    const big = bigFamily();
    const hit = (target: string): string | undefined => termForPath(findKinPaths(big, 'me', target)[0] as KinPath, rules, 'en')?.term;
    expect(hit('half')).toBe('half-sibling');
    expect(hit('sis')).toBe('full sibling');
    expect(hit('ex')).toBeUndefined();
  });
});

describe('ranking prefers a current union for the same path key', () => {
  it('a couple married twice is labelled by the current marriage', () => {
    // u-a1 (divorced) sorts before u-b2 (current), so core lists the divorced union first.
    const s = new TreeBuilder()
      .people('male', 'him')
      .people('female', 'her')
      .marry('him', 'her', 'divorced', 'u-a1')
      .marry('him', 'her', 'current', 'u-b2')
      .build();
    const paths = findKinPaths(s, 'her', 'him');
    expect(paths.map(pathKey)).toEqual(['H']);
    expect(paths[0]?.steps[0]?.unionStatus).toBe('current');
    const rules: KinshipRuleSet = { rules: [{ pattern: 'H~former', terms: { en: 'ex-husband' } }, { pattern: 'H', terms: { en: 'husband' } }], fallback: RULES.fallback };
    expect(computeKinship(s, 'her', 'him', rules, 'en').label).toBe('husband');
  });

  it('compareKinPaths breaks a same-key tie by union status, after everything else', () => {
    const p = (status: UnionStatus | undefined): KinPath => path([lineal('F', 'birth'), spouse('W', status)]);
    expect(compareKinPaths(p('current'), p('divorced'))).toBeLessThan(0);
    expect(compareKinPaths(p('widowed'), p('current'))).toBeGreaterThan(0);
    // A current union also ranks before one without a recorded status (see review-gaps.test.ts).
    expect(compareKinPaths(p(undefined), p('current'))).toBeGreaterThan(0);
    expect(compareKinPaths(p('current'), p('current'))).toBe(0);
    // The key still decides between different keys.
    expect(compareKinPaths(path([lineal('F', 'birth'), spouse('W', 'divorced')]), path([lineal('M', 'birth'), spouse('H', 'current')]))).toBeLessThan(0);
  });
});

describe('properties of qualifiers', () => {
  const PARENT_CHILD: StepCode[] = ['F', 'M', 'P', 'S', 'D', 'C'];
  const SIBS: StepCode[] = ['B', 'Z', 'Sb'];
  const SPOUSES: StepCode[] = ['H', 'W', 'Sp'];
  const FORMER = new Set<UnionStatus>(['divorced', 'annulled', 'ended']);

  const stepArb: fc.Arbitrary<KinStep> = fc.oneof(
    fc.record({ code: fc.constantFrom(...PARENT_CHILD), link: fc.option(fc.constantFrom(...LINKS), { nil: undefined }) }).map(({ code, link }) => lineal(code, link)),
    fc
      .record({
        code: fc.constantFrom(...SIBS),
        age: fc.constantFrom<'e' | 'y' | 'u'>('e', 'y', 'u'),
        half: fc.option(fc.boolean(), { nil: undefined }),
        link: fc.option(fc.constantFrom(...LINKS), { nil: undefined }),
      })
      .map(({ code, age, half, link }): KinStep => {
        const { link: _birth, ...rest } = sib(code, age, half);
        return link === undefined ? rest : { ...rest, link };
      }),
    fc.record({ code: fc.constantFrom(...SPOUSES), status: fc.option(fc.constantFrom(...STATUSES), { nil: undefined }) }).map(({ code, status }) => spouse(code, status)),
  );

  /** Every qualifier that a step satisfies, by the documented definitions. */
  function satisfied(s: KinStep): string[] {
    if (PARENT_CHILD.includes(s.code)) {
      const link = s.link ?? 'unknown';
      return [link, ...(link !== 'birth' && link !== 'unknown' ? ['nonbirth'] : [])];
    }
    if (SIBS.includes(s.code)) {
      const link = s.link ?? 'unknown';
      const nonbirth = link !== 'birth' && link !== 'unknown';
      return [link, ...(nonbirth ? ['nonbirth'] : []), s.half === true ? 'half' : nonbirth ? 'not full' : 'full'];
    }
    const st = s.unionStatus;
    return st === 'current' ? ['current'] : st === 'widowed' ? ['widowed'] : st !== undefined && FORMER.has(st) ? ['former'] : [];
  }
  const ALL_FOR = (s: KinStep): string[] =>
    PARENT_CHILD.includes(s.code) ? [...LINKS, 'nonbirth'] : SIBS.includes(s.code) ? [...LINKS, 'nonbirth', 'half', 'full'] : ['current', 'former', 'widowed'];

  it('a qualified key matches exactly when the step satisfies the qualifier', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 6 }), fc.nat(), fc.nat(), (steps, at, pick) => {
        const i = at % steps.length;
        const target = steps[i] as KinStep;
        const quals = ALL_FOR(target);
        const q = quals[pick % quals.length] as string;
        const tokens = steps.map((s, k) => (k === i ? `${pathKey([s])}~${q}` : pathKey([s])));
        const pattern = tokens.join('.');
        expect(checkPattern(pattern)).toBeNull();
        expect(matchPattern(pattern, steps)).toBe(satisfied(target).includes(q));
        // The unqualified key always matches, so qualifiers only ever narrow.
        expect(matchPattern(pathKey(steps), steps)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('checkPattern never throws and agrees with matchPattern on qualifier soup', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('F', 'B', 'H', 'Sib', 'Par', 'e', '.', '(', ')', '|', '*', ' ', '~', 'step', 'half', 'former', 'nonbirth', 'x'), { maxLength: 10 }).map((a) => a.join('')),
        (p) => {
          const err = checkPattern(p);
          if (err === null) expect(() => matchPattern(p, [])).not.toThrow();
          else {
            expect(typeof err).toBe('string');
            expect(() => matchPattern(p, [])).toThrow();
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
