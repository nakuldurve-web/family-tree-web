/* Regression tests for defects found in review: each failed before its fix. */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Id } from '@ft/core';
import { LAYOUT_DEFAULTS, layoutAncestors, layoutDescendants, layoutHourglass, layoutNeighborhood } from '../src/index';
import { dagArb } from './arbitraries';
import { TreeBuilder, boxesOf, connected, drawnPersonIds, expectTruthful, expectWellFormed, nodeById, partnered, unionsOfLayout } from './helpers';

const RUNS = { numRuns: Number(process.env.FC_RUNS ?? 150) };

describe('no fabricated couples', () => {
  it('ancestors: two step-parents are not drawn as a couple', () => {
    // f+sm and m+sf are the real couples; me's step-parents sf and sm have no union with each other.
    const t = new TreeBuilder()
      .persons('me', 'f', 'm', 'sf', 'sm')
      .union('ufsm', 'f', 'sm')
      .union('umsf', 'm', 'sf')
      .link('me', 'f')
      .link('me', 'm')
      .link('me', 'sf', 'step')
      .link('me', 'sm', 'step');
    const l = layoutAncestors(t.state, 'me');
    expectWellFormed(l);
    expect(partnered(l, 'sf', 'sm')).toBe(false);
    expect(partnered(l, 'f', 'm')).toBe(true);
    expect(connected(l, 'sf', 'me', 'step')).toBe(true);
    expect(connected(l, 'sm', 'me', 'step')).toBe(true);
  });

  it('ancestors: adoptive parents without a union record are still paired', () => {
    const t = new TreeBuilder().persons('me', 'a1', 'a2').link('me', 'a1', 'adoptive').link('me', 'a2', 'adoptive');
    const l = layoutAncestors(t.state, 'me');
    expect(partnered(l, 'a1', 'a2')).toBe(true);
    expect(connected(l, 'a1', 'me', 'adoptive')).toBe(true);
  });

  it('descendants: a birth parent and a step-parent without a union are not drawn as a couple', () => {
    const t = new TreeBuilder().persons('p', 's', 'k').link('k', 'p').link('k', 's', 'step');
    const l = layoutDescendants(t.state, 'p');
    expectWellFormed(l);
    expect(partnered(l, 'p', 's')).toBe(false);
    expect(drawnPersonIds(l).has('s')).toBe(false);
    expect(l.edges.find((e) => e.to === 'p:k')).toMatchObject({ kind: 'parent-child', from: 'p:p', linkKind: 'birth' });
  });

  it('descendants: a step-parent is not paired with a birth parent they have no union with', () => {
    const t = new TreeBuilder().persons('sp', 'ff', 'mm', 'k').link('k', 'sp', 'step').link('k', 'ff').link('k', 'mm');
    const l = layoutDescendants(t.state, 'sp');
    expectWellFormed(l);
    expect(partnered(l, 'sp', 'ff')).toBe(false);
    expect(partnered(l, 'sp', 'mm')).toBe(false);
    expect(connected(l, 'sp', 'k', 'step')).toBe(true);
  });

  it('descendants: a step-parent with a real union is still the couple the child hangs from', () => {
    const t = new TreeBuilder().union('u', 'p', 's').person('k').link('k', 'p').link('k', 's', 'step');
    const l = layoutDescendants(t.state, 'p');
    expect(l.edges.find((e) => e.to === 'p:k')).toMatchObject({ kind: 'union-child', from: 'u:u', linkKind: 'step' });
  });
});

