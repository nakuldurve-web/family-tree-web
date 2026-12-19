/**
 * findPaths against a brute-force enumerator of simple paths on small random graphs: results
 * are valid simple paths in non-decreasing length, and they are exactly the shortest ones
 * (no shorter path is skipped for a longer one).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph, findPaths, type GraphStep, type OpBody, type TreeState } from '../src/index';
import { OpError, applyOp } from '../src/index';
import { base, ctx, link, person, put, union } from './helpers';

function buildGraph(n: number, edges: Array<{ kind: 'link' | 'union'; a: number; b: number }>): TreeState {
  let s = base();
  for (let i = 0; i < n; i++) s = applyOp(s, put('person', person(`p${i}`)), ctx()).state;
  edges.forEach((e, i) => {
    const body: OpBody = e.kind === 'link' ? put('parentLink', link(`l${i}`, `p${e.a}`, `p${e.b}`, 'step')) : put('union', union(`u${i}`, `p${e.a}`, `p${e.b}`));
    try {
      s = applyOp(s, body, ctx()).state;
    } catch (err) {
      if (!(err instanceof OpError)) throw err;
    }
  });
  return s;
}

function bruteForce(s: TreeState, from: string, to: string, maxDepth: number): GraphStep[][] {
  const g = createGraph(s);
  const out: GraphStep[][] = [];
  const walk = (v: string, path: GraphStep[], seen: Set<string>): void => {
    if (v === to) {
      out.push([...path]);
      return;
    }
    if (path.length === maxDepth) return;
    const steps: GraphStep[] = [
      ...g.parentsOf(v).map((x) => ({ kind: 'parent' as const, personId: x.personId, linkKind: x.link.kind })),
      ...g.childrenOf(v).map((x) => ({ kind: 'child' as const, personId: x.personId, linkKind: x.link.kind })),
      ...g.spousesOf(v).map((x) => ({ kind: 'spouse' as const, personId: x.personId, unionId: x.union.id })),
    ];
    for (const st of steps) {
      if (seen.has(st.personId)) continue;
      seen.add(st.personId);
      path.push(st);
      walk(st.personId, path, seen);
      path.pop();
      seen.delete(st.personId);
    }
  };
  walk(from, [], new Set([from]));
  return out;
}

const key = (steps: GraphStep[]): string => JSON.stringify(steps);

describe('findPaths property', () => {
  it('returns the shortest simple paths, all of them when they fit', () => {
    const edge = fc.record({ kind: fc.constantFrom('link' as const, 'union' as const), a: fc.nat(6), b: fc.nat(6) });
    fc.assert(
      fc.property(fc.array(edge, { maxLength: 14 }), fc.nat(6), fc.nat(6), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 5 }), (edges, f, t, maxPaths, maxDepth) => {
        const s = buildGraph(7, edges);
        const from = `p${f}`;
        const to = `p${t}`;
        if (from === to) return;
        const got = findPaths(s, from, to, { maxPaths, maxDepth });
        const all = bruteForce(s, from, to, maxDepth);
        const allKeys = new Set(all.map(key));
        const lengths = all.map((p) => p.length).sort((a, b) => a - b);
        expect(got.length).toBe(Math.min(maxPaths, all.length));
        got.forEach((p, i) => {
          expect(allKeys.has(key(p.steps)), 'not a simple path of the graph').toBe(true);
          expect(p.steps.length).toBe(lengths[i]);
        });
        expect(new Set(got.map((p) => key(p.steps))).size).toBe(got.length);
      }),
      { numRuns: 400 },
    );
  });
});

describe('internal Gregorian day arithmetic', () => {
  it('daysFromCivil/civilFromDays agree with Date.UTC and invert each other', async () => {
    const { daysFromCivil, civilFromDays, daysInMonth } = await import('../src/internal/dates');
    fc.assert(
      fc.property(fc.integer({ min: -3000, max: 9999 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 31 }), (y, m, d0) => {
        const d = Math.min(d0, daysInMonth(y, m));
        const dt = new Date(0);
        dt.setUTCFullYear(y, m - 1, d);
        dt.setUTCHours(0, 0, 0, 0);
        expect(daysFromCivil(y, m, d)).toBe(Math.round(dt.getTime() / 86_400_000));
        expect(civilFromDays(daysFromCivil(y, m, d))).toEqual({ year: y, month: m, day: d });
        const last = new Date(0);
        last.setUTCFullYear(y, m, 0); // day 0 of the next month = last day of month m
        expect(daysInMonth(y, m)).toBe(last.getUTCDate());
      }),
      { numRuns: 2000 },
    );
  });
});
