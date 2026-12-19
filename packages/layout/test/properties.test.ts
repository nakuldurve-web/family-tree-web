import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Id } from '@ft/core';
import { layoutAncestors, layoutDescendants, layoutHourglass, layoutNeighborhood, type LayoutOptions, type LayoutResult } from '../src/index';
import { dagArb, pureTreeArb, type Dag } from './arbitraries';
import { boxesOf, connected, drawnPersonIds, expectWellFormed } from './helpers';

const RUNS = { numRuns: Number(process.env.FC_RUNS ?? 150) };

describe('properties on random descendant trees (no pedigree collapse)', () => {
  it('descendants: no overlaps, ordered rows, every relationship in range has an edge, each person once', () => {
    fc.assert(
      fc.property(pureTreeArb(), fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }), ({ t, gen, links, ids }, maxDown) => {
        const l = layoutDescendants(t.state, 'p0', maxDown === undefined ? {} : { maxDown });
        expectWellFormed(l);
        const limit = maxDown ?? Infinity;
        for (const [c, p] of links) {
          if ((gen.get(c) as number) <= limit) expect(connected(l, p, c), `${p} -> ${c}`).toBe(true);
        }
        for (const id of ids) {
          const g = gen.get(id);
          const expected = g === undefined ? (gen.get(id.split('-')[1] as Id) as number) <= limit : g <= limit;
          expect(boxesOf(l, id).length, id).toBe(expected ? 1 : 0);
        }
        expect(l.edges.some((e) => e.kind === 'same-person')).toBe(false);
        // Children rows sit strictly below their parents.
        for (const n of l.nodes) if (n.personId && gen.has(n.personId)) expect(n.generation).toBe(gen.get(n.personId));
      }),
      RUNS,
    );
  });

  it('ancestors: every relationship of an ancestor within maxUp has an edge', () => {
    fc.assert(
      fc.property(pureTreeArb(), fc.nat(), fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }), ({ t, links, ids }, pick, maxUp) => {
        const root = ids[pick % ids.length] as Id;
        const l = layoutAncestors(t.state, root, maxUp === undefined ? {} : { maxUp });
        expectWellFormed(l);
        const depth = new Map<Id, number>([[root, 0]]);
        const queue = [root];
        while (queue.length) {
          const c = queue.shift() as Id;
          for (const [child, parent] of links) {
            if (child !== c || depth.has(parent)) continue;
            depth.set(parent, (depth.get(c) as number) + 1);
            queue.push(parent);
          }
        }
        for (const [c, p] of links) {
          const d = depth.get(c);
          if (d !== undefined && d < (maxUp ?? Infinity)) expect(connected(l, p, c), `${p} -> ${c}`).toBe(true);
        }
        for (const n of l.nodes) {
          if (n.personId) expect(n.generation).toBe(0 - (depth.get(n.personId) as number));
        }
      }),
      RUNS,
    );
  });

  it('hourglass and neighbourhood stay well formed', () => {
    fc.assert(
      fc.property(pureTreeArb(40), fc.nat(), fc.integer({ min: 0, max: 5 }), ({ t, ids }, pick, steps) => {
        const root = ids[pick % ids.length] as Id;
        expectWellFormed(layoutHourglass(t.state, root));
        expectWellFormed(layoutNeighborhood(t.state, root, steps));
      }),
      RUNS,
    );
  });
});

const optsArb = (ids: Id[]): fc.Arbitrary<LayoutOptions> =>
  fc.record(
    {
      maxUp: fc.integer({ min: 0, max: 6 }),
      maxDown: fc.integer({ min: 0, max: 6 }),
      collapsed: fc.subarray(ids, { maxLength: Math.min(4, ids.length) }),
      hiddenIds: fc.subarray(ids),
      includeNonBirth: fc.boolean(),
      nodeWidth: fc.integer({ min: 20, max: 200 }),
      hGap: fc.integer({ min: 0, max: 40 }),
      partnerGap: fc.integer({ min: 0, max: 40 }),
      vGap: fc.integer({ min: 0, max: 100 }),
    },
    { requiredKeys: [] },
  ).map(({ hiddenIds, ...rest }) => {
    const o: LayoutOptions = { ...rest };
    if (hiddenIds) {
      const h = new Set(hiddenIds);
      o.isHidden = (id) => h.has(id);
    }
    return o;
  });

const dagCase = fc.integer({ min: 1, max: 30 }).chain((size) =>
  dagArb(size).chain((dag) => fc.record({ dag: fc.constant(dag), pick: fc.nat(), steps: fc.integer({ min: 0, max: 6 }), opts: optsArb(dag.ids) })),
);

const everyLayout = (dag: Dag, root: Id, steps: number, opts: LayoutOptions): Record<string, LayoutResult> => ({
  descendants: layoutDescendants(dag.t.state, root, opts),
  ancestors: layoutAncestors(dag.t.state, root, opts),
  hourglass: layoutHourglass(dag.t.state, root, opts),
  neighborhood: layoutNeighborhood(dag.t.state, root, steps, opts),
});