describe('children of a couple drawn elsewhere', () => {
  it('a union drawn by another unit does not swallow a child that unit placed under a different couple', () => {
    // r's children a and s; a+b have c; a later married s, who is c's step-parent.
    const t = new TreeBuilder()
      .persons('r', 'a', 's', 'b', 'c')
      .link('a', 'r', 'birth', { siblingRank: 1 })
      .link('s', 'r', 'birth', { siblingRank: 2 })
      .union('uab', 'a', 'b', { order: { a: 1 } })
      .union('uas', 'a', 's', { order: { a: 2 } })
      .child('uab', 'c')
      .link('c', 's', 'step');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    expect(connected(l, 'a', 'c', 'birth')).toBe(true);
    expect(connected(l, 's', 'c', 'step')).toBe(true);
  });

  it('an implicit couple drawn by another unit does not swallow a child placed under a union there', () => {
    // r's children z and p share d (no union); c has parents z and p, and step-parent w (z's spouse).
    const t = new TreeBuilder()
      .persons('r', 'z', 'p', 'w', 'c', 'd')
      .link('z', 'r', 'birth', { siblingRank: 1 })
      .link('p', 'r', 'birth', { siblingRank: 2 })
      .union('uzw', 'z', 'w')
      .link('d', 'z')
      .link('d', 'p')
      .link('c', 'z')
      .link('c', 'p')
      .link('c', 'w', 'step');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    for (const [p, k] of [['z', 'c'], ['p', 'c'], ['z', 'd'], ['p', 'd']] as const) expect(connected(l, p, k), `${p} -> ${k}`).toBe(true);
    expect(boxesOf(l, 'd')).toHaveLength(1);
  });

  it('children of a union first drawn in a collapsed unit still hang from the other partner', () => {
    // r's children g and h married each other; g is collapsed, h is not.
    const t = new TreeBuilder().persons('r', 'g', 'h').link('g', 'r', 'birth', { siblingRank: 1 }).link('h', 'r', 'birth', { siblingRank: 2 }).union('ugh', 'g', 'h').child('ugh', 'k');
    const l = layoutDescendants(t.state, 'r', { collapsed: ['g'] });
    expectWellFormed(l);
    expect(connected(l, 'h', 'k')).toBe(true);
    expect(nodeById(l, 'p:g').collapsedBranch).toBe(true);
  });
});

describe('remarriage to the same partner', () => {
  const remarried = (): TreeBuilder =>
    new TreeBuilder()
      .union('u1', 'r', 'w', { order: { r: 1 }, status: 'divorced' })
      .union('u2', 'r', 'w', { order: { r: 2 } })
      .union('u3', 'r', 'x', { order: { r: 3 } })
      .child('u1', 'a')
      .child('u2', 'b')
      .child('u3', 'c');

  it('descendants: draws the partner once, with one couple node for both unions', () => {
    const l = layoutDescendants(remarried().state, 'r');
    expectWellFormed(l);
    expect(boxesOf(l, 'w')).toHaveLength(1);
    expect(l.edges.some((e) => e.kind === 'same-person')).toBe(false);
    // Two partners (w, x): the person stands between them.
    const cx = (id: string): number => nodeById(l, `p:${id}`).x;
    expect(cx('w')).toBeLessThan(cx('r'));
    expect(cx('x')).toBeGreaterThan(cx('r'));
    // The couple node carries the first union's id; children of both unions hang from it.
    const couple = unionsOfLayout(l).filter((n) => n.unionId === 'u1' || n.unionId === 'u2');
    expect(couple.map((n) => n.id)).toEqual(['u:u1']);
    for (const k of ['a', 'b']) expect(l.edges.find((e) => e.to === `p:${k}`)?.from).toBe('u:u1');
    expect(l.edges.find((e) => e.to === 'p:c')?.from).toBe('u:u3');
  });

  it('descendants: the other partner, expanded later, does not redraw either union', () => {
    // r's children y and z marry each other twice (data from a merged import); their child is drawn once.
    const t = new TreeBuilder()
      .person('r')
      .persons('y', 'z')
      .link('y', 'r')
      .link('z', 'r')
      .union('v1', 'y', 'z')
      .union('v2', 'y', 'z')
      .child('v2', 'k');
    const l = layoutDescendants(t.state, 'r');
    expectWellFormed(l);
    expect(boxesOf(l, 'k')).toHaveLength(1);
    expect(unionsOfLayout(l)).toHaveLength(1);
  });

  it('neighbourhood: a parent remarried to the same step-parent shows the step-parent once', () => {
    const t = new TreeBuilder()
      .union('up', 'dad', 'mum', { order: { dad: 1 } })
      .child('up', 'me')
      .union('s1', 'dad', 'sm', { order: { dad: 2 } })
      .union('s2', 'dad', 'sm', { order: { dad: 3 } })
      .child('s2', 'hs');
    const l = layoutNeighborhood(t.state, 'me', 2);
    expectWellFormed(l);
    expect(boxesOf(l, 'sm')).toHaveLength(1);
    expect(l.edges.find((e) => e.to === 'p:hs')?.from).toBe('u:s1');
  });
});

