import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph, emptyTree, type LifeEvent, type ParentLink, type ParentLinkKind, type Person, type Sex, type TreeState, type Union } from '@ft/core';
import {
  checkPattern,
  compareKinPaths,
  computeKinship,
  findKinPaths,
  matchPattern,
  normalizePath,
  pathKey,
  type KinStep,
  type StepCode,
} from '../src/index';
import { RULES } from './fixtures';

const SEXES: Sex[] = ['male', 'female', 'other', 'unknown'];
const KINDS: ParentLinkKind[] = ['birth', 'birth', 'birth', 'adoptive', 'step', 'foster'];

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** Random small trees built directly as TreeState. Parent index < child index keeps them acyclic. */
const treeArb = fc.integer({ min: 2, max: 8 }).chain((n) =>
  fc
    .record({
      sexes: fc.array(fc.constantFrom(...SEXES), { minLength: n, maxLength: n }),
      years: fc.array(fc.option(fc.integer({ min: 1900, max: 1910 }), { nil: undefined }), { minLength: n, maxLength: n }),
      links: fc.array(
        fc.record({
          a: fc.nat(n - 1),
          b: fc.nat(n - 1),
          kind: fc.constantFrom(...KINDS),
          rank: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
        }),
        { maxLength: 2 * n },
      ),
      unions: fc.array(fc.tuple(fc.nat(n - 1), fc.nat(n - 1)), { maxLength: n }),
      viewer: fc.nat(n - 1),
      target: fc.nat(n - 1),
    })
    .map(({ sexes, years, links, unions, viewer, target }) => {
      const base = emptyTree({ name: 'prop' }, 'u', 0);
      const persons: Record<string, Person> = {};
      const events: Record<string, LifeEvent> = {};
      sexes.forEach((sex, i) => {
        persons[`p${i}`] = { id: `p${i}`, sex, living: 'living', createdBy: 'u', createdAt: 0 };
        const y = years[i];
        if (y !== undefined) events[`e${i}`] = { id: `e${i}`, personId: `p${i}`, type: 'birth', date: { parts: { calendar: 'gregorian', year: y } } };
      });
      const parentLinks: Record<string, ParentLink> = {};
      const birthCount = new Map<number, number>();
      for (const { a, b, kind, rank } of links) {
        if (a === b) continue;
        const [parent, child] = a < b ? [a, b] : [b, a];
        const id = `l${child}-${parent}`;
        if (parentLinks[id]) continue;
        if (kind === 'birth') {
          if ((birthCount.get(child) ?? 0) >= 2) continue;
          birthCount.set(child, (birthCount.get(child) ?? 0) + 1);
        }
        parentLinks[id] = { id, childId: `p${child}`, parentId: `p${parent}`, kind, ...(rank !== undefined ? { siblingRank: rank } : {}) };
      }
      const us: Record<string, Union> = {};
      unions.forEach(([a, b], i) => {
        if (a !== b) us[`u${i}`] = { id: `u${i}`, partners: [`p${a}`, `p${b}`], kind: 'marriage', status: 'current' };
      });
      const state: TreeState = { ...base, persons, events, parentLinks, unions: us };
      return { state: deepFreeze(state), viewer: `p${viewer}`, target: `p${target}` };
    }),
);

const RUNS = { numRuns: 300 };

