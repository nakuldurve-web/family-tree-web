import fc from 'fast-check';
import type { Id, ParentLinkKind } from '@ft/core';
import { TreeBuilder } from './builder';

export interface PureTree {
  t: TreeBuilder;
  /** Line persons (descendants of p0) with their generation. */
  gen: Map<Id, number>;
  /** Every parent link as [child, parent, kind]. */
  links: Array<[Id, Id, ParentLinkKind]>;
  ids: Id[];
}

const kindArb = fc.constantFrom<ParentLinkKind>('birth', 'birth', 'birth', 'adoptive', 'step', 'unknown');

/**
 * A descendant tree of p0 with married-in partners (who have no parents of
 * their own), so there is no pedigree collapse: every person is reached once.
 */
export const pureTreeArb = (maxSize = 60): fc.Arbitrary<PureTree> =>
  fc
    .array(
      fc.record({
        parent: fc.nat(),
        mode: fc.constantFrom('single', 'u0', 'u0', 'u1', 'u2'),
        kind: kindArb,
        rank: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
        year: fc.option(fc.integer({ min: 1900, max: 2010 }), { nil: undefined }),
      }),
      { maxLength: maxSize },
    )
    .map((steps) => {
      const t = new TreeBuilder().person('p0');
      const gen = new Map<Id, number>([['p0', 0]]);
      const line: Id[] = ['p0'];
      const spouses = new Map<Id, number>();
      const links: Array<[Id, Id, ParentLinkKind]> = [];
      const ids: Id[] = ['p0'];
      steps.forEach((s, i) => {
        const parent = line[s.parent % line.length] as Id;
        const child = `p${i + 1}`;
        t.person(child);
        ids.push(child);
        const extra = s.rank !== undefined ? { siblingRank: s.rank } : {};
        if (s.mode === 'single') {
          t.link(child, parent, s.kind, extra);
          links.push([child, parent, s.kind]);
        } else {
          const k = Number(s.mode.slice(1));
          const have = spouses.get(parent) ?? 0;
          for (let j = have; j <= k; j++) {
            t.union(`u-${parent}-${j}`, parent, `s-${parent}-${j}`, { order: { [parent]: j + 1 } });
            ids.push(`s-${parent}-${j}`);
          }
          spouses.set(parent, Math.max(have, k + 1));
          t.child(`u-${parent}-${k}`, child, extra, s.kind);
          links.push([child, parent, s.kind], [child, `s-${parent}-${k}`, s.kind]);
        }
        if (s.year !== undefined) t.born(child, s.year);
        gen.set(child, (gen.get(parent) as number) + 1);
        line.push(child);
      });
      return { t, gen, links, ids };
    });

export interface Dag {
  t: TreeBuilder;
  ids: Id[];
  links: Array<[Id, Id, ParentLinkKind]>;
}

const extraKindArb = fc.constantFrom<ParentLinkKind>('step', 'step', 'adoptive', 'foster', 'dattak');

/**
 * Arbitrary acyclic family data: parents always come earlier in id order (so
 * nobody is their own ancestor), at most two birth parents, plus random
 * non-birth links and random unions (cousin marriages, remarriages, unions
 * across generations, the same couple married twice), so pedigree collapse
 * and odd shapes are common. With `extraLinks` (default on) a child may also
 * get a step/adoptive/foster parent on top of their birth parents.
 */
export const dagArb = (maxSize = 30, { extraLinks = true }: { extraLinks?: boolean } = {}): fc.Arbitrary<Dag> =>
  fc
    .record({
      n: fc.integer({ min: 1, max: maxSize }),
      parents: fc.array(
        fc.tuple(fc.nat(), fc.nat(), fc.nat(), kindArb, fc.boolean(), fc.option(fc.tuple(fc.nat(), extraKindArb), { nil: undefined })),
        { maxLength: maxSize },
      ),
      unions: fc.array(fc.tuple(fc.nat(), fc.nat(), fc.boolean()), { maxLength: maxSize }),
    })
    .map(({ n, parents, unions }) => {
      const t = new TreeBuilder();
      const ids = Array.from({ length: n }, (_, i) => `d${i}`);
      for (const id of ids) t.person(id);
      const links: Array<[Id, Id, ParentLinkKind]> = [];
      const unionIds = new Map<string, Id>();
      let un = 0;
      const unionOf = (a: Id, b: Id): Id => {
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        let u = unionIds.get(key);
        if (!u) {
          u = `du${un++}`;
          unionIds.set(key, u);
          t.union(u, a, b);
        }
        return u;
      };
      for (const [a, b, twice] of unions) {
        const x = ids[a % n] as Id;
        const y = ids[b % n] as Id;
        if (x === y) continue;
        unionOf(x, y);
        // The same couple married again (a second union record between them).
        if (twice) t.union(`du${un++}`, x, y, { status: 'current' });
      }
      const used = new Set<string>();
      parents.forEach(([c, p1, p2, kind, tagUnion, extra]) => {
        const ci = 1 + (c % Math.max(1, n - 1));
        if (ci >= n) return;
        const child = ids[ci] as Id;
        const a = ids[p1 % ci] as Id;
        const b = ids[p2 % ci] as Id;
        if (used.has(child)) return;
        used.add(child);
        const mine = new Set<Id>();
        if (a !== b && kind === 'birth') {
          const ex = tagUnion ? { unionId: unionOf(a, b) } : {};
          t.link(child, a, 'birth', ex).link(child, b, 'birth', ex);
          links.push([child, a, 'birth'], [child, b, 'birth']);
          mine.add(a).add(b);
        } else {
          t.link(child, a, kind);
          links.push([child, a, kind]);
          mine.add(a);
        }
        if (extraLinks && extra) {
          const s = ids[extra[0] % ci] as Id;
          if (!mine.has(s)) {
            t.link(child, s, extra[1]);
            links.push([child, s, extra[1]]);
          }
        }
      });
      return { t, ids, links };
    });
