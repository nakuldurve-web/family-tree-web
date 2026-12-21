/**
 * Engagements (साखरपुडा / सगाई) in the India pack. A fiancé is not a husband: the pack names
 * the fiancé(e) (होणारा नवरा / होणारी बायको, मंगेतर, fiancé / fiancée), describes a broken
 * engagement (माजी होणारा नवरा, पूर्व मंगेतर, ex-fiancé) instead of calling it an ex-marriage,
 * and gives no in-law terms through an engagement: a fiancé's mother is described
 * (होणाऱ्या नवऱ्याची आई, मंगेतर की माँ, fiancé's mother), never सासू or mother-in-law.
 *
 * The family below is fictional.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGraph, type ParentLinkKind, type Sex, type UnionKind, type UnionStatus } from '@ft/core';
import { computeKinship, matchPattern, ruleMatches, termForPath, type KinPath, type KinStep, type KinshipResult, type KinshipRule, type StepCode } from '@ft/kinship';
import { INDIA_VARIANTS, examplePath, indiaPack, reviewRows, reviewTableMarkdown } from '../src/index';
import { FamilyBuilder } from './fixture';

const rules = indiaPack.kinship;
const VARIANTS = INDIA_VARIANTS;

/**
 * Neha (f, 1993) is engaged to Rohit (m, 1991).
 *   Neha's side:  Ramesh + Sunita → Kiran (1988), Neha (1993)
 *                 Kiran was engaged to Meera (broken off: ended), then got engaged to Pooja and married her
 *                 (the engagement was closed as ended); Meera's mother is Savita.
 *   Rohit's side: Mohan + Lata → Amol (1987), Rohit (1991), Gauri (1995)
 *                 Amol + Sneha: married, and their engagement was never closed (still recorded as current)
 *                 Gauri is engaged to Sam, whose sex is not recorded.
 */
function engagedFamily() {
  const b = new FamilyBuilder();
  b.person('ramesh', 'male', { born: [1960] })
    .person('sunita', 'female', { born: [1964] })
    .marry('ramesh', 'sunita')
    .person('kiran', 'male', { born: [1988] })
    .person('neha', 'female', { born: [1993] })
    .child('kiran', ['ramesh', 'sunita'])
    .child('neha', ['ramesh', 'sunita']);
  b.person('mohan', 'male', { born: [1962] })
    .person('lata', 'female', { born: [1966] })
    .marry('mohan', 'lata')
    .person('amol', 'male', { born: [1987] })
    .person('rohit', 'male', { born: [1991] })
    .person('gauri', 'female', { born: [1995] })
    .child('amol', ['mohan', 'lata'])
    .child('rohit', ['mohan', 'lata'])
    .child('gauri', ['mohan', 'lata']);
  b.marry('neha', 'rohit', { kind: 'engagement' });
  // Kiran: a broken engagement, then an engagement that ended in marriage.
  b.person('meera', 'female', { born: [1990] })
    .person('savita', 'female', { born: [1965] })
    .link('meera', 'savita')
    .marry('kiran', 'meera', { kind: 'engagement', status: 'ended' })
    .person('pooja', 'female', { born: [1990] })
    .marry('kiran', 'pooja', { kind: 'engagement', status: 'ended', id: 'u-kiran-pooja-engagement' })
    .marry('kiran', 'pooja');
  // Amol and Sneha married; their engagement is still recorded as current.
  b.person('sneha', 'female', { born: [1989] })
    .marry('amol', 'sneha', { kind: 'engagement', id: 'u-amol-sneha-engagement' })
    .marry('amol', 'sneha');
  b.person('sam', 'unknown').marry('gauri', 'sam', { kind: 'engagement' });
  return b.build();
}

const state = engagedFamily();
const graph = createGraph(state);
const kin = (viewer: string, target: string, variant: string): KinshipResult => computeKinship(state, viewer, target, rules, variant, { graph });

type Want = string | { d: string };

