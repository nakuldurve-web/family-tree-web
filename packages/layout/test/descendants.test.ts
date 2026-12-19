import { describe, expect, it } from 'vitest';
import { layoutDescendants, LAYOUT_DEFAULTS, type LayoutResult } from '../src/index';
import { TreeBuilder, boxesOf, connected, expectWellFormed, nodeById, partnered, persons, primaryOf, unionsOfLayout } from './helpers';

const NW = LAYOUT_DEFAULTS.nodeWidth;
const PG = LAYOUT_DEFAULTS.partnerGap;
const cx = (l: LayoutResult, pid: string): number => {
  const n = primaryOf(l, pid);
  if (!n) throw new Error(`${pid} not drawn`);
  return n.x + n.width / 2;
};
const order = (l: LayoutResult, ids: string[]): string[] => [...ids].sort((a, b) => cx(l, a) - cx(l, b));

describe('layoutDescendants: basics', () => {
  it('draws a lone root at the origin', () => {
    const t = new TreeBuilder().person('r');
    const l = layoutDescendants(t.state, 'r');
    expect(l.nodes).toEqual([{ id: 'p:r', kind: 'person', personId: 'r', x: 0, y: 0, width: NW, height: LAYOUT_DEFAULTS.nodeHeight, generation: 0 }]);
    expect(l.edges).toEqual([]);
    expect(l.rootNodeId).toBe('p:r');
    expect(l.bounds).toEqual({ minX: 0, minY: 0, maxX: NW, maxY: LAYOUT_DEFAULTS.nodeHeight });
  });

  it('throws for an unknown or deleted root', () => {
    const t = new TreeBuilder().persons('r', 'gone').remove('persons', 'gone');
    expect(() => layoutDescendants(t.state, 'nobody')).toThrow(/not found/);
    expect(() => layoutDescendants(t.state, 'gone')).toThrow(/not found/);
  });

  it('puts the partner beside the person and a union node between and below them', () => {
    const t = new TreeBuilder().union('u', 'r', 'w');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    const r = nodeById(l, 'p:r');
    const w = nodeById(l, 'p:w');
    const u = nodeById(l, 'u:u');
    expect(w.y).toBe(r.y);
    expect(w.x - (r.x + r.width)).toBe(PG);
    expect(u.unionId).toBe('u');
    expect(u.x + u.width / 2).toBe(r.x + r.width + PG / 2);
    expect(u.y).toBeGreaterThan(r.y + r.height);
    expect(l.edges.filter((e) => e.kind === 'partner').map((e) => [e.from, e.to])).toEqual([
      ['p:r', 'u:u'],
      ['p:w', 'u:u'],
    ]);
  });

  it('hangs children of a union below its union node, centred under the couple', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b').child('u', 'c');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    for (const k of ['a', 'b', 'c']) {
      expect(connected(l, 'r', k, 'birth')).toBe(true);
      expect(connected(l, 'w', k)).toBe(true);
      expect(primaryOf(l, k)?.generation).toBe(1);
      expect(l.edges.some((e) => e.kind === 'union-child' && e.from === 'u:u' && e.to === `p:${k}`)).toBe(true);
    }
    const u = nodeById(l, 'u:u');
    const span = (cx(l, 'a') + cx(l, 'c')) / 2;
    expect(u.x + u.width / 2).toBeCloseTo(span, 6);
  });

  it('hangs children with one known parent below that parent', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').person('solo').link('solo', 'r');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    expect(l.edges.find((e) => e.to === 'p:solo')).toMatchObject({ kind: 'parent-child', from: 'p:r', linkKind: 'birth' });
    expect(connected(l, 'w', 'solo')).toBe(false);
  });

  it('routes edges orthogonally from the union node down to each child', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b');
    const l = layoutDescendants(t.state, 'r');
    const u = nodeById(l, 'u:u');
    const a = nodeById(l, 'p:a');
    const e = l.edges.find((x) => x.to === 'p:a')!;
    expect(e.points[0]).toEqual({ x: u.x + u.width / 2, y: u.y + u.height });
    expect(e.points[e.points.length - 1]).toEqual({ x: a.x + a.width / 2, y: a.y });
  });
});

