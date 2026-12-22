/**
 * Golden kinship tests: the Joshi fixture family (test/fixture.ts) labelled in
 * every variant. A plain string expects a rule term; { d } expects the
 * composed fallback description (no rule covers the path).
 *
 * These expectations encode the pack's current terms, which still need
 * native-speaker review (see REVIEW.md); when a reviewer changes a term,
 * update it here in the same commit.
 *
 * Descriptions use gendered possessives and oblique word forms: Marathi
 * "वडिलांच्या बहिणीचा मुलगा" (not "वडील यांचे बहीण यांचे मुलगा"), Hindi
 * "पिता की बहन का बेटा" (not "पिता के बहन के बेटे").
 */
import { describe, expect, it } from 'vitest';
import { applyOps, createGraph, type TermOverride } from '@ft/core';
import { computeKinship, describePath, kinshipBothWays, overridesFromState, termForPath, type KinPath, type KinStep, type KinshipResult, type StepCode } from '@ft/kinship';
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
  ['sanjay', 'anil', 'F.yZ.H', 'काका', 'फूफा', "uncle (father's sister's husband)"],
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
  ['sanjay', 'pallavi', 'W.yB.W', { d: 'पत्नीच्या धाकट्या भावाची पत्नी' }, 'सलहज', 'sister-in-law'],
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
    { d: 'पत्नीच्या मोठ्या बहिणीच्या पतीचा मुलगा' },
    { d: 'पत्नी की बड़ी बहन के पति का बेटा' },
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
  ['madhuri', 'nitin', 'H.eZ.H', { d: 'पतीच्या मोठ्या बहिणीचा पती' }, 'ननदोई', 'brother-in-law'],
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
  ['asha', 'jyoti', 'S.W.M', 'विहीण', 'समधन', "child's mother-in-law"],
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
  ['ramchandra', 'aarav', 'D.S.S', 'पणतू', { d: 'नाती का बेटा' }, 'great-grandson'],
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
  ['arjun', 'prakash', 'F.F.eB', 'चुलत आजोबा', 'दादा', "grand-uncle (grandfather's brother)"],
  ['arjun', 'sunanda', 'F.F.eB.W', 'चुलत आजी', 'दादी', "grand-aunt (grandfather's brother's wife)"],
  ['arjun', 'smita', 'F.yZ', 'आत्या', 'बुआ', "aunt (father's sister)"],
  ['arjun', 'nitin', 'F.yZ.H', 'काका', 'फूफा', "uncle (father's sister's husband)"],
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
  // ── A step link (Ishaan → Kunal): the stepfather and stepson are one step apart
  ['kunal', 'ishaan', 'S', 'सावत्र मुलगा', 'सौतेला बेटा', 'stepson'],
  ['ishaan', 'kunal', 'F', 'सावत्र वडील', 'सौतेले पिता', 'stepfather'],
  // ── Half-siblings: one shared birth parent (Om and Yash through Rajesh, Ishaan and Riya through Pallavi)
  ['om', 'yash', 'yB', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
  ['yash', 'om', 'eB', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
  ['ishaan', 'riya', 'yZ', 'सावत्र बहीण', 'सौतेली बहन', 'half-sister'],
  ['riya', 'ishaan', 'eB', 'सावत्र भाऊ', 'सौतेला भाई', 'half-brother'],
  // ── A divorce (Rajesh and Leela): ex-spouses, and the ex-husband's later family, are named as such
  ['leela', 'rajesh', 'H', 'माजी पती', 'पूर्व पति', 'ex-husband'],
  ['rajesh', 'leela', 'W', 'माजी पत्नी', 'पूर्व पत्नी', 'ex-wife'],
  ['leela', 'yash', 'H.S', 'माजी पतीचा मुलगा', 'पूर्व पति का बेटा', "ex-husband's son"],
  ['leela', 'swati', 'H.W', 'माजी पतीची पत्नी', 'पूर्व पति की पत्नी', "ex-husband's wife"],
  ['swati', 'leela', 'H.W', 'पतीची माजी पत्नी', 'पति की पूर्व पत्नी', "husband's ex-wife"],
  ['yash', 'leela', 'F.W', 'वडिलांची माजी पत्नी', 'पिता की पूर्व पत्नी', "father's ex-wife"],
  // ── A marriage ended by death keeps its words: a late husband is still the husband
  ['gangubai', 'govind', 'H', 'पती', 'पति', 'husband'],
  ['pallavi', 'sachin', 'H', 'पती', 'पति', 'husband'],
  ['sachin', 'pallavi', 'W', 'पत्नी', 'पत्नी', 'wife'],
  ['kunal', 'sachin', 'W.H', { d: 'पत्नीचा पती' }, { d: 'पत्नी का पति' }, { d: "wife's husband" }],
  // ── Two current marriages at once (Hari with Godavari and Parvati): co-wives, and a stepmother
  ['godavari', 'parvati', 'H.W', 'सवत', 'सौतन', 'co-wife'],
  ['parvati', 'godavari', 'H.W', 'सवत', 'सौतन', 'co-wife'],
  ['ramchandra', 'parvati', 'F.W', 'सावत्र आई', 'सौतेली माँ', 'stepmother'],
  ['sanjay', 'parvati', 'M.F.F.W', { d: 'आजोबांच्या वडिलांची पत्नी' }, { d: 'नाना के पिता की पत्नी' }, { d: "maternal grandfather's father's wife" }],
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

/** A concrete path from codes such as "H.eB.D" (sibling ages as written, unknown when unmarked; every sex known from the code). */
function codesPath(key: string): KinPath {
  const steps = key.split('.').map((token, i): KinStep => {
    const aged = /^([ey])(B|Z|Sb)$/.exec(token);
    const code = (aged ? aged[2] : token) as StepCode;
    const personId = `p${i}`;
    if (code === 'B' || code === 'Z' || code === 'Sb') return { code, age: aged ? (aged[1] as 'e' | 'y') : 'u', link: 'birth', personId };
    return { code, link: code === 'H' || code === 'W' || code === 'Sp' ? 'union' : 'birth', personId };
  });
  return { viewerId: 'v', targetId: `p${steps.length - 1}`, viewerSex: 'unknown', targetSex: 'unknown', steps };
}

describe('Marathi words for wider relations', () => {
  it.each([
    ['F.F.yB', 'चुलत आजोबा'],
    ['M.F.B', 'चुलत आजोबा'],
    ['M.F.eB.W', 'चुलत आजी'],
    ['F.F.eZ', 'आत्याआजी'],
    ['M.F.Z', 'आत्याआजी'],
    ['F.M.yB', 'मामेआजोबा'],
    ['M.M.B', 'मामेआजोबा'],
    ['F.M.Z', 'मावसआजी'],
    ['M.M.eZ', 'मावसआजी'],
    ['F.F.F.F', 'निपणजोबा'],
    ['M.F.M.F', 'निपणजोबा'],
    ['F.F.F.M', 'निपणजी'],
    ['S.S.W', 'नातसून'],
    ['D.S.W', 'नातसून'],
    ['S.D.H', 'नातजावई'],
    ['D.D.H', 'नातजावई'],
    ['F.F.B.S.S', 'चुलत चुलत भाऊ'],
    ['F.F.eB.S.D', 'चुलत चुलत बहीण'],
    // Not through the paternal line of brothers: no single word, so described.
    ['F.F.B.D.S', null],
    ['M.F.B.S.S', null],
    // One generation further up is described from the great-grandfather.
    ['F.F.F.F.F', null],
  ])('%s is %s', (key, term) => {
    expect(termForPath(codesPath(key), rules, 'mr')?.term ?? null).toBe(term);
  });
});

describe('grammatical descriptions (Marathi and Hindi fallback)', () => {
  // Marathi: the owner takes its oblique form and चा / ची / चे agree with the possessed word, which becomes
  // च्या when it owns a further possessive. Hindi: का / की by the possessed word's gender; a masculine
  // possessed word that owns a further possessive takes के and its oblique form (बेटा → बेटे, बड़ा → बड़े).
  it.each([
    ['F.Z.S', 'वडिलांच्या बहिणीचा मुलगा', 'पिता की बहन का बेटा', "father's sister's son"],
    ['M.B.W', 'आईच्या भावाची पत्नी', 'माँ के भाई की पत्नी', "mother's brother's wife"],
    ['H.eB.D', 'पतीच्या मोठ्या भावाची मुलगी', 'पति के बड़े भाई की बेटी', "husband's elder brother's daughter"],
    ['W.eZ.H.S', 'पत्नीच्या मोठ्या बहिणीच्या पतीचा मुलगा', 'पत्नी की बड़ी बहन के पति का बेटा', "wife's elder sister's husband's son"],
    ['F.eZ.D', 'वडिलांच्या मोठ्या बहिणीची मुलगी', 'पिता की बड़ी बहन की बेटी', "father's elder sister's daughter"],
    ['M.yZ.H.M', 'आईच्या धाकट्या बहिणीच्या पतीची आई', 'माँ की छोटी बहन के पति की माँ', "mother's younger sister's husband's mother"],
    ['D.S.S', 'मुलीच्या मुलाचा मुलगा', 'बेटी के बेटे का बेटा', "daughter's son's son"],
    ['S.W.yB', 'मुलाच्या पत्नीचा धाकटा भाऊ', 'बेटे की पत्नी का छोटा भाई', "son's wife's younger brother"],
    ['Z.H.yB', 'बहिणीच्या पतीचा धाकटा भाऊ', 'बहन के पति का छोटा भाई', "sister's husband's younger brother"],
    ['yB.S', 'धाकट्या भावाचा मुलगा', 'छोटे भाई का बेटा', "younger brother's son"],
    // A father as the possessed word: Marathi वडील takes the plural-honorific चे (the word's own
    // agreement class, n), and वडिलां as an owner; Hindi पिता takes का.
    ['B.W.F', 'भावाच्या पत्नीचे वडील', 'भाई की पत्नी का पिता', "brother's wife's father"],
    ['M.F', 'आईचे वडील', 'माँ का पिता', "mother's father"],
    ['M.F.B', 'आईच्या वडिलांचा भाऊ', 'माँ के पिता का भाई', "mother's father's brother"],
    // Words whose grammar differs from the step's sex: Hindi संतान is feminine (की), जीवनसाथी and
    // Marathi जोडीदार masculine (का, चा).
    ['C.C', 'अपत्याचे अपत्य', 'संतान की संतान', "child's child"],
    ['B.C.S', 'भावाच्या अपत्याचा मुलगा', 'भाई की संतान का बेटा', "brother's child's son"],
    ['F.Sp', 'वडिलांचा जोडीदार', 'पिता का जीवनसाथी', "father's spouse"],
    ['S.Sp.F', 'मुलाच्या जोडीदाराचे वडील', 'बेटे के जीवनसाथी का पिता', "son's spouse's father"],
    // Sex-neutral steps: Marathi neuter चे (भावंड, अपत्य); Hindi के (माता/पिता, भाई/बहन read as plural).
    ['F.Sb', 'वडिलांचे भावंड', 'पिता के भाई/बहन', "father's sibling"],
    ['H.P', 'पतीचे पालक', 'पति के माता/पिता', "husband's parent"],
  ])('%s', (key, mr, hi, en) => {
    const path = codesPath(key);
    // Spelled out step by step: the grammar of every link.
    expect(describePath(path, rules.fallback, 'mr', { literal: true })).toBe(mr);
    expect(describePath(path, rules.fallback, 'hi', { literal: true })).toBe(hi);
    expect(describePath(path, rules.fallback, 'en-IN', { literal: true })).toBe(en);
  });

  // As the app says it: grandparents and grandchildren by their own words.
  it.each([
    ['F.F.Z.S', 'आजोबांच्या बहिणीचा मुलगा', 'दादा की बहन का बेटा', "grandfather's sister's son"],
    ['F.M.B.D', 'आजीच्या भावाची मुलगी', 'दादी के भाई की बेटी', "grandmother's brother's daughter"],
    ['M.F.B', 'आजोबांचा भाऊ', 'नाना का भाई', "maternal grandfather's brother"],
    ['M.M.Z.S.W', 'आजीच्या बहिणीच्या मुलाची पत्नी', 'नानी की बहन के बेटे की पत्नी', "maternal grandmother's sister's son's wife"],
    ['F.F.F.Z.S', 'पणजोबांच्या बहिणीचा मुलगा', 'परदादा की बहन का बेटा', "great-grandfather's sister's son"],
    ['W.F.F', 'पत्नीचे आजोबा', 'पत्नी का दादा', "wife's grandfather"],
    ['D.S.S', 'नातवाचा मुलगा', 'नाती का बेटा', "grandson's son"],
    ['B.S.D.H', 'भावाच्या नातीचा पती', 'भाई की पोती का पति', "brother's granddaughter's husband"],
    ['F.Z.S', 'वडिलांच्या बहिणीचा मुलगा', 'पिता की बहन का बेटा', "father's sister's son"],
    // The next generations are described from one's own generation: the cousin, not the uncle.
    ['F.B.S.S', 'चुलत भावाचा मुलगा', 'चचेरे भाई का बेटा', "cousin brother's son"],
    ['F.eB.S.D', 'चुलत भावाची मुलगी', 'चचेरे भाई की बेटी', "cousin brother's daughter"],
    ['F.Z.D.S', 'आतेबहिणीचा मुलगा', 'फुफेरी बहन का बेटा', "cousin sister's son"],
    ['M.B.S.D', 'मामेभावाची मुलगी', 'ममेरे भाई की बेटी', "cousin brother's daughter"],
    ['M.Z.D.D', 'मावसबहिणीची मुलगी', 'मौसेरी बहन की बेटी', "cousin sister's daughter"],
    ['F.B.S.S.S', 'चुलत भावाचा नातू', 'चचेरे भाई का पोता', "cousin brother's grandson"],
    ['F.B.S.S.W', 'चुलत भावाच्या मुलाची पत्नी', 'चचेरे भाई के बेटे की पत्नी', "cousin brother's son's wife"],
    ['F.F.B.S.S.S', 'चुलत चुलत भावाचा मुलगा', 'दूर के भाई का बेटा', "second cousin's son"],
    ['F.F.Z.S.D.S', 'दूरच्या बहिणीचा मुलगा', 'दूर की बहन का बेटा', "second cousin's son"],
    ['F.F.F.B.S.S.S.D', 'दूरच्या भावाची मुलगी', 'दूर के भाई की बेटी', "third cousin's daughter"],
    ['H.F.B.S.S', 'पतीच्या चुलत भावाचा मुलगा', 'पति के चचेरे भाई का बेटा', "husband's cousin brother's son"],
    // A word that is the whole path is still explained step by step.
    ['F.F', 'वडिलांचे वडील', 'पिता का पिता', "father's father"],
  ])('%s, as said', (key, mr, hi, en) => {
    const path = codesPath(key);
    expect([describePath(path, rules.fallback, 'mr'), describePath(path, rules.fallback, 'hi'), describePath(path, rules.fallback, 'en-IN')]).toEqual([mr, hi, en]);
  });

  it('Marathi neuter चे for a child of unknown sex', () => {
    expect(describePath(codesPath('B.C'), rules.fallback, 'mr')).toBe('भावाचे अपत्य');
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
  const withOverrides = (...overrides: TermOverride[]) =>
    applyOps(state, overrides.map((value) => ({ type: 'entity.put' as const, entity: 'termOverride' as const, value })), { actor: OWNER, now: NOW }).state;

  it('one override without an age mark covers the elder and younger forms ("F.Z" names F.eZ and F.yZ)', () => {
    const s = withOverrides({ id: 'o1', scope: 'family', path: 'F.Z', variant: 'india/mr', term: 'अक्का' });
    const overrides = overridesFromState(s, null, 'india/mr');
    // Shobha is Sanjay's father's younger sister (F.yZ); Smita is Aarav's father's elder sister (F.eZ).
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/mr', { overrides })).toMatchObject({ pathKey: 'F.yZ', label: 'अक्का', overridePath: 'F.Z' });
    expect(computeKinship(s, 'aarav', 'smita', rules, 'india/mr', { overrides })).toMatchObject({ pathKey: 'F.eZ', label: 'अक्का', overridePath: 'F.Z' });
  });

  it('an exact override beats the age-generalized one, and "F.uZ" is not a path key', () => {
    const s = withOverrides(
      { id: 'o1', scope: 'family', path: 'F.Z', variant: 'india/mr', term: 'अक्का' },
      { id: 'o2', scope: 'family', path: 'F.yZ', variant: 'india/mr', term: 'धाकटी आत्या' },
    );
    const overrides = overridesFromState(s, null, 'india/mr');
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/mr', { overrides }).label).toBe('धाकटी आत्या');
    expect(computeKinship(s, 'aarav', 'smita', rules, 'india/mr', { overrides }).label).toBe('अक्का');
    const u = withOverrides({ id: 'o3', scope: 'family', path: 'F.uZ', variant: 'india/mr', term: 'अक्का' });
    expect(computeKinship(u, 'sanjay', 'shobha', rules, 'india/mr', { overrides: overridesFromState(u, null, 'india/mr') }).label).toBe('आत्या');
  });

  it('"in our family Atya is called Akka"', () => {
    const override: TermOverride = { id: 'o1', scope: 'family', path: 'F.yZ', variant: 'india/mr', term: 'अक्का' };
    const s = applyOps(state, [{ type: 'entity.put', entity: 'termOverride', value: override }], { actor: OWNER, now: NOW }).state;
    const overrides = overridesFromState(s, null, 'india/mr');
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/mr', { overrides })).toMatchObject({ label: 'अक्का', source: 'override-family' });
    // Other variants keep the pack term.
    expect(computeKinship(s, 'sanjay', 'shobha', rules, 'india/hi', { overrides: overridesFromState(s, null, 'india/hi') }).label).toBe('बुआ');
  });
});
