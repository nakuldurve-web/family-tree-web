/*
 * Properties on trees built through core's own op pipeline (applyOp), so the
 * layouts are checked against exactly the data core accepts: validated
 * records, no parent cycles, at most two birth parents, soft deletions and
 * restores. Rejected ops (OpError) are skipped, as a client would.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyOp, emptyTree, OpError, type Id, type OpBody, type ParentLinkKind, type TreeState } from '@ft/core';
import { layoutAncestors, layoutDescendants, layoutHourglass, layoutNeighborhood } from '../src/index';
import { connected, drawnPersonIds, expectTruthful, expectWellFormed } from './helpers';

const RUNS = { numRuns: Number(process.env.FC_RUNS ?? 100) };
const NOW = 1_700_000_000_000;

type Step =
  | { t: 'person'; sex: 'female' | 'male' | 'unknown' }
  | { t: 'link'; child: number; parent: number; free: boolean; kind: ParentLinkKind; rank: number | undefined; union: number | undefined }
  | { t: 'union'; a: number; b: number; order: number | undefined }
  | { t: 'delete'; entity: 'person' | 'parentLink' | 'union'; pick: number }
  | { t: 'restore'; entity: 'person' | 'parentLink' | 'union'; pick: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant('person' as const), sex: fc.constantFrom('female' as const, 'male' as const, 'unknown' as const) }) },
  {
    weight: 6,
    arbitrary: fc.record({
      t: fc.constant('link' as const),
      child: fc.nat(),
      parent: fc.nat(),
      // Mostly a parent created before the child (so core accepts it); sometimes any pair, which core may reject as a cycle.
      free: fc.boolean().chain((b) => (b ? fc.boolean() : fc.constant(false))),
      kind: fc.constantFrom<ParentLinkKind>('birth', 'birth', 'birth', 'adoptive', 'step', 'foster', 'unknown'),
      rank: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
      union: fc.option(fc.nat(), { nil: undefined }),
    }),
  },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('union' as const), a: fc.nat(), b: fc.nat(), order: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('delete' as const), entity: fc.constantFrom('person' as const, 'parentLink' as const, 'union' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('restore' as const), entity: fc.constantFrom('person' as const, 'parentLink' as const, 'union' as const), pick: fc.nat() }) },
);

function build(steps: Step[]): { state: TreeState; ids: Id[] } {
  let state = emptyTree({ name: 'core-built' }, 'u-owner', NOW);
  const ctx = { actor: 'u-owner', now: NOW };
  // Ids of records core accepted (deleted ones included, so restores can find them).
  const ids: Id[] = [];
  const unions: Id[] = [];
  const links: Id[] = [];
  let n = 0;
  const pick = <T>(xs: readonly T[], i: number): T | undefined => (xs.length ? xs[i % xs.length] : undefined);
  for (const s of steps) {
    let body: OpBody | undefined;
    let accepted: (() => void) | undefined;
    if (s.t === 'person') {
      const id = `p${n++}`;
      body = { type: 'entity.put', entity: 'person', value: { id, sex: s.sex, living: 'living', createdBy: 'u-owner', createdAt: NOW } };
      accepted = () => ids.push(id);
    } else if (s.t === 'link') {
      if (ids.length < 2) continue;
      const ci = 1 + (s.child % (ids.length - 1));
      const child = ids[ci] as Id;
      const parent = ids[s.free ? s.parent % ids.length : s.parent % ci] as Id;
      const id = `l${n++}`;
      // Tag with one of the parent's active unions (core requires the parent to be a partner of it).
      const own = Object.values(state.unions).filter((u) => u.deletedAt === undefined && u.partners.includes(parent));
      const unionId = s.union === undefined ? undefined : pick(own, s.union)?.id;
      body = {
        type: 'entity.put',
        entity: 'parentLink',
        value: { id, childId: child, parentId: parent, kind: s.kind, ...(s.rank !== undefined ? { siblingRank: s.rank } : {}), ...(unionId ? { unionId } : {}) },
      };
      accepted = () => links.push(id);
    } else if (s.t === 'union') {
      const a = pick(ids, s.a);
      const b = pick(ids, s.b);
      if (!a || !b) continue;
      const id = `u${n++}`;
      body = { type: 'entity.put', entity: 'union', value: { id, partners: [a, b], kind: 'marriage', status: 'current', ...(s.order ? { order: { [a]: s.order } } : {}) } };
      accepted = () => unions.push(id);
    } else {
      const pool = s.entity === 'person' ? ids : s.entity === 'union' ? unions : links;
      const id = pick(pool, s.pick);
      if (!id) continue;
      body = s.t === 'delete' ? { type: 'entity.delete', entity: s.entity, id } : { type: 'entity.restore', entity: s.entity, id };
    }
    try {
      state = applyOp(state, body, ctx).state;
      accepted?.();
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
    }
  }
  return { state, ids: ids.filter((id) => state.persons[id]?.deletedAt === undefined) };
}

// `size: 'max'` so sequences are long enough to grow real families (the default bias keeps arrays tiny).
const treeArb = fc.array(stepArb, { minLength: 10, maxLength: 120, size: 'max' }).map(build).filter(({ ids }) => ids.length > 0);

describe('layouts of trees built through core ops', () => {
  it('are well formed, deterministic and never draw deleted records', () => {
    fc.assert(
      fc.property(treeArb, fc.nat(), fc.integer({ min: 0, max: 5 }), ({ state, ids }, p, steps) => {
        const root = ids[p % ids.length] as Id;
        const before = structuredClone(state);
        const all = {
          descendants: layoutDescendants(state, root),
          ancestors: layoutAncestors(state, root),
          hourglass: layoutHourglass(state, root),
          neighborhood: layoutNeighborhood(state, root, steps),
        };
        expect(state).toEqual(before);
        for (const [name, l] of Object.entries(all)) {
          try {
            expectWellFormed(l);
            expectTruthful(l, state);
          } catch (e) {
            throw new Error(`${name}: ${(e as Error).message}`);
          }
          for (const id of drawnPersonIds(l)) expect(state.persons[id]?.deletedAt, `${name} draws deleted ${id}`).toBeUndefined();
          for (const n of l.nodes) if (n.unionId) expect(state.unions[n.unionId]?.deletedAt).toBeUndefined();
        }
        expect(layoutNeighborhood(structuredClone(state), root, steps)).toEqual(all.neighborhood);
      }),
      RUNS,
    );
  });

  it('draw every active parent link of the people they expand', () => {
    fc.assert(
      fc.property(treeArb, fc.nat(), ({ state, ids }, p) => {
        const root = ids[p % ids.length] as Id;
        const active = Object.values(state.parentLinks).filter(
          (l) => l.deletedAt === undefined && state.persons[l.childId]?.deletedAt === undefined && state.persons[l.parentId]?.deletedAt === undefined,
        );
        const desc = new Set<Id>([root]);
        for (let changed = true; changed; ) {
          changed = false;
          for (const l of active) if (desc.has(l.parentId) && !desc.has(l.childId)) changed = desc.add(l.childId) !== undefined;
        }
        const d = layoutDescendants(state, root);
        for (const l of active) if (desc.has(l.parentId)) expect(connected(d, l.parentId, l.childId), `${l.parentId} -> ${l.childId}`).toBe(true);
        const a = layoutAncestors(state, root);
        const drawn = drawnPersonIds(a);
        for (const l of active) if (drawn.has(l.childId)) expect(connected(a, l.parentId, l.childId), `${l.parentId} -> ${l.childId}`).toBe(true);
      }),
      RUNS,
    );
  });
});
