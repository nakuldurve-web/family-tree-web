/**
 * Golden kinship tests: the Joshi fixture family (test/fixture.ts) labelled in
 * every variant. A plain string expects a rule term; { d } expects the
 * composed fallback description (no rule covers the path).
 *
 * These expectations encode the pack's current terms, which still need
 * native-speaker review (see REVIEW.md); when a reviewer changes a term,
 * update it here in the same commit.
 */
import { describe, expect, it } from 'vitest';
import { applyOps, createGraph, type TermOverride } from '@ft/core';
import { computeKinship, kinshipBothWays, overridesFromState, type KinshipResult } from '@ft/kinship';
import { indiaPack } from '../src/index';
import { NOW, OWNER, joshiFamily } from './fixture';

type Want = string | { d: string };

const state = joshiFamily();
const graph = createGraph(state);
const rules = indiaPack.kinship;
const kin = (viewer: string, target: string, variant: string): KinshipResult =>
  computeKinship(state, viewer, target, rules, variant, { graph });

/** [viewer, target, path key, mr, hi, en-IN] */
const GOLDEN: Array<[string, string, string, Want, Want, Want]> = [
  // ── Sanjay (male): parents, grandparents, great-grandparents on both sides
  ['sanjay', 'suresh', 'F', 'बाबा', 'पिताजी', 'father'],
  ['sanjay', 'asha', 'M', 'आई', 'माँ', 'mother'],
  ['sanjay', 'vinayak', 'F.F', 'आजोबा', 'दादा', 'paternal grandfather'],
  ['sanjay', 'kamala', 'F.M', 'आजी', 'दादी', 'paternal grandmother'],
  ['sanjay', 'ramchandra', 'M.F', 'आजोबा', 'नाना', 'maternal grandfather'],
  ['sanjay', 'sarala', 'M.M', 'आजी', 'नानी', 'maternal grandmother'],
  ['sanjay', 'govind', 'F.F.F', 'पणजोबा', 'परदादा', 'paternal great-grandfather'],
  ['sanjay', 'gangubai', 'F.F.M', 'पणजी', 'परदादी', 'paternal great-grandmother'],
  ['sanjay', 'hari', 'M.F.F', 'पणजोबा', 'परनाना', 'maternal great-grandfather'],
  ['sanjay', 'godavari', 'M.F.M', 'पणजी', 'परनानी', 'maternal great-grandmother'],
  // ── Father's brothers: elder (rank 1), younger (rank 3), unknown order (no rank, no dates)
  ['sanjay', 'prakash', 'F.eB', 'काका', 'ताऊ', "uncle (father's elder brother)"],
  ['sanjay', 'sunanda', 'F.eB.W', 'काकू', 'ताई', "aunt (father's elder brother's wife)"],
  ['sanjay', 'mahesh', 'F.yB', 'काका', 'चाचा', "uncle (father's younger brother)"],
  ['sanjay', 'vandana', 'F.yB.W', 'काकू', 'चाची', "aunt (father's younger brother's wife)"],
  ['sanjay', 'dilip', 'F.B', 'काका', 'ताऊ/चाचा', "uncle (father's brother)"],
  // ── Father's sister, mother's brother and sister, and their spouses
  ['sanjay', 'shobha', 'F.yZ', 'आत्या', 'बुआ', "aunt (father's sister)"],
  ['sanjay', 'anil', 'F.yZ.H', 'मामा', 'फूफा', "uncle (father's sister's husband)"],
  ['sanjay', 'ravi', 'M.eB', 'मामा', 'मामा', "uncle (mother's brother)"],
  ['sanjay', 'meena', 'M.eB.W', 'मामी', 'मामी', "aunt (mother's brother's wife)"],
  ['sanjay', 'usha', 'M.yZ', 'मावशी', 'मौसी', "aunt (mother's sister)"],
  ['sanjay', 'vijay', 'M.yZ.H', 'काका', 'मौसा', "uncle (mother's sister's husband)"],
  // ── Siblings by birth year, and their spouses (male viewer)
  ['sanjay', 'ajay', 'eB', 'दादा', 'भैया', 'elder brother'],
  ['sanjay', 'smita', 'eZ', 'ताई', 'दीदी', 'elder sister'],
  ['sanjay', 'anita', 'yZ', 'धाकटी बहीण', 'छोटी बहन', 'younger sister'],
  ['sanjay', 'vikram', 'yB', 'धाकटा भाऊ', 'छोटा भाई', 'younger brother'],
  ['sanjay', 'priya', 'eB.W', 'वहिनी', 'भाभी', "sister-in-law (brother's wife)"],
  ['sanjay', 'rekha', 'yB.W', 'भावजय', 'बहू', "sister-in-law (brother's wife)"],
  ['sanjay', 'nitin', 'eZ.H', 'मेहुणा', 'जीजा', "brother-in-law (sister's husband)"],
  // ── Wife's family (viewer-sex conditions: male)
  ['sanjay', 'madhuri', 'W', 'पत्नी', 'पत्नी', 'wife'],
  ['sanjay', 'shrikant', 'W.F', 'सासरे', 'ससुर', 'father-in-law'],
  ['sanjay', 'jyoti', 'W.M', 'सासू', 'सास', 'mother-in-law'],
  ['sanjay', 'swati', 'W.eZ', 'मेव्हणी', 'साली', 'sister-in-law'],
  ['sanjay', 'kunal', 'W.yB', 'मेहुणा', 'साला', 'brother-in-law'],
  ['sanjay', 'rajesh', 'W.eZ.H', 'साडू', 'साढ़ू', 'co-brother'],
  ['sanjay', 'pallavi', 'W.yB.W', { d: 'पत्नी यांचे धाकटे भाऊ यांचे पत्नी' }, 'सलहज', 'sister-in-law'],
  ['sanjay', 'yash', 'W.eZ.S', 'भाचा', 'भांजा', 'nephew'],
  // ── Children, nephews and nieces
  ['sanjay', 'aarav', 'S', 'मुलगा', 'बेटा', 'son'],
  ['sanjay', 'diya', 'D', 'मुलगी', 'बेटी', 'daughter'],
  ['sanjay', 'arjun', 'eB.S', 'पुतण्या', 'भतीजा', "nephew (brother's son)"],
  ['sanjay', 'isha', 'eB.D', 'पुतणी', 'भतीजी', "niece (brother's daughter)"],
  ['sanjay', 'tanmay', 'eZ.S', 'भाचा', 'भांजा', "nephew (sister's son)"],
  ['sanjay', 'tanvi', 'eZ.D', 'भाची', 'भांजी', "niece (sister's daughter)"],
  // ── First cousins by side (Aditya is the dattak son of the younger uncle)
  ['sanjay', 'rahul', 'F.eB.S', 'चुलत भाऊ', 'चचेरा भाई', 'cousin brother'],
  ['sanjay', 'pooja', 'F.eB.D', 'चुलत बहीण', 'चचेरी बहन', 'cousin sister'],
  ['sanjay', 'aditya', 'F.yB.S', 'चुलत भाऊ', 'चचेरा भाई', 'cousin brother'],
  ['sanjay', 'amit', 'F.yZ.S', 'आतेभाऊ', 'फुफेरा भाई', 'cousin brother'],
  ['sanjay', 'neha', 'F.yZ.D', 'आतेबहीण', 'फुफेरी बहन', 'cousin sister'],
  ['sanjay', 'sameer', 'M.eB.S', 'मामेभाऊ', 'ममेरा भाई', 'cousin brother'],
  ['sanjay', 'kavita', 'M.eB.D', 'मामेबहीण', 'ममेरी बहन', 'cousin sister'],
  ['sanjay', 'rohan', 'M.yZ.S', 'मावसभाऊ', 'मौसेरा भाई', 'cousin brother'],
  ['sanjay', 'sneha', 'M.yZ.D', 'मावसबहीण', 'मौसेरी बहन', 'cousin sister'],
  // ── No rule: every variant composes a description
  [
    'sanjay', 'om', 'W.eZ.H.S',
    { d: 'पत्नी यांचे मोठी बहीण यांचे पती यांचे मुलगा' },
    { d: 'पत्नी के बड़ी बहन के पति के बेटे' },
    { d: "wife's elder sister's husband's son" },
  ],

  // ── Madhuri (female): husband's family (viewer-sex conditions: female)
  ['madhuri', 'sanjay', 'H', 'पती', 'पति', 'husband'],
  ['madhuri', 'suresh', 'H.F', 'सासरे', 'ससुर', 'father-in-law'],
  ['madhuri', 'asha', 'H.M', 'सासू', 'सास', 'mother-in-law'],
  ['madhuri', 'ajay', 'H.eB', 'दीर', 'जेठ', 'brother-in-law'],
  ['madhuri', 'vikram', 'H.yB', 'दीर', 'देवर', 'brother-in-law'],
  ['madhuri', 'smita', 'H.eZ', 'नणंद', 'ननद', 'sister-in-law'],
  ['madhuri', 'anita', 'H.yZ', 'नणंद', 'ननद', 'sister-in-law'],
  ['madhuri', 'priya', 'H.eB.W', 'जाऊ', 'जेठानी', 'co-sister'],
  ['madhuri', 'rekha', 'H.yB.W', 'जाऊ', 'देवरानी', 'co-sister'],
  ['madhuri', 'nitin', 'H.eZ.H', { d: 'पती यांचे मोठी बहीण यांचे पती' }, 'ननदोई', 'brother-in-law'],
  ['madhuri', 'arjun', 'H.eB.S', 'पुतण्या', 'भतीजा', 'nephew'],
  ['madhuri', 'tanvi', 'H.eZ.D', 'भाची', 'भांजी', 'niece'],
  // ── Madhuri's own siblings and their spouses (female viewer)
  ['madhuri', 'swati', 'eZ', 'ताई', 'दीदी', 'elder sister'],
  ['madhuri', 'rajesh', 'eZ.H', 'भाऊजी', 'जीजा', "brother-in-law (sister's husband)"],
  ['madhuri', 'kunal', 'yB', 'धाकटा भाऊ', 'छोटा भाई', 'younger brother'],
  ['madhuri', 'pallavi', 'yB.W', 'भावजय', 'भाभी', "sister-in-law (brother's wife)"],

  // ── Anita (female) on the same people Sanjay sees: Marathi nephew terms depend on the viewer's sex
  ['anita', 'arjun', 'eB.S', 'भाचा', 'भतीजा', "nephew (brother's son)"],
  ['anita', 'isha', 'eB.D', 'भाची', 'भतीजी', "niece (brother's daughter)"],
  ['anita', 'nitin', 'eZ.H', 'भाऊजी', 'जीजा', "brother-in-law (sister's husband)"],
  ['anita', 'rekha', 'yB.W', 'भावजय', 'भाभी', "sister-in-law (brother's wife)"],

  // ── Reciprocals: in-laws looking back
  ['priya', 'madhuri', 'H.yB.W', 'जाऊ', 'देवरानी', 'co-sister'],
  ['rekha', 'sanjay', 'H.eB', 'दीर', 'जेठ', 'brother-in-law'],
  ['kunal', 'sanjay', 'eZ.H', 'मेहुणा', 'जीजा', "brother-in-law (sister's husband)"],
  ['swati', 'sanjay', 'yZ.H', 'भाऊजी', 'बहनोई', "brother-in-law (sister's husband)"],
  ['rajesh', 'sanjay', 'W.yZ.H', 'साडू', 'साढ़ू', 'co-brother'],
  ['pallavi', 'madhuri', 'H.eZ', 'नणंद', 'ननद', 'sister-in-law'],
  ['pallavi', 'yash', 'H.eZ.S', 'भाचा', 'भांजा', 'nephew'],
  // ── Parents' view: children's spouses and their parents
  ['suresh', 'madhuri', 'S.W', 'सून', 'बहू', 'daughter-in-law'],
  ['suresh', 'nitin', 'D.H', 'जावई', 'दामाद', 'son-in-law'],
  ['suresh', 'shrikant', 'S.W.F', 'व्याही', 'समधी', "child's father-in-law"],
  ['asha', 'jyoti', 'S.W.M', 'व्याहीण', 'समधन', "child's mother-in-law"],
  ['shrikant', 'suresh', 'D.H.F', 'व्याही', 'समधी', "child's father-in-law"],
  // ── Grandchildren via a son vs via a daughter
  ['suresh', 'aarav', 'S.S', 'नातू', 'पोता', 'grandson'],
  ['asha', 'diya', 'S.D', 'नात', 'पोती', 'granddaughter'],
  ['suresh', 'tanmay', 'D.S', 'नातू', 'नाती', 'grandson'],
  ['suresh', 'tanvi', 'D.D', 'नात', 'नातिन', 'granddaughter'],
  ['vinayak', 'sanjay', 'S.S', 'नातू', 'पोता', 'grandson'],
  ['ramchandra', 'sanjay', 'D.S', 'नातू', 'नाती', 'grandson'],
  ['vinayak', 'aarav', 'S.S.S', 'पणतू', 'परपोता', 'great-grandson'],
  ['vinayak', 'diya', 'S.S.D', 'पणती', 'परपोती', 'great-granddaughter'],
  ['ramchandra', 'aarav', 'D.S.S', 'पणतू', { d: 'बेटी के बेटे के बेटे' }, 'great-grandson'],
  // ── Uncles and aunts looking back at Sanjay (Marathi: काका → पुतण्या, आत्या/मामा/मावशी → भाचा)
  ['prakash', 'sanjay', 'yB.S', 'पुतण्या', 'भतीजा', "nephew (brother's son)"],
  ['dilip', 'sanjay', 'B.S', 'पुतण्या', 'भतीजा', "nephew (brother's son)"],
  ['shobha', 'sanjay', 'eB.S', 'भाचा', 'भतीजा', "nephew (brother's son)"],
  ['ravi', 'sanjay', 'yZ.S', 'भाचा', 'भांजा', "nephew (sister's son)"],
  ['usha', 'sanjay', 'eZ.S', 'भाचा', 'भांजा', "nephew (sister's son)"],
  ['sunanda', 'sanjay', 'H.yB.S', 'पुतण्या', 'भतीजा', 'nephew'],
  ['meena', 'sanjay', 'H.yZ.S', 'भाचा', 'भांजा', 'nephew'],
  ['vijay', 'sanjay', 'W.eZ.S', 'भाचा', 'भांजा', 'nephew'],
  ['anil', 'sanjay', 'W.eB.S', 'भाचा', 'भतीजा', 'nephew'],
  // ── The next generation: grand-uncles, and uncles and cousins seen from the children
  ['arjun', 'prakash', 'F.F.eB', 'आजोबा', 'दादा', "grand-uncle (grandfather's brother)"],
  ['arjun', 'sunanda', 'F.F.eB.W', 'आजी', 'दादी', "grand-aunt (grandfather's brother's wife)"],
  ['arjun', 'smita', 'F.yZ', 'आत्या', 'बुआ', "aunt (father's sister)"],
  ['arjun', 'nitin', 'F.yZ.H', 'मामा', 'फूफा', "uncle (father's sister's husband)"],
  ['arjun', 'aarav', 'F.yB.S', 'चुलत भाऊ', 'चचेरा भाई', 'cousin brother'],
  ['tanvi', 'sanjay', 'M.yB', 'मामा', 'मामा', "uncle (mother's brother)"],
  ['tanvi', 'madhuri', 'M.yB.W', 'मामी', 'मामी', "aunt (mother's brother's wife)"],
  ['tanvi', 'anita', 'M.yZ', 'मावशी', 'मौसी', "aunt (mother's sister)"],
  ['tanvi', 'aarav', 'M.yB.S', 'मामेभाऊ', 'ममेरा भाई', 'cousin brother'],
  ['aarav', 'tanvi', 'F.eZ.D', 'आतेबहीण', 'फुफेरी बहन', 'cousin sister'],
  ['aarav', 'yash', 'M.eZ.S', 'मावसभाऊ', 'मौसेरा भाई', 'cousin brother'],
  ['aarav', 'rajesh', 'M.eZ.H', 'काका', 'मौसा', "uncle (mother's sister's husband)"],
  ['aarav', 'kunal', 'M.yB', 'मामा', 'मामा', "uncle (mother's brother)"],
  ['aarav', 'pallavi', 'M.yB.W', 'मामी', 'मामी', "aunt (mother's brother's wife)"],
  ['aarav', 'shrikant', 'M.F', 'आजोबा', 'नाना', 'maternal grandfather'],
  ['diya', 'ajay', 'F.eB', 'काका', 'ताऊ', "uncle (father's elder brother)"],
  ['diya', 'rekha', 'F.yB.W', 'काकू', 'चाची', "aunt (father's younger brother's wife)"],
  // ── Siblings with no recorded order
  ['pooja', 'rahul', 'B', 'भाऊ', 'भाई', 'brother'],
  ['rahul', 'pooja', 'Z', 'बहीण', 'बहन', 'sister'],
  // ── Dattak adoption: the adoptive family is the family
  ['aditya', 'mahesh', 'F', 'बाबा', 'पिताजी', 'father'],
  ['aditya', 'vandana', 'M', 'आई', 'माँ', 'mother'],
  ['aditya', 'suresh', 'F.eB', 'काका', 'ताऊ', "uncle (father's elder brother)"],
  ['aditya', 'vinayak', 'F.F', 'आजोबा', 'दादा', 'paternal grandfather'],
  ['aditya', 'sanjay', 'F.eB.S', 'चुलत भाऊ', 'चचेरा भाई', 'cousin brother'],
  // ── Step relations: a father's wife who is not the mother, and her view back
  ['om', 'swati', 'F.W', 'सावत्र आई', 'सौतेली माँ', 'stepmother'],
  ['swati', 'om', 'H.S', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
];

const VARIANTS = ['mr', 'hi', 'en-IN'] as const;

describe('golden kinship terms (Joshi family)', () => {
  it('covers at least 40 viewer/target pairs', () => {
    expect(GOLDEN.length).toBeGreaterThanOrEqual(40);
    // Each pair appears once, so a copy-paste slip cannot hide a missing case.
    expect(new Set(GOLDEN.map(([v, t]) => `${v}>${t}`)).size).toBe(GOLDEN.length);
  });

  describe.each(VARIANTS)('variant %s', (variant) => {
    const column = VARIANTS.indexOf(variant) + 3;
    it.each(GOLDEN.map((row) => [row[0], row[1], row[2], row[column] as Want] as const))('%s → %s (%s)', (viewer, target, key, want) => {
      const r = kin(viewer, target, variant);
      expect(r.pathKey).toBe(key);
      if (typeof want === 'string') {
        expect({ label: r.label, source: r.source }).toEqual({ label: want, source: 'rule' });
        expect(r.term).toBe(want);
      } else {
        expect({ label: r.label, source: r.source, term: r.term }).toEqual({ label: want.d, source: 'fallback', term: null });
        expect(r.description).toBe(want.d);
      }
    });
  });

  it('accepts pack-qualified variant ids ("india/mr")', () => {
    for (const [viewer, target, , mr, hi, en] of GOLDEN.slice(0, 15)) {
      expect(kin(viewer, target, 'india/mr').label).toBe(typeof mr === 'string' ? mr : mr.d);
      expect(kin(viewer, target, 'india/hi').label).toBe(typeof hi === 'string' ? hi : hi.d);
      expect(kin(viewer, target, 'india/en-IN').label).toBe(typeof en === 'string' ? en : en.d);
    }
  });

  it('labels the viewer themself with the self word', () => {
    expect(kin('sanjay', 'sanjay', 'mr')).toMatchObject({ source: 'self', label: 'तुम्ही', pathKey: '' });
    expect(kin('sanjay', 'sanjay', 'hi')).toMatchObject({ source: 'self', label: 'आप' });
    expect(kin('sanjay', 'sanjay', 'en-IN')).toMatchObject({ source: 'self', label: 'you' });
  });
});

describe('dattak adoption', () => {
  it('keeps the link kind on the path so a UI can qualify the term', () => {
    const r = kin('aditya', 'mahesh', 'mr');
    expect(r.path?.steps).toEqual([expect.objectContaining({ code: 'F', link: 'dattak', personId: 'mahesh' })]);
    const cousin = kin('sanjay', 'aditya', 'hi');
    expect(cousin.path?.steps.at(-1)).toMatchObject({ code: 'S', link: 'dattak', personId: 'aditya' });
  });

  it('the adoptive parents see a son', () => {
    expect(kin('mahesh', 'aditya', 'mr').label).toBe('मुलगा');
    expect(kin('vandana', 'aditya', 'hi').label).toBe('बेटा');
    expect(kin('suresh', 'aditya', 'hi')).toMatchObject({ pathKey: 'yB.S', label: 'भतीजा' });
  });
});

describe('both directions', () => {
  it.each([
    ['sanjay', 'prakash', 'hi', 'ताऊ', 'भतीजा'],
    ['sanjay', 'shobha', 'mr', 'आत्या', 'भाचा'],
    ['madhuri', 'vikram', 'hi', 'देवर', 'भाभी'],
    ['sanjay', 'kunal', 'mr', 'मेहुणा', 'मेहुणा'],
    ['sanjay', 'rajesh', 'en-IN', 'co-brother', 'co-brother'],
    ['madhuri', 'priya', 'hi', 'जेठानी', 'देवरानी'],
    ['suresh', 'madhuri', 'mr', 'सून', 'सासरे'],
  ])('%s ↔ %s in %s', (a, b, variant, forward, reverse) => {
    const r = kinshipBothWays(state, a, b, rules, variant, { graph });
    expect([r.forward.label, r.reverse.label]).toEqual([forward, reverse]);
  });
});

describe('family overrides beat the pack', () => {
  it('"in our family Atya is called Akka"', () => {
    const override: TermOverride = { id: 'o1', scope: 'family', path: 'F.yZ', variant: 'india/mr', term: 'अक्का' };
    const s = applyOps(state, [{ type: 'entity.put', entity: 'termOverride', value: override }], { actor: OWNER, now: NOW }).state;
    const overrides = overridesFromState(s, null, 'india/mr');
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/mr', { overrides })).toMatchObject({ label: 'अक्का', source: 'override-family' });
    // Other variants keep the pack term.
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/hi', { overrides: overridesFromState(s, null, 'india/hi') }).label).toBe('बुआ');
  });
});