describe('properties on arbitrary acyclic family data (pedigree collapse, remarriage, hidden, collapsed)', () => {
  it('every layout terminates, never overlaps, keeps rows ordered and links duplicates to their primary', () => {
    fc.assert(
      fc.property(dagCase, ({ dag, pick, steps, opts }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        for (const [name, l] of Object.entries(everyLayout(dag, root, steps, opts))) {
          try {
            expectWellFormed(l);
          } catch (e) {
            throw new Error(`${name}: ${(e as Error).message}`);
          }
          // Hidden persons never leak their ids, nor the ids of their unions.
          if (opts.isHidden) {
            const hidden = opts.isHidden;
            for (const n of l.nodes) {
              if (n.personId !== undefined) expect(hidden(n.personId)).toBe(false);
              if (n.unionId !== undefined) for (const p of dag.t.state.unions[n.unionId]!.partners) expect(hidden(p)).toBe(false);
              if (n.kind === 'hidden') expect(n.duplicateOf).toBeUndefined();
            }
          }
        }
      }),
      RUNS,
    );
  });

  it('is deterministic, also when records are inserted in another order', () => {
    fc.assert(
      fc.property(dagCase, ({ dag, pick, steps, opts }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const a = everyLayout(dag, root, steps, opts);
        expect(everyLayout(dag, root, steps, opts)).toEqual(a);
        const s = dag.t.state;
        const shuffled = { ...dag, t: { state: { ...s, persons: rev(s.persons), parentLinks: rev(s.parentLinks), unions: rev(s.unions) } } } as unknown as Dag;
        expect(everyLayout(shuffled, root, steps, opts)).toEqual(a);
      }),
      { numRuns: Math.ceil(RUNS.numRuns / 2) },
    );
  });

  it('neighbourhood draws only persons within the step limit', () => {
    fc.assert(
      fc.property(dagCase, ({ dag, pick, steps, opts }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const include = opts.includeNonBirth !== false;
        const adj = new Map<Id, Set<Id>>();
        const add = (a: Id, b: Id): void => {
          if (!adj.has(a)) adj.set(a, new Set());
          adj.get(a)!.add(b);
        };
        for (const [c, p, k] of dag.links) {
          if (!include && k !== 'birth' && k !== 'unknown') continue;
          add(c, p);
          add(p, c);
        }
        for (const u of Object.values(dag.t.state.unions)) {
          add(u.partners[0], u.partners[1]);
          add(u.partners[1], u.partners[0]);
        }
        const dist = new Map<Id, number>([[root, 0]]);
        const q = [root];
        while (q.length) {
          const x = q.shift() as Id;
          for (const y of adj.get(x) ?? []) {
            if (!dist.has(y)) {
              dist.set(y, (dist.get(x) as number) + 1);
              q.push(y);
            }
          }
        }
        const l = layoutNeighborhood(dag.t.state, root, steps, opts);
        for (const id of drawnPersonIds(l)) expect(dist.get(id)! <= steps, id).toBe(true);
        // Parents, partners and children are always drawn when visible and within limits.
        if (steps >= 1 && !opts.isHidden && !(opts.collapsed ?? []).includes(root)) {
          for (const [c, p, k] of dag.links) {
            if (!include && k !== 'birth' && k !== 'unknown') continue;
            if (c === root && (opts.maxUp ?? 1) >= 1) expect(drawnPersonIds(l).has(p)).toBe(true);
            if (p === root && (opts.maxDown ?? 1) >= 1) expect(drawnPersonIds(l).has(c)).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });
});

describe('relationships on arbitrary acyclic data (no limits, nothing hidden)', () => {
  const linkedDag = fc.integer({ min: 1, max: 30 }).chain((size) => dagArb(size).chain((dag) => fc.record({ dag: fc.constant(dag), pick: fc.nat() })));

  it('descendants: every link from a descendant (or the root) to a child has an edge', () => {
    fc.assert(
      fc.property(linkedDag, ({ dag, pick }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const desc = new Set<Id>([root]);
        for (let changed = true; changed; ) {
          changed = false;
          for (const [c, p] of dag.links) if (desc.has(p) && !desc.has(c)) changed = desc.add(c) !== undefined;
        }
        const l = layoutDescendants(dag.t.state, root);
        for (const [c, p] of dag.links) if (desc.has(p)) expect(connected(l, p, c), `${p} -> ${c}`).toBe(true);
      }),
      RUNS,
    );
  });

  it('ancestors: every drawn person is joined to each of their parents', () => {
    fc.assert(
      fc.property(linkedDag, ({ dag, pick }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const l = layoutAncestors(dag.t.state, root);
        const drawn = drawnPersonIds(l);
        for (const [c, p] of dag.links) if (drawn.has(c)) expect(connected(l, p, c), `${p} -> ${c}`).toBe(true);
      }),
      RUNS,
    );
  });

  it('the generator exercises pedigree collapse', () => {
    const samples = fc.sample(linkedDag, { numRuns: 300, seed: 42 });
    const withDup = samples.filter(({ dag, pick }) => {
      const root = dag.ids[pick % dag.ids.length] as Id;
      return [layoutDescendants(dag.t.state, root), layoutAncestors(dag.t.state, root)].some((l) => l.edges.some((e) => e.kind === 'same-person'));
    });
    expect(withDup.length).toBeGreaterThan(10);
  });
});

function rev<T>(rec: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).reverse());
}
