/**
 * Terms that depend on how a relative is linked: step and foster links,
 * adoptive and dattak parents, half-siblings, and the status of a marriage
 * (current, former, ended by death). Paths are built by hand, written as rule
 * patterns: "F~step.eB" is a step-linked father's elder brother, "H~former.S"
 * an ex-husband's son. The fixture-family view of the same terms is in
 * golden.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ParentLinkKind, Sex, UnionStatus } from '@ft/core';
import { computeKinship, termForPath, type AgeMark, type KinPath, type KinStep, type StepCode } from '@ft/kinship';
import { INDIA_VARIANTS, indiaPack } from '../src/index';
import { FamilyBuilder } from './fixture';

const rules = indiaPack.kinship;

const SIBLINGS: ReadonlySet<string> = new Set(['B', 'Z', 'Sb']);
const SPOUSES: ReadonlySet<string> = new Set(['H', 'W', 'Sp']);
const LINKS: ReadonlySet<string> = new Set<ParentLinkKind>(['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown']);
const STATUSES: ReadonlySet<string> = new Set<UnionStatus>(['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown']);

/**
 * A concrete path: "F~step", "eB~half", "eB~step" (a sibling through a step link),
 * "H~divorced" (any union status, not just the qualifier names), "S~dattak".
 * Unqualified parent/child steps are birth links, unqualified spouse steps have no
 * recorded status, unqualified siblings are full birth siblings.
 */
function path(key: string, viewerSex: Sex = 'unknown'): KinPath {
  const steps = key.split('.').map((token, i): KinStep => {
    const [word = '', qual] = token.split('~');
    const aged = /^([ey])(B|Z|Sb)$/.exec(word);
    const code = (aged ? aged[2] : word) as StepCode;
    const personId = `p${i}`;
    if (SIBLINGS.has(code)) {
      const step: KinStep = { code, age: (aged?.[1] ?? 'u') as AgeMark, link: 'birth', personId };
      if (qual === 'half') step.half = true;
      else if (qual !== undefined && LINKS.has(qual)) step.link = qual as ParentLinkKind;
      else if (qual !== undefined) throw new Error(`bad sibling qualifier ${token}`);
      return step;
    }
    if (SPOUSES.has(code)) {
      const step: KinStep = { code, link: 'union', personId };
      if (qual !== undefined) {
        if (!STATUSES.has(qual)) throw new Error(`bad union status ${token}`);
        step.unionStatus = qual as UnionStatus;
      }
      return step;
    }
    if (qual !== undefined && !LINKS.has(qual)) throw new Error(`bad link kind ${token}`);
    return { code, link: (qual ?? 'birth') as ParentLinkKind, personId };
  });
  return { viewerId: 'v', targetId: steps.at(-1)?.personId ?? 'v', viewerSex, targetSex: 'unknown', steps };
}

const term = (key: string, variant: string, viewerSex: Sex = 'unknown'): string | null => termForPath(path(key, viewerSex), rules, variant)?.term ?? null;

type Row = [key: string, mr: string | null, hi: string | null, en: string | null, viewerSex?: Sex];

const check = (rows: Row[]) =>
  it.each(rows)('%s', (key, mr, hi, en, viewerSex) => {
    expect([term(key, 'mr', viewerSex), term(key, 'hi', viewerSex), term(key, 'en-IN', viewerSex)]).toEqual([mr, hi, en]);
  });