describe('layoutDescendants: multiple unions', () => {
  it('puts the person between two partners, each union on its own side', () => {
    const t = new TreeBuilder()
      .union('u1', 'r', 'w1', { order: { r: 1 } })
      .union('u2', 'r', 'w2', { order: { r: 2 } })
      .child('u1', 'a')
      .child('u2', 'b')
      .person('s')
      .link('s', 'r');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    expect(order(l, ['w1', 'r', 'w2'])).toEqual(['w1', 'r', 'w2']);
    const u1 = nodeById(l, 'u:u1');
    const u2 = nodeById(l, 'u:u2');
    expect(u1.x).toBeLessThan(cx(l, 'r'));
    expect(u2.x).toBeGreaterThan(cx(l, 'r'));
    // Children follow their unions: first union's children left, single-parent in the middle, second union's right.
    expect(order(l, ['a', 's', 'b'])).toEqual(['a', 's', 'b']);
    expect(connected(l, 'w1', 'a')).toBe(true);
    expect(connected(l, 'w2', 'b')).toBe(true);
    expect(connected(l, 'w1', 'b')).toBe(false);
  });

  it('puts three or more partners to the right in union order', () => {
    const t = new TreeBuilder()
      .union('uc', 'r', 'c', { order: { r: 3 } })
      .union('ua', 'r', 'a', { order: { r: 1 } })
      .union('ub', 'r', 'b', { order: { r: 2 } })
      .child('ua', 'ka')
      .child('ub', 'kb')
      .child('uc', 'kc');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    expect(order(l, ['r', 'a', 'b', 'c'])).toEqual(['r', 'a', 'b', 'c']);
    expect(order(l, ['ka', 'kb', 'kc'])).toEqual(['ka', 'kb', 'kc']);
    for (const [p, k] of [['a', 'ka'], ['b', 'kb'], ['c', 'kc']] as const) expect(connected(l, p, k)).toBe(true);
    // Union nodes are staggered so their partner lines do not run through each other.
    const ys = ['u:ua', 'u:ub', 'u:uc'].map((id) => nodeById(l, id).y);
    expect(ys[0]).toBeLessThan(ys[1]!);
    expect(ys[1]).toBeLessThan(ys[2]!);
  });

  it('gives each union of a family its own bus line so sibling groups never merge', () => {
    const t = new TreeBuilder().union('u1', 'r', 'w1').union('u2', 'r', 'w2').child('u1', 'a').child('u1', 'b').child('u2', 'c').person('s').link('s', 'r');
    const l = layoutDescendants(t.state, 'r');
    const busOf = (child: string): number => {
      const e = l.edges.find((x) => x.to === `p:${child}`)!;
      return e.points[1]!.y;
    };
    expect(busOf('a')).toBe(busOf('b'));
    const buses = new Set([busOf('a'), busOf('c'), busOf('s')]);
    expect(buses.size).toBe(3);
    const top = nodeById(l, 'p:a').y;
    const lowestUnion = Math.max(...unionsOfLayout(l).map((n) => n.y + n.height));
    for (const y of buses) {
      expect(y).toBeLessThan(top);
      expect(y).toBeGreaterThan(lowestUnion);
    }
  });

  it('orders unions by start date when no order is recorded', () => {
    const t = new TreeBuilder()
      .union('u-late', 'r', 'late', { start: { parts: { calendar: 'gregorian', year: 2000 } } as never })
      .union('u-early', 'r', 'early', { start: { parts: { calendar: 'gregorian', year: 1980 } } as never })
      .union('u-third', 'r', 'third');
    const l = layoutDescendants(t.state, 'r');
    expect(order(l, ['r', 'early', 'late', 'third'])).toEqual(['r', 'early', 'late', 'third']);
  });

  it('treats two parents without a union record as an implicit couple', () => {
    const t = new TreeBuilder().persons('r', 'x', 'k').link('k', 'r').link('k', 'x');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    const couple = unionsOfLayout(l);
    expect(couple).toHaveLength(1);
    expect(couple[0]!.unionId).toBeUndefined();
    expect(couple[0]!.id).toBe('c:1');
    expect(partnered(l, 'r', 'x')).toBe(true);
    expect(connected(l, 'x', 'k')).toBe(true);
  });

  it('includes children the partner brought into the union (linked to the partner with that union id)', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').person('stepkid').link('stepkid', 'w', 'birth', { unionId: 'u' });
    const l = layoutDescendants(t.state, 'r');
    expect(connected(l, 'w', 'stepkid')).toBe(true);
    expect(connected(l, 'r', 'stepkid')).toBe(true); // through the union node
  });

  it('attaches a child to the union named by the link even if the other parent link is missing', () => {
    const t = new TreeBuilder().union('u1', 'r', 'w1').union('u2', 'r', 'w2').person('k').link('k', 'r', 'birth', { unionId: 'u2' });
    const l = layoutDescendants(t.state, 'r');
    expect(l.edges.find((e) => e.to === 'p:k')?.from).toBe('u:u2');
  });
});

