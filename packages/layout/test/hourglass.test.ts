import { describe, expect, it } from 'vitest';
import { layoutAncestors, layoutDescendants, layoutHourglass } from '../src/index';
import { TreeBuilder, boxesOf, connected, expectWellFormed, persons, primaryOf } from './helpers';

const family = (): TreeBuilder =>
  new TreeBuilder()
    .union('ug', 'gf', 'gm')
    .child('ug', 'dad')
    .union('up', 'dad', 'mum')
    .child('up', 'me')
    .child('up', 'sis')
    .union('um', 'me', 'w1', { order: { me: 1 } })
    .union('um2', 'me', 'w2', { order: { me: 2 } })
    .child('um', 'k1')
    .child('um2', 'k2')
    .union('uk', 'k1', 'k1w')
    .child('uk', 'gk');

describe('layoutHourglass', () => {
  it('puts ancestors above and descendants below one shared root box', () => {
    const l = layoutHourglass(family().state, 'me');
    expectWellFormed(l);
    expect(boxesOf(l, 'me')).toHaveLength(1);
    expect(l.rootNodeId).toBe('p:me');
    for (const a of ['dad', 'mum', 'gf', 'gm']) expect(primaryOf(l, a)!.generation).toBeLessThan(0);
    for (const d of ['k1', 'k2', 'gk']) expect(primaryOf(l, d)!.generation).toBeGreaterThan(0);
    for (const p of ['w1', 'w2']) expect(primaryOf(l, p)!.generation).toBe(0);
    // Siblings are not part of an hourglass.
    expect(primaryOf(l, 'sis')).toBeUndefined();
    expect(connected(l, 'dad', 'me')).toBe(true);
    expect(connected(l, 'me', 'k1')).toBe(true);
    expect(connected(l, 'w2', 'k2')).toBe(true);
    expect(primaryOf(l, 'me')!.x).toBe(0);
  });

  it('contains exactly the people of the ancestor and descendant layouts', () => {
    const t = family();
    const ids = (xs: ReturnType<typeof layoutHourglass>): string[] => [...new Set(persons(xs).map((n) => n.personId!))].sort();
    const both = [...new Set([...ids(layoutAncestors(t.state, 'me')), ...ids(layoutDescendants(t.state, 'me'))])].sort();
    expect(ids(layoutHourglass(t.state, 'me'))).toEqual(both);
  });

  it('applies maxUp, maxDown and collapse per direction', () => {
    const l = layoutHourglass(family().state, 'me', { maxUp: 1, maxDown: 1 });
    expectWellFormed(l);
    expect(primaryOf(l, 'gf')).toBeUndefined();
    expect(primaryOf(l, 'gk')).toBeUndefined();
    expect(primaryOf(l, 'k1')?.collapsedBranch).toBe(true);
    expect(primaryOf(l, 'dad')?.collapsedBranch).toBe(true);
    const c = layoutHourglass(family().state, 'me', { collapsed: ['me'] });
    expect(persons(c).map((n) => n.personId).sort()).toEqual(['me', 'w1', 'w2']);
    expect(primaryOf(c, 'me')?.collapsedBranch).toBe(true);
  });

  it('is deterministic', () => {
    expect(layoutHourglass(family().state, 'me')).toEqual(layoutHourglass(family().state, 'me'));
  });
});
