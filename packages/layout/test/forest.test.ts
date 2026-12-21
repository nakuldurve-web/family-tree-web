import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Id } from '@ft/core';
import { layoutDescendants, layoutForest, LAYOUT_DEFAULTS } from '../src/index';
import { dagArb, pureTreeArb } from './arbitraries';
import { boxesOf, connected, drawnPersonIds, expectWellFormed, partnered, primaryOf, TreeBuilder } from './helpers';

const RUNS = { numRuns: Number(process.env.FC_RUNS ?? 150) };

/** Two unrelated families plus a marriage between them. */
function twoFamilies(): TreeBuilder {
  return (
    new TreeBuilder()
      // Family A: a1 + a2 → a3, a4; a3 marries b3 (from family B) → c1.
      .union('ua', 'a1', 'a2')
      .child('ua', 'a3')
      .child('ua', 'a4')
      // Family B: b1 + b2 → b3, b4.
      .union('ub', 'b1', 'b2')
      .child('ub', 'b3')
      .child('ub', 'b4')
      .union('uab', 'a3', 'b3')
      .child('uab', 'c1')
      // Family Z: not connected to anyone.
      .union('uz', 'z1', 'z2')
      .child('uz', 'z3')
  );
}

describe('layoutForest', () => {
  it('with one root is exactly layoutDescendants', () => {
    const t = twoFamilies();
    expect(layoutForest(t.state, ['a1'])).toEqual(layoutDescendants(t.state, 'a1'));
  });

  it('draws unrelated trees side by side with the tree gap, roots in generation 0', () => {
    const t = twoFamilies();
    const l = layoutForest(t.state, ['a1', 'z1'], { treeGap: 100 });
    expectWellFormed(l);
    expect(l.rootNodeId).toBe('p:a1');
    const a = layoutDescendants(t.state, 'a1');
    // Coordinates are relative to the first root box, so the next strip starts right of the first tree's right edge.
    const aWidth = a.bounds.maxX;
    const z1 = primaryOf(l, 'z1')!;
    expect(z1.generation).toBe(0);
    expect(primaryOf(l, 'a1')!.generation).toBe(0);
    const zLeft = Math.min(...l.nodes.filter((n) => n.personId?.startsWith('z')).map((n) => n.x));
    expect(zLeft).toBeCloseTo(aWidth + 100, 6);
    for (const id of ['a1', 'a2', 'a3', 'a4', 'b3', 'c1', 'z1', 'z2', 'z3']) expect(boxesOf(l, id).length, id).toBe(1);
    expect(connected(l, 'z1', 'z3')).toBe(true);
  });

  it('defaults the tree gap to three horizontal gaps', () => {
    const t = twoFamilies();
    const l = layoutForest(t.state, ['a1', 'z1']);
    const aWidth = layoutDescendants(t.state, 'a1').bounds.maxX;
    const zLeft = Math.min(...l.nodes.filter((n) => n.personId?.startsWith('z')).map((n) => n.x));
    expect(zLeft).toBeCloseTo(aWidth + 3 * LAYOUT_DEFAULTS.hGap, 6);
  });

  it('a married-in spouse keeps the primary box in the earlier tree; the later tree gets a linked duplicate and no repeated union', () => {
    const t = twoFamilies();
    const l = layoutForest(t.state, ['a1', 'b1']);
    expectWellFormed(l);
    const b3 = boxesOf(l, 'b3');
    expect(b3).toHaveLength(2);
    const primary = primaryOf(l, 'b3')!;
    const dup = b3.find((n) => n.duplicateOf)!;
    expect(dup.duplicateOf).toBe(primary.id);
    expect(primary.x).toBeLessThan(primaryOf(l, 'b1')!.x);
    expect(l.edges.some((e) => e.kind === 'same-person' && e.from === dup.id && e.to === primary.id)).toBe(true);
    // c1 hangs under a3 + b3 once, in the first tree.
    expect(boxesOf(l, 'c1')).toHaveLength(1);
    expect(partnered(l, 'a3', 'b3')).toBe(true);
    expect(l.nodes.filter((n) => n.unionId === 'uab')).toHaveLength(1);
    expect(connected(l, 'b1', 'b3')).toBe(true);
    expect(connected(l, 'b1', 'b4')).toBe(true);
  });

  it('skips a root already drawn as a descendant of an earlier root, and duplicate roots', () => {
    const t = twoFamilies();
    const l = layoutForest(t.state, ['a1', 'a3', 'a1', 'z1']);
    expectWellFormed(l);
    expect(boxesOf(l, 'a3')).toHaveLength(1);
    expect(boxesOf(l, 'a1')).toHaveLength(1);
    expect(l.edges.some((e) => e.kind === 'same-person')).toBe(false);
  });

  it('respects collapsed and maxDown like layoutDescendants', () => {
    const t = twoFamilies();
    const l = layoutForest(t.state, ['a1', 'z1'], { collapsed: ['a3'], maxDown: 5 });
    expect(boxesOf(l, 'c1')).toHaveLength(0);
    expect(primaryOf(l, 'a3')!.collapsedBranch).toBe(true);
    const shallow = layoutForest(t.state, ['a1', 'z1'], { maxDown: 0 });
    expect(primaryOf(shallow, 'a1')!.collapsedBranch).toBe(true);
    expect(primaryOf(shallow, 'z1')!.collapsedBranch).toBe(true);
    expect(boxesOf(shallow, 'z3')).toHaveLength(0);
  });

  it('rejects an empty root list and unknown roots', () => {
    const t = twoFamilies();
    expect(() => layoutForest(t.state, [])).toThrow(/at least one root/);
    expect(() => layoutForest(t.state, ['a1', 'nobody'])).toThrow(/not found/);
  });

  it('property: random families and root lists stay well formed and draw every descendant of every root', () => {
    fc.assert(
      fc.property(dagArb(30), fc.array(fc.nat(), { minLength: 1, maxLength: 4 }), ({ t, ids, links }, picks) => {
        const roots = picks.map((p) => ids[p % ids.length] as Id);
        const l = layoutForest(t.state, roots);
        expectWellFormed(l);
        const drawn = drawnPersonIds(l);
        // Every descendant of every root is drawn somewhere.
        const down = new Map<Id, Id[]>();
        for (const [c, p] of links) down.set(p, [...(down.get(p) ?? []), c]);
        const seen = new Set<Id>(roots);
        const queue = [...roots];
        while (queue.length) {
          const x = queue.shift() as Id;
          for (const c of down.get(x) ?? []) {
            if (seen.has(c)) continue;
            seen.add(c);
            queue.push(c);
          }
        }
        for (const id of seen) expect(drawn.has(id), id).toBe(true);
      }),
      RUNS,
    );
  });

  it('property: pure trees split at random roots never overlap, with one primary box per person', () => {
    fc.assert(
      fc.property(pureTreeArb(50), fc.array(fc.nat(), { maxLength: 3 }), ({ t, ids }, picks) => {
        const roots = ['p0', ...picks.map((p) => ids[p % ids.length] as Id)];
        const l = layoutForest(t.state, roots);
        expectWellFormed(l);
        for (const id of drawnPersonIds(l)) expect(l.nodes.filter((n) => n.personId === id && !n.duplicateOf), id).toHaveLength(1);
      }),
      RUNS,
    );
  });
});