/** [viewer, target, path key, mr, hi, en-IN]; a string is a rule term, { d } the composed description. */
const GOLDEN: Array<[string, string, string, Want, Want, Want]> = [
  // ── The fiancé(e)
  ['neha', 'rohit', 'H', 'होणारा नवरा', 'मंगेतर', 'fiancé'],
  ['rohit', 'neha', 'W', 'होणारी बायको', 'मंगेतर', 'fiancée'],
  ['gauri', 'sam', 'Sp', 'होणारा जोडीदार', 'मंगेतर', 'fiancé(e)'],
  // ── The fiancé's family: described, not सासू / सासरे / दीर / नणंद / जाऊ
  ['neha', 'lata', 'H.M', { d: 'होणाऱ्या नवऱ्याची आई' }, { d: 'मंगेतर की माँ' }, { d: "fiancé's mother" }],
  ['neha', 'mohan', 'H.F', { d: 'होणाऱ्या नवऱ्याचे वडील' }, { d: 'मंगेतर का पिता' }, { d: "fiancé's father" }],
  ['neha', 'amol', 'H.eB', { d: 'होणाऱ्या नवऱ्याचा मोठा भाऊ' }, { d: 'मंगेतर का बड़ा भाई' }, { d: "fiancé's elder brother" }],
  ['neha', 'gauri', 'H.yZ', { d: 'होणाऱ्या नवऱ्याची धाकटी बहीण' }, { d: 'मंगेतर की छोटी बहन' }, { d: "fiancé's younger sister" }],
  ['neha', 'sneha', 'H.eB.W', { d: 'होणाऱ्या नवऱ्याच्या मोठ्या भावाची पत्नी' }, { d: 'मंगेतर के बड़े भाई की पत्नी' }, { d: "fiancé's elder brother's wife" }],
  ['rohit', 'kiran', 'W.eB', { d: 'होणाऱ्या बायकोचा मोठा भाऊ' }, { d: 'मंगेतर का बड़ा भाई' }, { d: "fiancée's elder brother" }],
  ['rohit', 'sunita', 'W.M', { d: 'होणाऱ्या बायकोची आई' }, { d: 'मंगेतर की माँ' }, { d: "fiancée's mother" }],
  // ── Someone's fiancé(e): described, not सून / बहू / जावई / दामाद / भावजय / मेहुणा / व्याही
  ['lata', 'neha', 'S.W', { d: 'मुलाची होणारी बायको' }, { d: 'बेटे की मंगेतर' }, { d: "son's fiancée" }],
  ['amol', 'neha', 'yB.W', { d: 'धाकट्या भावाची होणारी बायको' }, { d: 'छोटे भाई की मंगेतर' }, { d: "younger brother's fiancée" }],
  ['kiran', 'rohit', 'yZ.H', { d: 'धाकट्या बहिणीचा होणारा नवरा' }, { d: 'छोटी बहन का मंगेतर' }, { d: "younger sister's fiancé" }],
  ['ramesh', 'rohit', 'D.H', { d: 'मुलीचा होणारा नवरा' }, { d: 'बेटी का मंगेतर' }, { d: "daughter's fiancé" }],
  ['ramesh', 'mohan', 'D.H.F', { d: 'मुलीच्या होणाऱ्या नवऱ्याचे वडील' }, { d: 'बेटी के मंगेतर का पिता' }, { d: "daughter's fiancé's father" }],
  ['pooja', 'rohit', 'H.yZ.H', { d: 'पतीच्या धाकट्या बहिणीचा होणारा नवरा' }, { d: 'पति की छोटी बहन का मंगेतर' }, { d: "husband's younger sister's fiancé" }],
  // ── A broken engagement: described, not माजी पती / पूर्व पति / ex-husband
  ['meera', 'kiran', 'H', { d: 'माजी होणारा नवरा' }, { d: 'पूर्व मंगेतर' }, { d: 'ex-fiancé' }],
  ['kiran', 'meera', 'W', { d: 'माजी होणारी बायको' }, { d: 'पूर्व मंगेतर' }, { d: 'ex-fiancée' }],
  ['kiran', 'savita', 'W.M', { d: 'माजी होणाऱ्या बायकोची आई' }, { d: 'पूर्व मंगेतर की माँ' }, { d: "ex-fiancée's mother" }],
  ['pooja', 'meera', 'H.W', { d: 'पतीची माजी होणारी बायको' }, { d: 'पति की पूर्व मंगेतर' }, { d: "husband's ex-fiancée" }],
  // ── Engaged, then married: the marriage names them, whether or not the engagement was closed
  ['pooja', 'kiran', 'H', 'पती', 'पति', 'husband'],
  ['kiran', 'pooja', 'W', 'पत्नी', 'पत्नी', 'wife'],
  ['sneha', 'amol', 'H', 'पती', 'पति', 'husband'],
  ['rohit', 'sneha', 'eB.W', 'वहिनी', 'भाभी', "sister-in-law (brother's wife)"],
  // ── Blood relatives are unaffected
  ['neha', 'kiran', 'eB', 'दादा', 'भैया', 'elder brother'],
  ['rohit', 'lata', 'M', 'आई', 'माँ', 'mother'],
];

