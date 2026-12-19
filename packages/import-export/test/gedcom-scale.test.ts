/**
 * Large trees: export and import must scale roughly linearly (the plan targets
 * 5,000 people per tree, and GEDCOM files from other tools can be far larger).
 * Timing ratios, not absolute times, so slow machines do not fail the test.
 */
import { describe, expect, it } from 'vitest';
import { emptyTree, type TreeState } from '@ft/core';
import { exportGedcom, importGedcom } from '../src';
import { NOW, OWNER, counterIds } from './helpers';

/** n people: couples in the first half, two children per couple in the second. */
function bigTree(n: number): TreeState {
  const s = emptyTree({ name: 'Big' }, OWNER, NOW);
  for (let i = 0; i < n; i++) {
    s.persons[`p${i}`] = { id: `p${i}`, sex: i % 2 ? 'female' : 'male', living: 'unknown', createdBy: OWNER, createdAt: NOW };
    s.names[`n${i}`] = { id: `n${i}`, personId: `p${i}`, kind: 'birth', script: 'Latn', primary: true, parts: [{ type: 'given', value: `G${i}` }] };
  }
  let l = 0;
  const half = Math.floor(n / 2);
  for (let i = 0; i + 1 < half; i += 2) {
    const u = `u${i}`;
    s.unions[u] = { id: u, partners: [`p${i}`, `p${i + 1}`], kind: 'marriage', status: 'current' };
    for (const c of [half + i, half + i + 1]) {
      for (const parent of [`p${i}`, `p${i + 1}`]) s.parentLinks[`l${++l}`] = { id: `l${l}`, childId: `p${c}`, parentId: parent, kind: 'birth', unionId: u };
    }
  }
  return s;
}

function timeOf(f: () => void): number {
  const t = performance.now();
  f();
  return performance.now() - t;
}

describe('GEDCOM at scale', () => {
  it('exports and imports in time roughly linear in the tree size', () => {
    const small = bigTree(1500);
    const large = bigTree(12000);
    const run = (s: TreeState) => {
      let text = '';
      const exp = timeOf(() => {
        text = exportGedcom(s, { version: '7.0', now: NOW });
      });
      const imp = timeOf(() => importGedcom(text, { owner: OWNER, now: NOW, treeName: 'x', newId: counterIds() }));
      return { exp, imp, text };
    };
    // Best of three for each size, after a warm-up, so a pause on a busy machine does not skew the ratio.
    const best = (s: TreeState) => {
      const runs = [run(s), run(s), run(s)];
      return { exp: Math.min(...runs.map((r) => r.exp)), imp: Math.min(...runs.map((r) => r.imp)), text: (runs[0] as { text: string }).text };
    };
    run(small);
    const a = best(small);
    const b = best(large);
    expect(b.text.split('\n0 @I').length - 1).toBe(12000);
    // 8 times the people: linear work is ~8x; the old per-person scan of every family was ~60x.
    expect(b.exp / Math.max(a.exp, 1)).toBeLessThan(25);
    expect(b.imp / Math.max(a.imp, 1)).toBeLessThan(25);
  }, 120_000);
});