describe('layoutDescendants: ordering', () => {
  it('orders children by siblingRank, then birth date, then id', () => {
    const t = new TreeBuilder()
      .union('u', 'r', 'w')
      .child('u', 'z-rank1', { siblingRank: 1 })
      .child('u', 'a-rank2', { siblingRank: 2 })
      .child('u', 'm-1950')
      .child('u', 'b-1960')
      .child('u', 'c-nodate')
      .child('u', 'a-nodate')
      .born('m-1950', 1950)
      .born('b-1960', 1960, 3, 1);
    const l = layoutDescendants(t.state, 'r');
    const kids = ['z-rank1', 'a-rank2', 'm-1950', 'b-1960', 'c-nodate', 'a-nodate'];
    expect(order(l, kids)).toEqual(['z-rank1', 'a-rank2', 'm-1950', 'b-1960', 'a-nodate', 'c-nodate']);
  });
});

describe('layoutDescendants: depth, collapse, link kinds', () => {
  const chain = (): TreeBuilder =>
    new TreeBuilder().persons('g0', 'g1', 'g2', 'g3').link('g1', 'g0').link('g2', 'g1').link('g3', 'g2');

  it('stops at maxDown and flags the cut branch', () => {
    const l = layoutDescendants(chain().state, 'g0', { maxDown: 2 });
    expectWellFormed(l);
    expect(persons(l).map((n) => n.personId)).toEqual(['g0', 'g1', 'g2']);
    expect(primaryOf(l, 'g2')?.collapsedBranch).toBe(true);
    expect(primaryOf(l, 'g1')?.collapsedBranch).toBeUndefined();
    expect(persons(layoutDescendants(chain().state, 'g0', { maxDown: 0 }))).toHaveLength(1);
  });

  it('stops at collapsed persons but keeps their partners', () => {
    const t = chain().union('u', 'g1', 'w');
    const l = layoutDescendants(t.state, 'g0', { collapsed: ['g1'] });
    expect(persons(l).map((n) => n.personId).sort()).toEqual(['g0', 'g1', 'w']);
    expect(primaryOf(l, 'g1')?.collapsedBranch).toBe(true);
  });

  it('labels non-birth links and drops them when includeNonBirth is false', () => {
    const t = new TreeBuilder()
      .union('u', 'r', 'w')
      .child('u', 'adopted', {}, 'adoptive')
      .child('u', 'own')
      .person('step')
      .link('step', 'r', 'step')
      .person('unk')
      .link('unk', 'r', 'unknown');
    const all = layoutDescendants(t.state, 'r');
    expect(connected(all, 'r', 'adopted', 'adoptive')).toBe(true);
    expect(connected(all, 'r', 'step', 'step')).toBe(true);
    expect(connected(all, 'r', 'own', 'birth')).toBe(true);
    const birthOnly = layoutDescendants(t.state, 'r', { includeNonBirth: false });
    const ids = persons(birthOnly).map((n) => n.personId);
    expect(ids).not.toContain('adopted');
    expect(ids).not.toContain('step');
    expect(ids).toContain('own');
    expect(ids).toContain('unk');
  });

  it('reports the non-birth kind when the two parents differ', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').person('k').link('k', 'r', 'step', { unionId: 'u' }).link('k', 'w', 'birth', { unionId: 'u' });
    const l = layoutDescendants(t.state, 'r');
    expect(l.edges.find((e) => e.to === 'p:k')?.linkKind).toBe('step');
  });

  it('ignores deleted persons, links and unions', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b').union('gone', 'r', 'x').remove('persons', 'b').remove('unions', 'gone');
    const l = layoutDescendants(t.state, 'r');
    expect(persons(l).map((n) => n.personId).sort()).toEqual(['a', 'r', 'w']);
  });
});