describe('properties of findKinPaths / normalizePath', () => {
  it('every returned path goes from viewer to target, keys are distinct and ranked', () => {
    fc.assert(
      fc.property(treeArb, ({ state, viewer, target }) => {
        const paths = findKinPaths(state, viewer, target);
        expect(paths.length).toBeLessThanOrEqual(8);
        const keys = paths.map(pathKey);
        expect(new Set(keys).size).toBe(keys.length);
        for (const p of paths) {
          expect(p.viewerId).toBe(viewer);
          expect(p.targetId).toBe(target);
          if (viewer === target) expect(p.steps).toEqual([]);
          else expect(p.steps.at(-1)?.personId).toBe(target);
          // No person is visited twice (core paths are simple; collapsing keeps that).
          const ids = [viewer, ...p.steps.map((s) => s.personId)];
          expect(new Set(ids).size).toBe(ids.length);
        }
        for (let i = 1; i < paths.length; i++) expect(compareKinPaths(paths[i - 1]!, paths[i]!)).toBeLessThan(0);
      }),
      RUNS,
    );
  });

  it('pathKey(normalizePath(p)) is stable, and the key is a pattern matching its own path', () => {
    fc.assert(
      fc.property(treeArb, ({ state, viewer, target }) => {
        const g = createGraph(state);
        for (const raw of g.findPaths(viewer, target, { maxPaths: 16 })) {
          const frozen = deepFreeze(structuredClone(raw));
          const a = normalizePath(state, frozen);
          const b = normalizePath(state, frozen);
          expect(pathKey(a)).toBe(pathKey(b));
          expect(a).toEqual(b);
          // Each sibling step replaces exactly one [parent, child] pair of raw moves.
          const siblings = a.steps.filter((s) => s.code === 'B' || s.code === 'Z' || s.code === 'Sb').length;
          expect(a.steps.length).toBe(raw.steps.length - siblings);
          // Kin steps reach a subsequence of the raw path's people, ending at the same person.
          const rawIds = raw.steps.map((s) => s.personId);
          let j = 0;
          for (const s of a.steps) {
            while (j < rawIds.length && rawIds[j] !== s.personId) j++;
            expect(j).toBeLessThan(rawIds.length);
            j++;
          }
          if (a.steps.length > 0) {
            expect(a.steps.at(-1)?.personId).toBe(raw.to);
            expect(matchPattern(pathKey(a), a.steps)).toBe(true);
            expect(checkPattern(pathKey(a))).toBeNull();
          }
        }
      }),
      RUNS,
    );
  });

  it('computeKinship always labels a reachable target and never throws', () => {
    fc.assert(
      fc.property(treeArb, fc.constantFrom('en', 'hi', 'en-IN', 'fr'), ({ state, viewer, target }, variant) => {
        const r = computeKinship(state, viewer, target, RULES, variant);
        const paths = findKinPaths(state, viewer, target);
        if (viewer === target) expect(r.source).toBe('self');
        else if (paths.length === 0) expect(r).toMatchObject({ source: 'none', label: '', term: null, path: null });
        else {
          expect(r.label.length).toBeGreaterThan(0);
          expect(r.pathKey).toBe(pathKey(paths[0]!));
          expect(r.alternatives.map((x) => x.pathKey)).toEqual(paths.slice(1).map(pathKey));
          expect(r.source === 'fallback' ? r.label === r.description : r.label === r.term).toBe(true);
        }
      }),
      RUNS,
    );
  });
});

describe('properties of patterns', () => {
  const CODES: StepCode[] = ['F', 'M', 'P', 'S', 'D', 'C', 'B', 'Z', 'Sb', 'H', 'W', 'Sp'];
  const SIB = new Set<StepCode>(['B', 'Z', 'Sb']);
  const ALIAS: Record<StepCode, string> = { F: 'Par', M: 'Par', P: 'Par', S: 'Ch', D: 'Ch', C: 'Ch', B: 'Sib', Z: 'Sib', Sb: 'Sib', H: 'Spo', W: 'Spo', Sp: 'Spo' };
  const stepArb: fc.Arbitrary<KinStep> = fc
    .record({ code: fc.constantFrom(...CODES), age: fc.constantFrom<'e' | 'y' | 'u'>('e', 'y', 'u') })
    .map(({ code, age }) => (SIB.has(code) ? { code, age, personId: 'x' } : { code, personId: 'x' }));

  it('generalising any token of a path key still matches', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 7 }), fc.array(fc.nat(4)), (steps, choices) => {
        const tokens = steps.map((s, i) => {
          const exact = pathKey([s]);
          switch ((choices[i] ?? 0) % 5) {
            case 0:
              return exact;
            case 1:
              return s.code; // drop the age mark
            case 2:
              return ALIAS[s.code];
            case 3:
              return '*';
            default:
              return `(${exact}|${s.code === 'F' ? 'M' : 'F'})`;
          }
        });
        expect(matchPattern(tokens.join('.'), steps)).toBe(true);
        // One extra or one missing step never matches.
        expect(matchPattern([...tokens, '*'].join('.'), steps)).toBe(false);
        if (tokens.length > 1) expect(matchPattern(tokens.slice(1).join('.'), steps)).toBe(false);
      }),
      RUNS,
    );
  });

  it('a different code at any position does not match the exact key', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 6 }), fc.nat(), fc.constantFrom(...CODES), (steps, at, code) => {
        const i = at % steps.length;
        fc.pre(steps[i]!.code !== code);
        const changed = steps.map((s, k) => (k === i ? { ...s, code } : s));
        expect(matchPattern(pathKey(steps), changed)).toBe(false);
      }),
      RUNS,
    );
  });

  it('checkPattern never throws and agrees with matchPattern', () => {
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom('F', 'M', 'B', 'Z', 'b', 'S', 'p', 'e', 'y', 'u', '.', '(', ')', '|', '*', ' ', 'i', 'a', 'r', 'P', 'C', 'h', 'x'), maxLength: 12 }), (p) => {
        const err = checkPattern(p);
        if (err === null) expect(() => matchPattern(p, [])).not.toThrow();
        else {
          expect(typeof err).toBe('string');
          expect(() => matchPattern(p, [])).toThrow();
        }
      }),
      { numRuns: 1000 },
    );
  });
});
