import { describe, expect, it } from 'vitest';
import type { Id } from '@ft/core';
import { layoutDescendants, layoutForest, layoutHourglass, layoutNeighborhood, visibleIn } from '../src/index';
import { TreeBuilder } from './builder';
import { overlappingPairs } from './helpers';

/** Deterministic pseudo-random numbers (LCG), so the fixture is the same on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A family of `size` persons descending from p0: about two thirds married, 0–5 children per couple. */
function bigFamily(size: number, seed = 7): { t: TreeBuilder; ids: Id[] } {
  const rand = rng(seed);
  const t = new TreeBuilder().person('p0');
  const ids: Id[] = ['p0'];
  const queue: Id[] = ['p0'];
  let n = 1;
  let u = 0;
  while (queue.length && n < size) {
    const p = queue.shift() as Id;
    const married = rand() < 0.7;
    let unionId: Id | undefined;
    if (married && n < size) {
      unionId = `u${u++}`;
      t.union(unionId, p, `p${n}`);
      ids.push(`p${n++}`);
    }
    const kids = Math.floor(rand() * 6);
    for (let k = 0; k < kids && n < size; k++) {
      const c = `p${n++}`;
      t.person(c);
      ids.push(c);
      if (unionId) t.child(unionId, c, { siblingRank: k + 1 });
      else t.link(c, p, 'birth', { siblingRank: k + 1 });
      if (rand() < 0.5) t.born(c, 1900 + Math.floor(rand() * 100));
      queue.push(c);
    }
    if (queue.length === 0 && n < size) queue.push(ids[Math.floor(rand() * ids.length)] as Id);
  }
  return { t, ids };
}

describe('performance', () => {
  const { t, ids } = bigFamily(5000);

  it('builds a 5,000-person fixture', () => {
    expect(ids.length).toBe(5000);
    expect(Object.keys(t.state.persons).length).toBe(5000);
  });

  it('lays out the descendants of a 5,000-person tree in under a second', () => {
    const start = performance.now();
    const l = layoutDescendants(t.state, 'p0');
    const ms = performance.now() - start;
    expect(ms).toBeLessThan(1000);
    expect(l.nodes.filter((n) => n.kind === 'person').length).toBeGreaterThanOrEqual(4900);
    expect(overlappingPairs(l)).toEqual([]);
    // Virtualised rendering: a screen-sized viewport selects a small slice quickly.
    const s2 = performance.now();
    const v = visibleIn(l, { x: 0, y: 0, width: 1920, height: 1080 });
    expect(performance.now() - s2).toBeLessThan(50);
    expect(v.nodes.length).toBeLessThan(l.nodes.length / 10);
  });

  it('lays out a forest over the 5,000-person tree in under a second', () => {
    const start = performance.now();
    const l = layoutForest(t.state, ['p0', 'p1', 'p40', 'p400']);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(l.nodes.filter((n) => n.kind === 'person' && !n.duplicateOf).length).toBeGreaterThanOrEqual(4900);
    expect(overlappingPairs(l)).toEqual([]);
  });

  it('handles a 5,000-generation chain without recursion limits', () => {
    const chain = new TreeBuilder().person('c0');
    for (let i = 1; i < 5000; i++) chain.person(`c${i}`).link(`c${i}`, `c${i - 1}`);
    const start = performance.now();
    const d = layoutDescendants(chain.state, 'c0');
    const h = layoutHourglass(chain.state, 'c2500');
    expect(performance.now() - start).toBeLessThan(2000);
    expect(d.nodes).toHaveLength(5000);
    expect(h.nodes).toHaveLength(5000);
  });

  it('keeps hourglass and neighbourhood views of the big tree fast', () => {
    const start = performance.now();
    layoutHourglass(t.state, 'p0');
    layoutNeighborhood(t.state, ids[2500] as Id, 6);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