describe('step links (सावत्र / सौतेला / step-)', () => {
  check([
    ['F~step', 'सावत्र वडील', 'सौतेले पिता', 'stepfather'],
    ['M~step', 'सावत्र आई', 'सौतेली माँ', 'stepmother'],
    ['P~step', 'सावत्र पालक', 'सौतेले माता/पिता', 'step-parent'],
    ['S~step', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
    ['D~step', 'सावत्र मुलगी', 'सौतेली बेटी', 'stepdaughter'],
    ['C~step', 'सावत्र अपत्य', 'सौतेली संतान', 'stepchild'],
    // Recorded as the parent's spouse instead of by a link: the same words.
    ['F.W~current', 'सावत्र आई', 'सौतेली माँ', 'stepmother'],
    ['M.H', 'सावत्र वडील', 'सौतेले पिता', 'stepfather'],
    ['W.S', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
    // Only the step itself is qualified: a stepfather's brother is still काका, a brother's stepson still पुतण्या.
    ['F~step.B', 'काका', 'ताऊ/चाचा', "uncle (father's brother)"],
    ['B.S~step', 'पुतण्या', 'भतीजा', "nephew (brother's son)", 'male'],
  ]);
});

describe('adoptive and dattak parents are simply the parents', () => {
  // A dattak son is his adoptive father's son in law and in the family: no qualifier in the term.
  check([
    ['F~dattak', 'बाबा', 'पिताजी', 'father'],
    ['M~dattak', 'आई', 'माँ', 'mother'],
    ['F~adoptive', 'बाबा', 'पिताजी', 'father'],
    ['M~adoptive', 'आई', 'माँ', 'mother'],
    ['S~dattak', 'मुलगा', 'बेटा', 'son'],
    ['D~adoptive', 'मुलगी', 'बेटी', 'daughter'],
    ['F~dattak.eB', 'काका', 'ताऊ', "uncle (father's elder brother)"],
    // A birth father whose link kind was not recorded.
    ['F~unknown', 'बाबा', 'पिताजी', 'father'],
  ]);
});

describe('foster links', () => {
  // Indian English says "foster"; Marathi and Hindi keep the family words (see REVIEW.md).
  check([
    ['F~foster', 'बाबा', 'पिताजी', 'foster father'],
    ['M~foster', 'आई', 'माँ', 'foster mother'],
    ['P~foster', null, null, 'foster parent'],
    ['S~foster', 'मुलगा', 'बेटा', 'foster son'],
    ['D~foster', 'मुलगी', 'बेटी', 'foster daughter'],
    ['C~foster', 'अपत्य', 'संतान', 'foster child'],
  ]);
});

describe('half-siblings', () => {
  check([
    ['B~half', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
    ['eB~half', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
    ['yB~half', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
    ['Z~half', 'सावत्र बहीण', 'सौतेली बहन', 'half-sister'],
    ['eZ~half', 'सावत्र बहीण', 'सौतेली बहन', 'half-sister'],
    ['Sb~half', 'सावत्र भावंड', 'सौतेले भाई/बहन', 'half-sibling'],
    // Full siblings keep their words; a half-brother's wife and children are named as a brother's.
    ['eB', 'दादा', 'भैया', 'elder brother'],
    ['eB~half.W', 'वहिनी', 'भाभी', "sister-in-law (brother's wife)"],
    ['yB~half.S', 'पुतण्या', 'भतीजा', "nephew (brother's son)", 'male'],
  ]);
});

describe('step-siblings recorded through a step link', () => {
  // Same words as a step-sibling reached through the parents' marriage (Par.Spo.S), whatever the age.
  check([
    ['B~step', 'सावत्र भाऊ', 'सौतेला भाई', 'stepbrother'],
    ['eB~step', 'सावत्र भाऊ', 'सौतेला भाई', 'stepbrother'],
    ['yB~step', 'सावत्र भाऊ', 'सौतेला भाई', 'stepbrother'],
    ['Z~step', 'सावत्र बहीण', 'सौतेली बहन', 'stepsister'],
    ['eZ~step', 'सावत्र बहीण', 'सौतेली बहन', 'stepsister'],
    ['Sb~step', 'सावत्र भावंड', 'सौतेले भाई/बहन', 'stepsibling'],
    ['F.W.S', 'सावत्र भाऊ', 'सौतेला भाई', 'stepbrother'],
    // Foster siblings: Indian English says foster brother; Marathi and Hindi keep the family words.
    ['eB~foster', 'दादा', 'भैया', 'foster brother'],
    ['Z~foster', 'बहीण', 'बहन', 'foster sister'],
    ['Sb~foster', 'भावंड', null, 'foster sibling'],
    // Adopted and dattak siblings are simply siblings.
    ['eB~adoptive', 'दादा', 'भैया', 'elder brother'],
    ['yZ~dattak', 'धाकटी बहीण', 'छोटी बहन', 'younger sister'],
    // Relatives through a step-sibling keep their words.
    ['eB~step.W', 'वहिनी', 'भाभी', "sister-in-law (brother's wife)"],
  ]);

  it('in a tree: a step-parent\'s own child and the step-linked child name each other as step-siblings', () => {
    // Kiran (b. 2004) is Mohan's daughter by his first, divorced wife Lata. Mohan married Sunita,
    // whose son Tejas (b. 2010, by the late Ashok) is linked to Mohan by a step link; Mohan and
    // Sunita's daughter Nisha (b. 2016) is a half-sister to both.
    const s = new FamilyBuilder()
      .people('male', 'mohan', 'ashok')
      .people('female', 'lata', 'sunita')
      .person('kiran', 'female', { born: [2004] })
      .person('tejas', 'male', { born: [2010] })
      .person('nisha', 'female', { born: [2016] })
      .marry('mohan', 'lata', { status: 'divorced' })
      .marry('ashok', 'sunita', { status: 'widowed' })
      .marry('mohan', 'sunita')
      .child('kiran', ['mohan', 'lata'])
      .child('tejas', ['ashok', 'sunita'])
      .link('tejas', 'mohan', 'step')
      .child('nisha', ['mohan', 'sunita'])
      .build();
    const label = (a: string, b: string, v: string): string => computeKinship(s, a, b, rules, v).label;
    expect(INDIA_VARIANTS.map((v) => label('kiran', 'tejas', v))).toEqual(['सावत्र भाऊ', 'सौतेला भाई', 'stepbrother']);
    expect(INDIA_VARIANTS.map((v) => label('tejas', 'kiran', v))).toEqual(['सावत्र बहीण', 'सौतेली बहन', 'stepsister']);
    expect(INDIA_VARIANTS.map((v) => label('kiran', 'nisha', v))).toEqual(['सावत्र बहीण', 'सौतेली बहन', 'half-sister']);
    expect(INDIA_VARIANTS.map((v) => label('nisha', 'tejas', v))).toEqual(['सावत्र भाऊ', 'सौतेला भाई', 'half-brother']);
  });
});

describe('former marriages (divorced, annulled or ended)', () => {
  const FORMER: UnionStatus[] = ['divorced', 'annulled', 'ended'];

  it.each(FORMER)('an ex-spouse is not a husband or wife (%s)', (status) => {
    for (const variant of INDIA_VARIANTS) {
      expect(term(`H~${status}`, variant)).not.toBe(term('H', variant));
      expect(term(`W~${status}`, variant)).not.toBe(term('W', variant));
    }
  });

  check([
    ['H~divorced', 'माजी पती', 'पूर्व पति', 'ex-husband'],
    ['W~divorced', 'माजी पत्नी', 'पूर्व पत्नी', 'ex-wife'],
    ['Sp~annulled', 'माजी जोडीदार', 'पूर्व जीवनसाथी', 'ex-spouse'],
    // The ex-spouse's children by someone else are not stepchildren.
    ['H~divorced.S', 'माजी पतीचा मुलगा', 'पूर्व पति का बेटा', "ex-husband's son"],
    ['H~divorced.D', 'माजी पतीची मुलगी', 'पूर्व पति की बेटी', "ex-husband's daughter"],
    ['W~divorced.S', 'माजी पत्नीचा मुलगा', 'पूर्व पत्नी का बेटा', "ex-wife's son"],
    ['W~ended.D', 'माजी पत्नीची मुलगी', 'पूर्व पत्नी की बेटी', "ex-wife's daughter"],
    ['Sp~divorced.S', 'माजी जोडीदाराचा मुलगा', 'पूर्व जीवनसाथी का बेटा', "ex-spouse's son"],
    ['Sp~divorced.D', 'माजी जोडीदाराची मुलगी', 'पूर्व जीवनसाथी की बेटी', "ex-spouse's daughter"],
    // A parent's ex-spouse is not a step-parent, and that ex-spouse's children are not step-siblings.
    ['F.W~divorced', 'वडिलांची माजी पत्नी', 'पिता की पूर्व पत्नी', "father's ex-wife"],
    ['M.H~divorced', 'आईचा माजी पती', 'माँ का पूर्व पति', "mother's ex-husband"],
    ['F.W~divorced.S', 'वडिलांच्या माजी पत्नीचा मुलगा', 'पिता की पूर्व पत्नी का बेटा', "father's ex-wife's son"],
    ['F.W~divorced.D', 'वडिलांच्या माजी पत्नीची मुलगी', 'पिता की पूर्व पत्नी की बेटी', "father's ex-wife's daughter"],
    ['M.H~divorced.S', 'आईच्या माजी पतीचा मुलगा', 'माँ के पूर्व पति का बेटा', "mother's ex-husband's son"],
    ['M.H~divorced.D', 'आईच्या माजी पतीची मुलगी', 'माँ के पूर्व पति की बेटी', "mother's ex-husband's daughter"],
    // A spouse's other spouse across a divorce.
    ['H~divorced.W~current', 'माजी पतीची पत्नी', 'पूर्व पति की पत्नी', "ex-husband's wife"],
    ['H~current.W~divorced', 'पतीची माजी पत्नी', 'पति की पूर्व पत्नी', "husband's ex-wife"],
    ['W~divorced.H~current', 'माजी पत्नीचा पती', 'पूर्व पत्नी का पति', "ex-wife's husband"],
    ['W~current.H~divorced', 'पत्नीचा माजी पती', 'पत्नी का पूर्व पति', "wife's ex-husband"],
    // Both marriages ended: the ex-husband's ex-wife, not his wife.
    ['H~divorced.W~divorced', 'माजी पतीची माजी पत्नी', 'पूर्व पति की पूर्व पत्नी', "ex-husband's ex-wife"],
    ['H~annulled.W~ended', 'माजी पतीची माजी पत्नी', 'पूर्व पति की पूर्व पत्नी', "ex-husband's ex-wife"],
    ['W~divorced.H~divorced', 'माजी पत्नीचा माजी पती', 'पूर्व पत्नी का पूर्व पति', "ex-wife's ex-husband"],
    // In-laws through an ex-spouse keep their words (see REVIEW.md); a separated couple is still married.
    ['H~divorced.F', 'सासरे', 'ससुर', 'father-in-law'],
    ['H~separated', 'पती', 'पति', 'husband'],
    ['H~separated.S', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
  ]);
});

describe('marriages ended by death keep their words', () => {
  check([
    ['H~widowed', 'पती', 'पति', 'husband'],
    ['W~widowed', 'पत्नी', 'पत्नी', 'wife'],
    ['H~widowed.S', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
    ['H~widowed.eB', 'दीर', 'जेठ', 'brother-in-law', 'female'],
    ['F.W~widowed', 'सावत्र आई', 'सौतेली माँ', 'stepmother'],
  ]);
});

describe('co-wives: only two current marriages at once', () => {
  check([
    ['H~current.W~current', 'सवत', 'सौतन', 'co-wife', 'female'],
    // Not for a man's husband's wife, nor when either marriage has ended or its status is not recorded.
    ['H~current.W~current', null, null, null, 'male'],
    ['H~current.W~widowed', null, null, null, 'female'],
    ['H~widowed.W~current', null, null, null, 'female'],
    ['H~widowed.W~widowed', null, null, null, 'female'],
    ['H~separated.W~current', null, null, null, 'female'],
    ['H.W', null, null, null, 'female'],
  ]);
});