describe('golden kinship terms through engagements (fictional family)', () => {
  it('each pair appears once', () => {
    expect(new Set(GOLDEN.map(([v, t]) => `${v}>${t}`)).size).toBe(GOLDEN.length);
  });

  describe.each(VARIANTS)('variant %s', (variant) => {
    const column = VARIANTS.indexOf(variant) + 3;
    it.each(GOLDEN.map((row) => [row[0], row[1], row[2], row[column] as Want] as const))('%s → %s (%s)', (viewer, target, key, want) => {
      const r = kin(viewer, target, variant);
      expect(r.pathKey).toBe(key);
      if (typeof want === 'string') {
        expect({ label: r.label, term: r.term, source: r.source }).toEqual({ label: want, term: want, source: 'rule' });
      } else {
        expect({ label: r.label, term: r.term, source: r.source, description: r.description }).toEqual({ label: want.d, term: null, source: 'fallback', description: want.d });
      }
    });
  });

  it('the fiancé terms carry draft review metadata', () => {
    expect(kin('neha', 'rohit', 'mr').review).toMatchObject({ status: 'draft', confidence: { mr: 'medium', hi: 'high', 'en-IN': 'high' } });
  });
});

/**
 * A hand-built path: tokens "H~engaged" (an engagement, status current), "W~engaged~ended"
 * (an engagement with that status), "H~divorced" (a marriage with that status), "eB", "M".
 */
function path(key: string, viewerSex: Sex = 'unknown'): KinPath {
  const steps = key.split('.').map((token, i): KinStep => {
    const [word = '', ...quals] = token.split('~');
    const aged = /^([ey])(B|Z|Sb)$/.exec(word);
    const code = (aged ? aged[2] : word) as StepCode;
    const personId = `p${i}`;
    if (code === 'B' || code === 'Z' || code === 'Sb') return { code, age: aged ? (aged[1] as 'e' | 'y') : 'u', link: 'birth', personId };
    if (code === 'H' || code === 'W' || code === 'Sp') {
      const engaged = quals[0] === 'engaged';
      const status = (engaged ? quals[1] : quals[0]) ?? 'current';
      return { code, link: 'union', unionKind: engaged ? 'engagement' : 'marriage', unionStatus: status as UnionStatus, personId };
    }
    return { code, link: 'birth', personId };
  });
  return { viewerId: 'v', targetId: steps.at(-1)?.personId ?? 'v', viewerSex, targetSex: 'unknown', steps };
}
const term = (key: string, variant: string, viewerSex: Sex = 'unknown'): string | null => termForPath(path(key, viewerSex), rules, variant)?.term ?? null;