describe('neighbourhood: partners’ other families', () => {
  // r + w have k; w was married before to ex and has stepkid with ex, and solo (no other parent recorded).
  const blended = (): TreeBuilder =>
    new TreeBuilder()
      .union('u', 'r', 'w', { order: { w: 2 } })
      .child('u', 'k')
      .union('uex', 'w', 'ex', { order: { w: 1 } })
      .child('uex', 'stepkid')
      .person('solo')
      .link('solo', 'w')
      .union('uex2', 'ex', 'ex2')
      .child('uex2', 'far');

  it('draws step-children and the partner’s other partners within 2 steps', () => {
    const l = layoutNeighborhood(blended().state, 'r', 2);
    expectWellFormed(l);
    expect([...drawnPersonIds(l)].sort()).toEqual(['ex', 'k', 'r', 'solo', 'stepkid', 'w']);
    expect(partnered(l, 'w', 'ex')).toBe(true);
    expect(partnered(l, 'r', 'ex')).toBe(false);
    expect(l.edges.find((e) => e.to === 'p:stepkid')?.from).toBe('u:uex');
    expect(l.edges.find((e) => e.to === 'p:solo')).toMatchObject({ kind: 'parent-child', from: 'p:w' });
    expect(connected(l, 'r', 'k')).toBe(true);
    // The ex stands on the far side of w, away from r.
    const x = (id: string): number => nodeById(l, `p:${id}`).x;
    expect(x('r')).toBeLessThan(x('w'));
    expect(x('w')).toBeLessThan(x('ex'));
  });

  it('respects the step limit, maxDown and hidden people for those families', () => {
    expect([...drawnPersonIds(layoutNeighborhood(blended().state, 'r', 1))].sort()).toEqual(['k', 'r', 'w']);
    const noKids = layoutNeighborhood(blended().state, 'r', 2, { maxDown: 0 });
    expectWellFormed(noKids);
    expect([...drawnPersonIds(noKids)].sort()).toEqual(['ex', 'r', 'w']);
    const hidden = layoutNeighborhood(blended().state, 'r', 2, { isHidden: (id) => id === 'ex' });
    expectWellFormed(hidden);
    // ex is still needed to hang stepkid from the couple, so an anonymous box stands in.
    expect(drawnPersonIds(hidden).has('ex')).toBe(false);
    expect(hidden.nodes.filter((n) => n.kind === 'hidden')).toHaveLength(1);
    expect(drawnPersonIds(hidden).has('stepkid')).toBe(true);
    expect(JSON.stringify(hidden)).not.toMatch(/"ex"|uex"/);
  });

  it('is not part of the descendants or hourglass views', () => {
    for (const l of [layoutDescendants(blended().state, 'r'), layoutHourglass(blended().state, 'r')]) {
      expect([...drawnPersonIds(l)].sort()).toEqual(['k', 'r', 'w']);
    }
  });
});

describe('neighbourhood completeness (property)', () => {
  it('with up to 2 steps and no limits, everyone within range is drawn', () => {
    const c = fc.integer({ min: 1, max: 30 }).chain((size) =>
      dagArb(size, { extraLinks: false }).chain((dag) => fc.record({ dag: fc.constant(dag), pick: fc.nat(), steps: fc.integer({ min: 0, max: 2 }) })),
    );
    fc.assert(
      fc.property(c, ({ dag, pick, steps }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const adj = new Map<Id, Set<Id>>();
        const add = (a: Id, b: Id): void => {
          if (!adj.has(a)) adj.set(a, new Set());
          adj.get(a)!.add(b);
        };
        for (const [ch, p] of dag.links) {
          add(ch, p);
          add(p, ch);
        }
        for (const u of Object.values(dag.t.state.unions)) {
          add(u.partners[0], u.partners[1]);
          add(u.partners[1], u.partners[0]);
        }
        const dist = new Map<Id, number>([[root, 0]]);
        const q = [root];
        while (q.length) {
          const x = q.shift() as Id;
          for (const y of adj.get(x) ?? []) if (!dist.has(y)) dist.set(y, dist.get(x)! + 1) && q.push(y);
        }
        const l = layoutNeighborhood(dag.t.state, root, steps);
        expectWellFormed(l);
        const drawn = drawnPersonIds(l);
        for (const [id, d] of dist) if (d <= steps) expect(drawn.has(id), `${id} at distance ${d} of ${root}`).toBe(true);
      }),
      RUNS,
    );
  });
});

describe('performance traps', () => {
  it('repeat boxes of one person get ids in linear time (a placeholder co-parent shared by 8,000 families)', () => {
    // Id allocation used to rescan `p:ph#2`, `p:ph#3`, … from the start for every repeat box: quadratic.
    const t = new TreeBuilder().person('r').person('ph', { placeholder: true });
    for (let i = 0; i < 8000; i++) t.person(`f${i}`).link(`f${i}`, 'r').person(`k${i}`).link(`k${i}`, `f${i}`).link(`k${i}`, 'ph');
    const start = performance.now();
    const l = layoutDescendants(t.state, 'r');
    // About 0.5 s with linear allocation (16,001 persons), over 2 s with the quadratic scan.
    expect(performance.now() - start).toBeLessThan(1500);
    const ids = boxesOf(l, 'ph').map((n) => n.id);
    expect(ids).toHaveLength(8000);
    expect(new Set(ids).size).toBe(8000);
    expect(ids).toContain('p:ph');
    expect(ids).toContain('p:ph#8000');
  });
});

describe('shared defaults', () => {
  it('LAYOUT_DEFAULTS cannot be changed at runtime by one caller for everyone', () => {
    expect(Object.isFrozen(LAYOUT_DEFAULTS)).toBe(true);
  });
});

describe('truthful edges (property)', () => {
  it('no layout draws a parent, couple or union the data does not hold', () => {
    const c = fc.integer({ min: 1, max: 30 }).chain((size) =>
      dagArb(size).chain((dag) =>
        fc.record({
          dag: fc.constant(dag),
          pick: fc.nat(),
          steps: fc.integer({ min: 0, max: 6 }),
          includeNonBirth: fc.boolean(),
          hidden: fc.subarray(dag.ids),
          collapsed: fc.subarray(dag.ids, { maxLength: Math.min(3, dag.ids.length) }),
        }),
      ),
    );
    fc.assert(
      fc.property(c, ({ dag, pick, steps, includeNonBirth, hidden, collapsed }) => {
        const root = dag.ids[pick % dag.ids.length] as Id;
        const h = new Set(hidden);
        const opts = { includeNonBirth, collapsed, isHidden: (id: Id) => h.has(id) };
        for (const l of [
          layoutDescendants(dag.t.state, root, opts),
          layoutAncestors(dag.t.state, root, opts),
          layoutHourglass(dag.t.state, root, opts),
          layoutNeighborhood(dag.t.state, root, steps, opts),
        ]) {
          expectWellFormed(l);
          expectTruthful(l, dag.t.state, includeNonBirth);
        }
      }),
      RUNS,
    );
  });
});