describe('layoutDescendants: pedigree collapse', () => {
  // r's grandchildren (cousins) marry each other and have a child.
  const cousins = (): TreeBuilder =>
    new TreeBuilder()
      .union('u0', 'r', 'rw')
      .child('u0', 'x')
      .child('u0', 'y')
      .union('ux', 'x', 'xw')
      .child('ux', 'a')
      .union('uy', 'y', 'yw')
      .child('uy', 'q')
      .union('uaq', 'a', 'q')
      .child('uaq', 'c');

  it('draws a person reached twice with a duplicate box joined by a same-person edge', () => {
    const l = layoutDescendants(cousins().state, 'r');
    expectWellFormed(l);
    const qs = boxesOf(l, 'q');
    expect(qs).toHaveLength(2);
    const [first, second] = qs[0]!.duplicateOf ? [qs[1]!, qs[0]!] : [qs[0]!, qs[1]!];
    expect(first.duplicateOf).toBeUndefined();
    expect(second.duplicateOf).toBe(first.id);
    expect(second.id).toBe('p:q#2');
    expect(l.edges.filter((e) => e.kind === 'same-person')).toEqual([expect.objectContaining({ from: second.id, to: first.id })]);
    // The couple's child is drawn once, under their union.
    expect(boxesOf(l, 'c')).toHaveLength(1);
    expect(connected(l, 'a', 'c')).toBe(true);
    expect(connected(l, 'q', 'c')).toBe(true);
    expect(connected(l, 'y', 'q')).toBe(true);
  });

  it('terminates on data where a descendant marries an ancestor', () => {
    const t = new TreeBuilder().persons('r', 'k', 'g').link('k', 'r').link('g', 'k').union('weird', 'g', 'r');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    // g is drawn as r's partner and again as r's grandchild; the union itself is drawn once.
    expect(boxesOf(l, 'g').length).toBe(2);
    expect(boxesOf(l, 'r').length).toBe(1);
    expect(unionsOfLayout(l)).toHaveLength(1);
  });
});