describe('terms on hand-built paths', () => {
  type Row = [key: string, mr: string | null, hi: string | null, en: string | null, viewerSex?: Sex];
  it.each<Row>([
    ['H~engaged', 'होणारा नवरा', 'मंगेतर', 'fiancé'],
    ['W~engaged', 'होणारी बायको', 'मंगेतर', 'fiancée'],
    ['Sp~engaged', 'होणारा जोडीदार', 'मंगेतर', 'fiancé(e)'],
    // An engagement whose status is unknown, separated, or ended by death is still an engagement.
    ['H~engaged~unknown', 'होणारा नवरा', 'मंगेतर', 'fiancé'],
    ['W~engaged~widowed', 'होणारी बायको', 'मंगेतर', 'fiancée'],
    ['H~engaged~separated', 'होणारा नवरा', 'मंगेतर', 'fiancé'],
    // A broken engagement, recorded as ended, annulled or (mistakenly) divorced: no term, the description.
    ['H~engaged~ended', null, null, null],
    ['W~engaged~annulled', null, null, null],
    ['Sp~engaged~divorced', null, null, null],
    // In-law and step terms do not apply through an engagement, at any position, for any viewer.
    ['H~engaged.M', null, null, null, 'female'],
    ['W~engaged.B', null, null, null, 'male'],
    ['H~engaged.yB', null, null, null, 'female'],
    ['H~engaged.S', null, null, null, 'female'],
    ['H~engaged.B.W', null, null, null, 'female'],
    ['W~engaged.Z.H', null, null, null, 'male'],
    ['H~engaged.B.S', null, null, null, 'female'],
    ['eB.W~engaged', null, null, null],
    ['Z.H~engaged', null, null, null, 'male'],
    ['S.W~engaged', null, null, null],
    ['D.H~engaged', null, null, null],
    ['F.W~engaged', null, null, null],
    ['M.H~engaged', null, null, null],
    ['F.B.W~engaged', null, null, null],
    ['M.Z.H~engaged', null, null, null],
    ['S.W~engaged.F', null, null, null],
    ['F.W~engaged.S', null, null, null],
    ['F.F.B.W~engaged', null, null, null],
    ['F.B.S.W~engaged', null, null, null],
    // Two spouse steps: the co-wife term needs two current marriages, not an engagement.
    ['H~engaged.W', null, null, null, 'female'],
    ['H.W~engaged', null, null, null, 'female'],
    ['H~engaged~ended.W~divorced', null, null, null],
    // Marriages keep their words.
    ['H', 'पती', 'पति', 'husband'],
    ['H~divorced', 'माजी पती', 'पूर्व पति', 'ex-husband'],
    ['H.M', 'सासू', 'सास', 'mother-in-law', 'female'],
    ['eB.W', 'वहिनी', 'भाभी', "sister-in-law (brother's wife)"],
    ['H~current.W~current', 'सवत', 'सौतन', 'co-wife', 'female'],
  ])('%s', (key, mr, hi, en, viewerSex) => {
    expect([term(key, 'mr', viewerSex), term(key, 'hi', viewerSex), term(key, 'en-IN', viewerSex)]).toEqual([mr, hi, en]);
  });
});

