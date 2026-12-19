/** Property tests: the pack always answers, in the right script, without side effects. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createGraph, type ParentLinkKind, type Sex, type UnionStatus } from '@ft/core';
import {
  computeKinship,
  describePath,
  kinshipBothWays,
  termForPath,
  type AgeMark,
  type KinPath,
  type KinStep,
  type StepCode,
} from '@ft/kinship';
import { INDIA_VARIANTS, indiaPack } from '../src/index';
import { joshiFamily } from './fixture';

const state = joshiFamily();
const graph = createGraph(state);
const people = Object.keys(state.persons).sort();
const rules = indiaPack.kinship;

const LATIN = /[A-Za-z]/;
const DEVANAGARI = /[\u0900-\u097F]/;

/** Labels must be in the variant's own script: no Latin in Marathi/Hindi, no Devanagari in Indian English. */
function inScript(label: string, variant: string): boolean {
  return variant === 'en-IN' ? !DEVANAGARI.test(label) && LATIN.test(label) : !LATIN.test(label) && DEVANAGARI.test(label);
}

const person = fc.constantFrom(...people);
const variant = fc.constantFrom(...INDIA_VARIANTS);

const CODES: StepCode[] = ['F', 'M', 'P', 'S', 'D', 'C', 'B', 'Z', 'Sb', 'H', 'W', 'Sp'];
const SIBLING: ReadonlySet<StepCode> = new Set(['B', 'Z', 'Sb']);
const SPOUSE: ReadonlySet<StepCode> = new Set(['H', 'W', 'Sp']);
const SEXES: Sex[] = ['female', 'male', 'other', 'unknown'];
const LINKS: ParentLinkKind[] = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'];
const STATUSES: UnionStatus[] = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'];

/** Any step the engine can produce: link kinds on parent/child steps, half flags on siblings, union statuses on spouses. */
const step: fc.Arbitrary<KinStep> = fc
  .record({
    code: fc.constantFrom(...CODES),
    age: fc.constantFrom<AgeMark>('e', 'y', 'u'),
    id: fc.nat(99),
    link: fc.constantFrom(...LINKS),
    half: fc.boolean(),
    status: fc.option(fc.constantFrom(...STATUSES), { nil: undefined }),
  })
  .map(({ code, age, id, link, half, status }): KinStep => {
    const personId = `p${id}`;
    if (SIBLING.has(code)) return { code, age, link, personId, ...(half ? { half } : {}) };
    if (SPOUSE.has(code)) return { code, link: 'union', personId, ...(status !== undefined ? { unionStatus: status } : {}) };
    return { code, link, personId };
  });

const kinPath: fc.Arbitrary<KinPath> = fc
  .record({ steps: fc.array(step, { maxLength: 6 }), viewerSex: fc.constantFrom(...SEXES), targetSex: fc.constantFrom(...SEXES) })
  .map(({ steps, viewerSex, targetSex }) => ({ viewerId: 'v', targetId: 't', viewerSex, targetSex, steps }));

describe('every pair in the fixture gets a label', () => {
  it('non-empty, from a rule or a description, in the variant\'s script', () => {
    fc.assert(
      fc.property(person, person, variant, (a, b, v) => {
        const r = computeKinship(state, a, b, rules, v, { graph });
        expect(r.label.trim()).not.toBe('');
        expect(r.pathKey).not.toBeNull();
        if (r.term !== null) expect(r.label).toBe(r.term);
        else expect(r.label).toBe(r.description);
        expect(inScript(r.label, v), `${a}→${b} ${v}: ${r.label}`).toBe(true);
        expect(inScript(r.description, v)).toBe(true);
      }),
      { numRuns: 400 },
    );
  });

  it('both directions take paths of the same length', () => {
    fc.assert(
      fc.property(person, person, variant, (a, b, v) => {
        fc.pre(a !== b);
        const { forward, reverse } = kinshipBothWays(state, a, b, rules, v, { graph });
        expect(forward.path?.steps.length).toBe(reverse.path?.steps.length);
      }),
      { numRuns: 200 },
    );
  });

  it('labelling does not mutate the tree', () => {
    const before = structuredClone(state);
    fc.assert(
      fc.property(person, person, variant, (a, b, v) => {
        computeKinship(state, a, b, rules, v);
      }),
      { numRuns: 50 },
    );
    expect(state).toEqual(before);
  });
});

describe('arbitrary paths', () => {
  it('terms and descriptions never throw and stay in script', () => {
    fc.assert(
      fc.property(kinPath, variant, (path, v) => {
        const hit = termForPath(path, rules, v);
        const description = describePath(path, rules.fallback, v);
        expect(description.trim()).not.toBe('');
        expect(inScript(description, v)).toBe(true);
        if (hit !== null) expect(inScript(hit.term, v)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('Hindi and Marathi in-law terms that assume a husband need a female viewer, and a wife a male viewer', () => {
    // Paths through the viewer's husband (H.…) or wife (W.…) beyond the in-laws everybody shares (parents-in-law,
    // stepchildren) are only named for the viewer sex the rule assumes.
    const shared = new Set(['सासरे', 'ससुर', 'सासू', 'सास', 'सावत्र मुलगा', 'सौतेला बेटा', 'सावत्र मुलगी', 'सौतेली बेटी']);
    // Labels that name the spouse outright ("माजी पतीचा मुलगा", ex-husband's son) assume nothing about the viewer.
    for (const rule of rules.rules) {
      if (/^(?:ex-)?(?:husband|wife|spouse)'s /.test(rule.terms['en-IN'] ?? '')) for (const t of Object.values(rule.terms)) shared.add(t);
    }
    fc.assert(
      fc.property(kinPath, fc.constantFrom('mr', 'hi'), (path, v) => {
        const first = path.steps[0]?.code;
        fc.pre(path.steps.length >= 2 && (first === 'H' || first === 'W'));
        const assumed: Sex = first === 'H' ? 'female' : 'male';
        fc.pre(path.viewerSex !== assumed);
        const hit = termForPath(path, rules, v);
        if (hit !== null) expect(shared, `${path.steps.map((s) => s.code).join('.')} ${v}: ${hit.term}`).toContain(hit.term);
      }),
      { numRuns: 1000 },
    );
  });

  it('sibling age only refines a term: with a known age the term is the age-specific one or the generic one', () => {
    fc.assert(
      fc.property(kinPath, variant, fc.nat(5), (path, v, at) => {
        const i = at % Math.max(1, path.steps.length);
        const s = path.steps[i];
        fc.pre(s !== undefined && SIBLING.has(s.code) && s.age !== 'u');
        const unknownAge: KinPath = { ...path, steps: path.steps.map((x, j) => (j === i ? { ...x, age: 'u' } : x)) };
        const generic = termForPath(unknownAge, rules, v);
        const specific = termForPath(path, rules, v);
        // Whenever a rule names the path with the age unknown, knowing the age still yields a term.
        if (generic !== null) expect(specific).not.toBeNull();
      }),
      { numRuns: 500 },
    );
  });
});
