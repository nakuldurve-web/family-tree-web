import { describe, expect, it } from 'vitest';
import { layoutNeighborhood, type LayoutResult } from '../src/index';
import { TreeBuilder, connected, drawnPersonIds, expectWellFormed, partnered, primaryOf } from './helpers';

const cx = (l: LayoutResult, pid: string): number => {
  const n = primaryOf(l, pid);
  if (!n) throw new Error(`${pid} not drawn`);
  return n.x + n.width / 2;
};

/**
 * Distances from "me": dad mum w kid = 1; gf gm mgf mgm sis halfsib stepmum wf wm kw gk = 2;
 * ggf ggm uncle halfuncle gf2 sh niece = 3; aunt cousin = 4.
 */
const family = (): TreeBuilder =>
  new TreeBuilder()
    .person('dad', { sex: 'male' })
    .person('mum', { sex: 'female' })
    .person('gf', { sex: 'male' })
    .person('gm', { sex: 'female' })
    .union('ugg', 'ggf', 'ggm')
    .child('ugg', 'gf')
    .union('ug', 'gf', 'gm', { order: { gf: 1 } })
    .child('ug', 'dad', { siblingRank: 2 })
    .child('ug', 'uncle', { siblingRank: 1 })
    .union('ug2', 'gf', 'gf2', { order: { gf: 2 } })
    .child('ug2', 'halfuncle')
    .union('up', 'dad', 'mum', { order: { dad: 1 } })
    .child('up', 'me', { siblingRank: 2 })
    .child('up', 'sis', { siblingRank: 1 })
    .union('us', 'dad', 'stepmum', { order: { dad: 2 } })
    .child('us', 'halfsib')
    .union('um', 'mgf', 'mgm')
    .child('um', 'mum')
    .union('uw', 'me', 'w')
    .child('uw', 'kid')
    .union('uk', 'kid', 'kw')
    .child('uk', 'gk')
    .union('uwp', 'wf', 'wm')
    .child('uwp', 'w')
    .union('ush', 'sis', 'sh')
    .child('ush', 'niece')
    .union('uu', 'uncle', 'aunt')
    .child('uu', 'cousin');

const DIST: Record<string, number> = {
  me: 0,
  dad: 1, mum: 1, w: 1, kid: 1,
  gf: 2, gm: 2, mgf: 2, mgm: 2, sis: 2, halfsib: 2, stepmum: 2, wf: 2, wm: 2, kw: 2, gk: 2,
  ggf: 3, ggm: 3, uncle: 3, halfuncle: 3, gf2: 3, sh: 3, niece: 3,
  aunt: 4, cousin: 4,
};