describe('no rule outside the engagement rules labels a path through an engagement', () => {
  const ENGAGED = /~engaged/;
  const STATUSES: Array<UnionStatus | undefined> = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown', undefined];
  const SPOUSE: ReadonlySet<StepCode> = new Set<StepCode>(['H', 'W', 'Sp']);

  /** The rule that answers a path for a variant, as termForPath decides it: the first match with a term, or a describe rule. */
  function answering(p: KinPath, variant: string): KinshipRule | undefined {
    for (const rule of rules.rules) {
      if (!ruleMatches(rule, p)) continue;
      if (Object.prototype.hasOwnProperty.call(rule.terms, variant) || rule.describe === true) return rule;
    }
    return undefined;
  }

  it('for every rule with a spouse step, its example with that step turned into an engagement (any status)', () => {
    let checked = 0;
    for (const rule of rules.rules) {
      if (ENGAGED.test(rule.pattern)) continue;
      const example = examplePath(rule);
      example.steps.forEach((step, i) => {
        if (!SPOUSE.has(step.code)) return;
        for (const status of STATUSES) {
          const steps = example.steps.map((s, k): KinStep => {
            if (k !== i) return s;
            const { unionStatus: _old, ...rest } = s;
            return { ...rest, unionKind: 'engagement', ...(status !== undefined ? { unionStatus: status } : {}) };
          });
          const p = { ...example, steps };
          for (const variant of VARIANTS) {
            const by = answering(p, variant);
            expect(by === undefined || ENGAGED.test(by.pattern), `${rule.pattern} step ${i + 1} ${String(status)} (${variant}) answered by ${by?.pattern}`).toBe(true);
            checked++;
          }
        }
      });
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('a one-step engagement is only ever a fiancé(e) word or a description', () => {
    const FIANCE = new Set(['होणारा नवरा', 'होणारी बायको', 'होणारा जोडीदार', 'मंगेतर', 'fiancé', 'fiancée', 'fiancé(e)']);
    for (const code of ['H', 'W', 'Sp'] as const) {
      for (const status of STATUSES) {
        for (const kind of ['engagement'] as UnionKind[]) {
          const p: KinPath = { viewerId: 'v', targetId: 't', viewerSex: 'female', targetSex: 'unknown', steps: [{ code, link: 'union', unionKind: kind, ...(status ? { unionStatus: status } : {}), personId: 't' }] };
          for (const variant of VARIANTS) {
            const t = termForPath(p, rules, variant)?.term ?? null;
            if (t !== null) expect(FIANCE.has(t), `${code} ${String(status)} ${variant}: ${t}`).toBe(true);
          }
        }
      }
    }
  });
});

describe('no in-law or marriage term through an engagement, on any path (property)', () => {
  const STATUS = fc.option(fc.constantFrom<UnionStatus>('current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'), { nil: undefined });
  const KIND = fc.option(fc.constantFrom<UnionKind>('marriage', 'partnership', 'engagement', 'unknown'), { nil: undefined });
  const LINK = fc.constantFrom<ParentLinkKind>('birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown');
  const step: fc.Arbitrary<KinStep> = fc.oneof(
    fc.record({ code: fc.constantFrom<StepCode>('F', 'M', 'P', 'S', 'D', 'C'), link: LINK }).map((s) => ({ ...s, personId: 'x' })),
    fc
      .record({ code: fc.constantFrom<StepCode>('B', 'Z', 'Sb'), age: fc.constantFrom('e' as const, 'y' as const, 'u' as const), link: LINK, half: fc.boolean() })
      .map((s) => ({ ...s, personId: 'x' })),
    fc.record({ code: fc.constantFrom<StepCode>('H', 'W', 'Sp'), kind: KIND, status: STATUS }).map(({ code, kind, status }): KinStep => ({
      code,
      link: 'union',
      personId: 'x',
      ...(kind !== undefined ? { unionKind: kind } : {}),
      ...(status !== undefined ? { unionStatus: status } : {}),
    })),
  );
  const randomPath = fc
    .record({
      steps: fc.array(step, { minLength: 1, maxLength: 5 }),
      viewerSex: fc.constantFrom<Sex>('male', 'female', 'unknown'),
      targetSex: fc.constantFrom<Sex>('male', 'female', 'unknown'),
    })
    .filter(({ steps }) => steps.some((s) => s.unionKind === 'engagement'))
    .map(({ steps, viewerSex, targetSex }): KinPath => ({ viewerId: 'v', targetId: 't', viewerSex, targetSex, steps }));
  /** A pack rule's own example path, with its spouse steps given random union kinds and statuses (at least one engagement). */
  const SPOUSE_RULES = rules.rules.filter((r) => !/~engaged/.test(r.pattern) && examplePath(r).steps.some((st) => st.link === 'union'));
  const fromRule = fc
    .record({
      rule: fc.constantFrom(...SPOUSE_RULES),
      unions: fc.array(fc.record({ kind: KIND, status: STATUS }), { minLength: 4, maxLength: 4 }),
      engaged: fc.nat(),
      viewerSex: fc.option(fc.constantFrom<Sex>('male', 'female', 'unknown'), { nil: undefined }),
    })
    .map(({ rule, unions, engaged, viewerSex }): KinPath => {
      const ex = examplePath(rule);
      const spouseAt = ex.steps.flatMap((st, i) => (st.link === 'union' ? [i] : []));
      const forced = spouseAt[engaged % spouseAt.length];
      const steps = ex.steps.map((st, i): KinStep => {
        if (st.link !== 'union') return st;
        const { unionKind: _k, unionStatus: _s, ...rest } = st;
        const u: { kind?: UnionKind | undefined; status?: UnionStatus | undefined } = unions[i] ?? {};
        const kind = i === forced ? 'engagement' : u.kind;
        return { ...rest, ...(kind !== undefined ? { unionKind: kind } : {}), ...(u.status !== undefined ? { unionStatus: u.status } : {}) };
      });
      return { ...ex, steps, ...(viewerSex !== undefined ? { viewerSex } : {}) };
    });
  const engagedPath = fc.oneof(randomPath, fromRule);
  const FIANCE = new Set(['होणारा नवरा', 'होणारी बायको', 'होणारा जोडीदार', 'मंगेतर', 'fiancé', 'fiancée', 'fiancé(e)']);

  it('a path that crosses an engagement gets a fiancé(e) word (one step) or the description, never a pack term', () => {
    fc.assert(
      fc.property(engagedPath, fc.constantFrom(...VARIANTS), (p, variant) => {
        const hit = termForPath(p, rules, variant);
        if (hit === null) return;
        expect(p.steps, `${variant}: ${hit.term}`).toHaveLength(1);
        expect(FIANCE.has(hit.term), `${variant}: ${hit.term}`).toBe(true);
        expect(p.steps[0]?.unionStatus === undefined || !['divorced', 'annulled', 'ended'].includes(p.steps[0].unionStatus)).toBe(true);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('the engagement rules', () => {
  const block = rules.rules.filter((r) => /~engaged/.test(r.pattern));

  it('come first, before every rule with a spouse step, and none is shadowed', () => {
    const firstOther = rules.rules.findIndex((r) => !/~engaged/.test(r.pattern));
    expect(firstOther).toBe(block.length);
    expect(block.map((r) => r.pattern)).toEqual([
      'Spo~engaged~former',
      'H~engaged',
      'W~engaged',
      'Sp~engaged',
      'Spo~engaged.*',
      '*.Spo~engaged',
      'Spo~engaged.*.*',
      '*.Spo~engaged.*',
      '*.*.Spo~engaged',
      '*.*.*.Spo~engaged',
    ]);
    // Each one is the first rule to match its own example.
    block.forEach((rule, i) => {
      const p = examplePath(rule);
      expect(rules.rules.findIndex((r) => ruleMatches(r, p)), rule.pattern).toBe(i);
    });
  });

  it('describe rules have no terms; all are drafts with a confidence for every variant and a note', () => {
    for (const rule of block) {
      if (rule.describe === true) expect(rule.terms, rule.pattern).toEqual({});
      else expect(Object.keys(rule.terms).sort(), rule.pattern).toEqual([...VARIANTS].sort());
      expect(rule.review?.status, rule.pattern).toBe('draft');
      expect(Object.keys(rule.review?.confidence ?? {}).sort(), rule.pattern).toEqual([...VARIANTS].sort());
      expect(rule.note, rule.pattern).toBeTruthy();
    }
  });

  it('examplePath gives qualified spouse steps the kind and status they ask for', () => {
    const ex = (pattern: string) => examplePath({ pattern, terms: { en: 'x' } }).steps;
    expect(ex('H~engaged')).toEqual([{ code: 'H', link: 'union', unionKind: 'engagement', personId: 'p1' }]);
    expect(ex('Spo~engaged~former')[0]).toMatchObject({ code: 'Sp', unionKind: 'engagement', unionStatus: 'ended' });
    expect(ex('W~former~engaged')[0]).toMatchObject({ code: 'W', unionKind: 'engagement', unionStatus: 'ended' });
    expect(ex('W~married~current')[0]).toMatchObject({ code: 'W', unionKind: 'marriage', unionStatus: 'current' });
    expect(ex('(H|W)~engaged~widowed')[0]).toMatchObject({ code: 'H', unionKind: 'engagement', unionStatus: 'widowed' });
    // "~former" alone stays a divorce.
    expect(ex('H~former')[0]).toMatchObject({ unionStatus: 'divorced' });
    expect(ex('H~former')[0]?.unionKind).toBeUndefined();
    for (const rule of block) expect(matchPattern(rule.pattern, examplePath(rule).steps), rule.pattern).toBe(true);
  });

  it('review rows show describe rules as descriptions, with their confidence', () => {
    const rows = reviewRows(indiaPack);
    const fianceMother = rows.find((r) => r.pattern === 'Spo~engaged.*');
    expect(fianceMother?.meaning).toBe("fiancé(e)'s parent [fiancé(e): engagement; parent: any one step]");
    expect(fianceMother?.cells['en-IN']).toEqual({ term: null, ruleIndex: fianceMother?.index, confidence: 'high', description: "fiancé(e)'s parent" });
    expect(fianceMother?.cells.mr).toMatchObject({ term: null, ruleIndex: fianceMother?.index, confidence: 'medium', description: 'होणाऱ्या जोडीदाराचे पालक' });
    const broken = rows.find((r) => r.pattern === 'Spo~engaged~former');
    expect(broken?.meaning).toBe('ex-fiancé(e) [broken engagement]');
    expect(broken?.cells.hi).toMatchObject({ term: null, description: 'पूर्व मंगेतर' });
    expect(rows.find((r) => r.pattern === 'H~engaged')?.meaning).toBe('fiancé [engagement]');
    const table = reviewTableMarkdown(indiaPack);
    expect(table).toContain("| `Spo~engaged.*` | fiancé(e)'s parent [fiancé(e): engagement; parent: any one step] | — *होणाऱ्या जोडीदाराचे पालक* | — *मंगेतर के माता/पिता* | — *fiancé(e)'s parent* | medium / medium / high |");
  });
});

describe('fallback words for engagements', () => {
  const { words } = indiaPack.kinship.fallback;
  it('every variant names a fiancé(e) and an ex-fiancé(e), with Marathi oblique forms', () => {
    expect(words.mr?.['H~engaged']).toEqual({ word: 'होणारा नवरा', oblique: 'होणाऱ्या नवऱ्या' });
    expect(words.mr?.['W~engaged']).toEqual({ word: 'होणारी बायको', oblique: 'होणाऱ्या बायको' });
    expect(words.mr?.['Sp~engaged']).toEqual({ word: 'होणारा जोडीदार', oblique: 'होणाऱ्या जोडीदारा', gender: 'm' });
    expect(words.mr?.['H~engaged~former']).toEqual({ word: 'माजी होणारा नवरा', oblique: 'माजी होणाऱ्या नवऱ्या' });
    expect(words.hi?.['H~engaged']).toBe('मंगेतर');
    expect(words.hi?.['W~engaged~former']).toBe('पूर्व मंगेतर');
    expect(words.hi?.['Sp~engaged']).toEqual({ word: 'मंगेतर', gender: 'm' });
    expect(words['en-IN']?.['H~engaged']).toBe('fiancé');
    expect(words['en-IN']?.['W~engaged']).toBe('fiancée');
    expect(words['en-IN']?.['Sp~engaged~former']).toBe('ex-fiancé(e)');
  });
});

describe('REVIEW.md', () => {
  it('explains the engagement decisions and asks about them', () => {
    const doc = readFileSync(fileURLToPath(new URL('../REVIEW.md', import.meta.url)), 'utf8');
    for (const topic of ['`~engaged`', '`~married`', '`H~engaged~former`', '`Spo~engaged.*`', '"describe"', 'होणारा नवरा', 'वाग्दत्त वर', 'मंगेतर', 'fiancé', 'ex-fiancé', '"H~engaged"']) {
      expect(doc, topic).toContain(topic);
    }
    // The old limitation is gone: descriptions now see engagements.
    expect(doc).not.toContain('**Descriptions do not see qualifiers.**');
  });
});
