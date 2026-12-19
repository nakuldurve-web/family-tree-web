import { describe, expect, it } from 'vitest';
import { layoutAncestors, type LayoutResult } from '../src/index';
import { TreeBuilder, boxesOf, connected, expectWellFormed, nodeById, partnered, persons, primaryOf, unionsOfLayout } from './helpers';

const cx = (l: LayoutResult, pid: string): number => {
  const n = primaryOf(l, pid)!;
  return n.x + n.width / 2;
};

/** me ← (dad, mum); dad ← (gf, gm); mum ← (mgf, mgm). */
const pedigree = (): TreeBuilder =>
  new TreeBuilder()
    .person('dad', { sex: 'male' })
    .person('mum', { sex: 'female' })
    .person('gf', { sex: 'male' })
    .person('gm', { sex: 'female' })
    .person('mgf', { sex: 'male' })
    .person('mgm', { sex: 'female' })
    .union('up', 'mum', 'dad')
    .child('up', 'me')
    .union('ug', 'gm', 'gf')
    .child('ug', 'dad')
    .union('um', 'mgf', 'mgm')
    .child('um', 'mum');

describe('layoutAncestors', () => {
  it('draws both parents per person, father left, with each ancestry above its own parent', () => {
    const l = layoutAncestors(pedigree().state, 'me');
    expectWellFormed(l);
    expect(primaryOf(l, 'dad')?.generation).toBe(-1);
    expect(primaryOf(l, 'gf')?.generation).toBe(-2);
    expect(cx(l, 'dad')).toBeLessThan(cx(l, 'mum'));
    expect(cx(l, 'gf')).toBeLessThan(cx(l, 'gm'));
    expect(Math.max(cx(l, 'gf'), cx(l, 'gm'))).toBeLessThan(Math.min(cx(l, 'mgf'), cx(l, 'mgm')));
    for (const [p, c] of [['dad', 'me'], ['mum', 'me'], ['gf', 'dad'], ['gm', 'dad'], ['mgf', 'mum'], ['mgm', 'mum']] as const) {
      expect(connected(l, p, c, 'birth')).toBe(true);
    }
    expect(partnered(l, 'dad', 'mum')).toBe(true);
    // The child sits under its parents' union node.
    const u = nodeById(l, 'u:up');
    expect(u.x + u.width / 2).toBeCloseTo(cx(l, 'me'), 6);
    const ug = nodeById(l, 'u:ug');
    expect(ug.x + ug.width / 2).toBeCloseTo(cx(l, 'dad'), 6);
  });

  it('uses an implicit couple node for birth parents without a union record', () => {
    const t = new TreeBuilder().persons('me', 'p1', 'p2').link('me', 'p1').link('me', 'p2');
    const l = layoutAncestors(t.state, 'me');
    expectWellFormed(l);
    expect(unionsOfLayout(l)).toEqual([expect.objectContaining({ id: 'c:1', generation: -1 })]);
    expect(connected(l, 'p1', 'me')).toBe(true);
  });

  it('draws a single known parent with a direct parent-child edge', () => {
    const t = new TreeBuilder().persons('me', 'mum').link('me', 'mum');
    const l = layoutAncestors(t.state, 'me');
    expect(l.edges).toEqual([expect.objectContaining({ kind: 'parent-child', from: 'p:mum', to: 'p:me', linkKind: 'birth' })]);
    expect(cx(l, 'mum')).toBe(cx(l, 'me'));
  });

  it('includes non-birth parents as their own group, labelled with the link kind', () => {
    const t = pedigree().persons('ad1', 'ad2', 'stepdad').union('uad', 'ad1', 'ad2').link('me', 'ad1', 'adoptive').link('me', 'ad2', 'adoptive').link('me', 'stepdad', 'step');
    const l = layoutAncestors(t.state, 'me');
    expectWellFormed(l);
    expect(connected(l, 'ad1', 'me', 'adoptive')).toBe(true);
    expect(partnered(l, 'ad1', 'ad2')).toBe(true);
    expect(connected(l, 'stepdad', 'me', 'step')).toBe(true);
    expect(connected(l, 'dad', 'me', 'birth')).toBe(true);
    // Birth parents first (left).
    expect(cx(l, 'mum')).toBeLessThan(cx(l, 'ad1'));
    const birthOnly = layoutAncestors(t.state, 'me', { includeNonBirth: false });
    expect(persons(birthOnly).map((n) => n.personId)).not.toEqual(expect.arrayContaining(['ad1']));
    expect(persons(birthOnly).map((n) => n.personId)).not.toContain('stepdad');
  });

  it('pairs the birth parents even when one is married to a step-parent', () => {
    const t = new TreeBuilder().persons('me', 'f', 'm', 's').union('ums', 'm', 's').link('me', 'm', 'birth', { unionId: 'ums' }).link('me', 'f').link('me', 's', 'step', { unionId: 'ums' });
    const l = layoutAncestors(t.state, 'me');
    expect(partnered(l, 'f', 'm')).toBe(true);
    expect(partnered(l, 'm', 's')).toBe(false);
    expect(connected(l, 's', 'me', 'step')).toBe(true);
  });

  it('draws pedigree collapse (cousin parents share grandparents) with duplicate boxes', () => {
    // Shared grandparents g1+g2 have children a and b; a's son and b's daughter are me's parents.
    const t = new TreeBuilder()
      .union('ug', 'g1', 'g2')
      .child('ug', 'a')
      .child('ug', 'b')
      .union('ua', 'a', 'aw')
      .child('ua', 'dad')
      .union('ub', 'b', 'bw')
      .child('ub', 'mum')
      .union('up', 'dad', 'mum')
      .child('up', 'me');
    const l = layoutAncestors(t.state, 'me');
    expectWellFormed(l);
    for (const g of ['g1', 'g2']) {
      const bs = boxesOf(l, g);
      expect(bs).toHaveLength(2);
      const dup = bs.find((b) => b.duplicateOf)!;
      expect(dup.duplicateOf).toBe(`p:${g}`);
      expect(l.edges.some((e) => e.kind === 'same-person' && e.from === dup.id && e.to === `p:${g}`)).toBe(true);
    }
    expect(connected(l, 'g1', 'a')).toBe(true);
    expect(connected(l, 'g1', 'b')).toBe(true);
    // The union is drawn once per couple occurrence, with distinct node ids.
    expect(unionsOfLayout(l).filter((n) => n.unionId === 'ug').map((n) => n.id).sort()).toEqual(['u:ug', 'u:ug#2']);
  });

  it('stops at maxUp and at collapsed persons, flagging them', () => {
    const l = layoutAncestors(pedigree().state, 'me', { maxUp: 1 });
    expectWellFormed(l);
    expect(persons(l).map((n) => n.personId).sort()).toEqual(['dad', 'me', 'mum']);
    expect(primaryOf(l, 'dad')?.collapsedBranch).toBe(true);
    const c = layoutAncestors(pedigree().state, 'me', { collapsed: ['mum'] });
    expect(persons(c).map((n) => n.personId).sort()).toEqual(['dad', 'gf', 'gm', 'me', 'mum']);
    expect(primaryOf(c, 'mum')?.collapsedBranch).toBe(true);
    expect(primaryOf(c, 'gf')?.collapsedBranch).toBeUndefined();
    expect(persons(layoutAncestors(pedigree().state, 'me', { collapsed: ['me'] }))).toHaveLength(1);
  });

  it('omits hidden ancestors unless they connect visible ones', () => {
    const hiddenLeaf = layoutAncestors(pedigree().state, 'me', { isHidden: (id) => id === 'mgm' });
    expectWellFormed(hiddenLeaf);
    expect(hiddenLeaf.nodes.some((n) => n.kind === 'hidden')).toBe(false);
    expect(connected(hiddenLeaf, 'mgf', 'mum', 'birth')).toBe(true);
    expect(hiddenLeaf.edges.find((e) => e.to === 'p:mum')?.kind).toBe('parent-child');

    const hiddenMid = layoutAncestors(pedigree().state, 'me', { isHidden: (id) => id === 'dad' });
    expectWellFormed(hiddenMid);
    const anon = hiddenMid.nodes.filter((n) => n.kind === 'hidden');
    expect(anon).toHaveLength(1);
    expect(anon[0]!.generation).toBe(-1);
    expect(JSON.stringify(hiddenMid)).not.toContain('"dad"');
    expect(JSON.stringify(hiddenMid)).not.toContain('p:dad');
  });

  it('is deterministic', () => {
    const t = pedigree();
    expect(layoutAncestors(t.state, 'me')).toEqual(layoutAncestors(structuredClone(t.state), 'me'));
  });
});