describe('layoutNeighborhood', () => {
  it('with 0 steps draws only the root', () => {
    const l = layoutNeighborhood(family().state, 'me', 0);
    expect([...drawnPersonIds(l)]).toEqual(['me']);
    expect(l.edges).toEqual([]);
  });

  it('with 1 step draws parents, partners and children but not siblings', () => {
    const l = layoutNeighborhood(family().state, 'me', 1);
    expectWellFormed(l);
    expect([...drawnPersonIds(l)].sort()).toEqual(['dad', 'kid', 'me', 'mum', 'w']);
    expect(connected(l, 'dad', 'me')).toBe(true);
    expect(connected(l, 'w', 'kid')).toBe(true);
    expect(primaryOf(l, 'dad')?.collapsedBranch).toBe(true);
    expect(primaryOf(l, 'kid')?.collapsedBranch).toBe(true);
  });

  it('with 2 steps adds siblings beside the root, grandparents, step-parents, in-laws and grandchildren', () => {
    const l = layoutNeighborhood(family().state, 'me', 2);
    expectWellFormed(l);
    const drawn = drawnPersonIds(l);
    expect([...drawn].sort()).toEqual(Object.keys(DIST).filter((k) => DIST[k]! <= 2).sort());
    // Siblings stand in the root's row, in birth order (sis is the eldest).
    expect(primaryOf(l, 'sis')!.generation).toBe(0);
    expect(primaryOf(l, 'halfsib')!.generation).toBe(0);
    expect(cx(l, 'sis')).toBeLessThan(cx(l, 'me'));
    expect(connected(l, 'dad', 'sis')).toBe(true);
    expect(connected(l, 'mum', 'sis')).toBe(true);
    // The half-sibling hangs from dad's union with the step-mother, drawn beside dad.
    expect(l.edges.find((e) => e.to === 'p:halfsib')?.from).toBe('u:us');
    expect(connected(l, 'mum', 'halfsib')).toBe(false);
    expect(primaryOf(l, 'stepmum')!.generation).toBe(-1);
    expect(partnered(l, 'dad', 'stepmum')).toBe(true);
    // In-laws: the partner's parents, above the partner's side.
    expect(primaryOf(l, 'wf')!.generation).toBe(-1);
    expect(connected(l, 'wf', 'w')).toBe(true);
    expect(connected(l, 'wm', 'w')).toBe(true);
    expect(Math.min(cx(l, 'wf'), cx(l, 'wm'))).toBeGreaterThan(Math.max(cx(l, 'dad'), cx(l, 'mum')));
    expect(connected(l, 'kid', 'gk')).toBe(true);
    expect(partnered(l, 'kid', 'kw')).toBe(true);
  });

  it('with 3 steps adds aunts/uncles beside the parents and the siblings’ families', () => {
    const l = layoutNeighborhood(family().state, 'me', 3);
    expectWellFormed(l);
    const drawn = drawnPersonIds(l);
    for (const k of ['ggf', 'ggm', 'uncle', 'halfuncle', 'gf2', 'sh', 'niece']) expect(drawn.has(k), k).toBe(true);
    expect(primaryOf(l, 'uncle')!.generation).toBe(-1);
    // Dad's siblings stand on dad's outer side (away from mum).
    expect(cx(l, 'uncle')).toBeLessThan(cx(l, 'dad'));
    expect(connected(l, 'gf', 'uncle')).toBe(true);
    expect(connected(l, 'gm', 'uncle')).toBe(true);
    expect(l.edges.find((e) => e.to === 'p:halfuncle')?.from).toBe('u:ug2');
    expect(partnered(l, 'gf', 'gf2')).toBe(true);
    expect(connected(l, 'sis', 'niece')).toBe(true);
    expect(connected(l, 'sh', 'niece')).toBe(true);
  });

  it('never draws anyone beyond the step limit', () => {
    for (let steps = 0; steps <= 6; steps++) {
      const l = layoutNeighborhood(family().state, 'me', steps);
      expectWellFormed(l);
      for (const id of drawnPersonIds(l)) expect(DIST[id]!, `${id} at ${steps} steps`).toBeLessThanOrEqual(steps);
    }
  });

  it('treats negative, fractional and NaN step counts sanely', () => {
    expect([...drawnPersonIds(layoutNeighborhood(family().state, 'me', -3))]).toEqual(['me']);
    expect([...drawnPersonIds(layoutNeighborhood(family().state, 'me', Number.NaN))]).toEqual(['me']);
    expect(drawnPersonIds(layoutNeighborhood(family().state, 'me', 1.9)).has('sis')).toBe(false);
    const all = layoutNeighborhood(family().state, 'me', Infinity);
    expectWellFormed(all);
    expect(drawnPersonIds(all).has('niece')).toBe(true);
  });

  it('hides hidden people unless they connect visible ones', () => {
    const l = layoutNeighborhood(family().state, 'me', 3, { isHidden: (id) => id === 'dad' || id === 'uncle' });
    expectWellFormed(l);
    const drawn = drawnPersonIds(l);
    expect(drawn.has('dad')).toBe(false);
    expect(drawn.has('uncle')).toBe(false);
    // dad is needed (grandparents, siblings and the step-family hang from him), so an anonymous box stands in.
    const anon = l.nodes.filter((n) => n.kind === 'hidden');
    expect(anon).toHaveLength(1);
    expect(anon[0]!.generation).toBe(-1);
    expect(drawn.has('halfsib')).toBe(true);
    expect(drawn.has('gf')).toBe(true);
    expect(JSON.stringify(l)).not.toMatch(/"(dad|uncle)"/);
  });

  it('applies maxUp/maxDown on top of the step limit', () => {
    const l = layoutNeighborhood(family().state, 'me', 3, { maxUp: 1, maxDown: 0 });
    expectWellFormed(l);
    const drawn = drawnPersonIds(l);
    expect(drawn.has('gf')).toBe(false);
    expect(drawn.has('kid')).toBe(false);
    expect(drawn.has('sis')).toBe(true);
  });

  it('works for a root without parents', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'k').union('wp', 'wf', 'wm').child('wp', 'w');
    const l = layoutNeighborhood(t.state, 'r', 2);
    expectWellFormed(l);
    expect([...drawnPersonIds(l)].sort()).toEqual(['k', 'r', 'w', 'wf', 'wm']);
  });

  it('is deterministic', () => {
    expect(layoutNeighborhood(family().state, 'me', 3)).toEqual(layoutNeighborhood(family().state, 'me', 3));
  });
});