describe('layoutDescendants: hidden persons', () => {
  const tree = (): TreeBuilder =>
    new TreeBuilder()
      .union('u', 'r', 'w')
      .child('u', 'hiddenLeaf')
      .child('u', 'hiddenMid')
      .union('um', 'hiddenMid', 'hm')
      .child('um', 'visibleGrandkid')
      .union('uh', 'r', 'hiddenPartner')
      .person('hpKid')
      .link('hpKid', 'r', 'birth', { unionId: 'uh' })
      .link('hpKid', 'hiddenPartner', 'birth', { unionId: 'uh' })
      .union('ux', 'r', 'hiddenNoKids');

  it('omits hidden leaves and keeps hidden connectors as anonymous boxes', () => {
    const hidden = new Set(['hiddenLeaf', 'hiddenMid', 'hiddenPartner', 'hiddenNoKids']);
    const l = layoutDescendants(tree().state, 'r', { isHidden: (id) => hidden.has(id) });
    expectWellFormed(l);
    const drawn = l.nodes.flatMap((n) => (n.personId ? [n.personId] : []));
    for (const h of hidden) expect(drawn).not.toContain(h);
    expect(drawn).toEqual(expect.arrayContaining(['r', 'w', 'hm', 'visibleGrandkid', 'hpKid']));
    const anon = l.nodes.filter((n) => n.kind === 'hidden');
    // hiddenMid (has a visible grandchild) and hiddenPartner (parent of a visible child).
    expect(anon).toHaveLength(2);
    for (const n of anon) {
      expect(n.personId).toBeUndefined();
      expect(n.id).toMatch(/^h:\d+$/);
    }
    expect(JSON.stringify(l)).not.toMatch(/hidden(Leaf|Mid|Partner|NoKids)/);
    // The hidden partner's union is still drawn so the visible child hangs from the couple,
    // but as an anonymous couple node (no union id).
    const from = l.edges.find((e) => e.to === 'p:hpKid')?.from;
    expect(from).toMatch(/^c:\d+$/);
    expect(nodeById(l, from!).unionId).toBeUndefined();
    expect(connected(l, 'r', 'hpKid')).toBe(true);
    const unionIds = unionsOfLayout(l).map((n) => n.unionId);
    expect(unionIds).toContain('u');
    for (const u of ['ux', 'uh', 'um']) expect(unionIds).not.toContain(u);
  });

  it('keeps a hidden root as an anonymous box', () => {
    const l = layoutDescendants(tree().state, 'r', { isHidden: (id) => id === 'r' });
    expect(nodeById(l, l.rootNodeId).kind).toBe('hidden');
    expectWellFormed(l);
  });
});

describe('layoutDescendants: geometry', () => {
  it('honours size options and never overlaps', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b').union('ua', 'a', 'aw').child('ua', 'aa');
    const l = layoutDescendants(t.state, 'r', { nodeWidth: 100, nodeHeight: 40, hGap: 10, partnerGap: 5, vGap: 50 });
    expectWellFormed(l);
    expect(nodeById(l, 'p:r').width).toBe(100);
    expect(nodeById(l, 'p:a').y).toBe(90);
    expect(nodeById(l, 'p:w').x - nodeById(l, 'p:r').x).toBe(105);
  });

  it('clamps degenerate size options to something drawable', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'a').child('u', 'b');
    const l = layoutDescendants(t.state, 'r', { nodeWidth: -5, nodeHeight: Number.NaN, hGap: -1, partnerGap: -1, vGap: 0, unionSize: 1e9 });
    expectWellFormed(l);
  });

  it('is deterministic and independent of record insertion order', () => {
    const a = new TreeBuilder().union('u', 'r', 'w').child('u', 'k1').child('u', 'k2').union('u2', 'r', 'v').child('u2', 'k3');
    const l1 = layoutDescendants(a.state, 'r');
    const l2 = layoutDescendants(a.state, 'r');
    expect(l2).toEqual(l1);
    const reversed = structuredClone(a.state);
    reversed.parentLinks = Object.fromEntries(Object.entries(reversed.parentLinks).reverse());
    reversed.unions = Object.fromEntries(Object.entries(reversed.unions).reverse());
    reversed.persons = Object.fromEntries(Object.entries(reversed.persons).reverse());
    expect(layoutDescendants(reversed, 'r')).toEqual(l1);
  });

  it('does not mutate its input', () => {
    const t = new TreeBuilder().union('u', 'r', 'w').child('u', 'k');
    const before = structuredClone(t.state);
    const opts = { collapsed: ['k'] };
    layoutDescendants(t.state, 'r', opts);
    expect(t.state).toEqual(before);
    expect(opts).toEqual({ collapsed: ['k'] });
  });
});
