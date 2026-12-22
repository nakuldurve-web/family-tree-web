import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createGraph, type Id } from '@ft/core';
import {
  applyChip,
  branchRoots,
  collapseAll,
  computeView,
  createContext,
  defaultPrefs,
  directLine,
  expandAll,
  parsePrefs,
  pickFounders,
  planReveal,
  rootOn,
  resetRoot,
  serializePrefs,
  showInEveryone,
  stepDepth,
  topAncestor,
  walkCollapsed,
  type ExplorerContext,
  type ExplorerPrefs,
} from '../src/tree/explorer';
import { bigFamily, Fam, sample } from './fixtures/family';

function ctxOf(viewer: Id | null = 'ME', minGain = 4): ExplorerContext {
  const { state } = sample();
  const c = createContext(state, viewer, 'A1');
  return { ...c, founders: pickFounders(state, c.graph, { minGain }) };
}
const prefsFor = (view: ExplorerPrefs['view']): ExplorerPrefs => ({ ...defaultPrefs(100), view });

describe('founders of the whole tree', () => {
  it('greedily picks the ancestors without parents whose trees add the most people', () => {
    const { state } = sample();
    const g = createGraph(state);
    expect(pickFounders(state, g, { minGain: 4 })).toEqual(['A1', 'B1']);
    // Small trees (W, Z) are added when they reach the minimum.
    expect(pickFounders(state, g, { minGain: 3 })).toEqual(['A1', 'B1', 'W1', 'Z1']);
    expect(pickFounders(state, g, { minGain: 3, maxRoots: 2 })).toEqual(['A1', 'B1']);
  });

  it('starts from settings.founderIds (skipping deleted ones) and then adds big uncovered families', () => {
    const { state } = sample();
    state.settings.founderIds = ['gone', 'B1'];
    expect(pickFounders(state, createGraph(state), { minGain: 4 })).toEqual(['B1', 'A1']);
  });

  it('always gives a tree with people at least one root, and none for an empty tree', () => {
    const { state } = sample();
    expect(pickFounders(state, createGraph(state), { minGain: 1000 })).toEqual(['A1']);
    const empty = { ...state, persons: {}, parentLinks: {}, unions: {} };
    expect(pickFounders(empty)).toEqual([]);
  });

  it('property: in random big families the founders cover most people, each founder adds people', () => {
    fc.assert(
      fc.property(fc.integer({ min: 30, max: 300 }), fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 1000 }), (size, founders, seed) => {
        const { fam, ids } = bigFamily(size, founders, seed);
        const g = createGraph(fam.state);
        const roots = pickFounders(fam.state, g);
        expect(roots.length).toBeGreaterThanOrEqual(1);
        expect(new Set(roots).size).toBe(roots.length);
        for (const r of roots) expect(g.parentsOf(r)).toEqual([]);
        const covered = new Set<Id>();
        for (const r of roots) {
          const before = covered.size;
          covered.add(r);
          for (const d of g.descendantsOf(r)) covered.add(d.personId);
          for (const x of [...covered]) for (const s of g.spousesOf(x)) covered.add(s.personId);
          expect(covered.size).toBeGreaterThan(before);
        }
        // Only in-law parents and siblings are left out.
        expect(covered.size).toBeGreaterThanOrEqual(ids.length * 0.6);
      }),
      { numRuns: 40 },
    );
  });
});

describe('my part of the tree', () => {
  const g = createGraph(sample().state);

  it('my branch: parents, grandparents or great-grandparents, one root per couple, by side', () => {
    expect(branchRoots(g, 'ME', 1, 'both')).toEqual(['A3']);
    expect(branchRoots(g, 'ME', 2, 'both')).toEqual(['A1', 'W1']);
    expect(branchRoots(g, 'ME', 2, 'father')).toEqual(['A1']);
    expect(branchRoots(g, 'ME', 2, 'mother')).toEqual(['W1']);
    expect(branchRoots(g, 'ME', 1, 'mother')).toEqual(['W3']);
    // No great-grandparents recorded: each line's topmost ancestor.
    expect(branchRoots(g, 'ME', 3, 'both')).toEqual(['A1', 'W1']);
    // No parents on that side.
    expect(branchRoots(g, 'X1', 2, 'father')).toEqual([]);
  });

  it('direct line: ancestors, descendants and me', () => {
    expect([...directLine(g, 'ME')].sort()).toEqual(['A1', 'A2', 'A3', 'K1', 'K2', 'ME', 'W1', 'W2', 'W3']);
    expect(directLine(g, null).size).toBe(0);
  });

  it('top ancestor: the founder with the biggest tree above someone', () => {
    expect(topAncestor(g, 'W4')).toBe('W1');
    expect(topAncestor(g, 'K1')).toBe('A1');
    expect(topAncestor(g, 'X1')).toBe('X1');
  });

  it('views: My family (with and without other relatives), sides of My branch', () => {
    const ctx = ctxOf();
    const fam = computeView(ctx, prefsFor('family'));
    for (const id of ['ME', 'SIS', 'A3', 'W3', 'A1', 'W1', 'W4', 'K1', 'B3']) expect(fam.drawn.has(id), id).toBe(true);
    const line = computeView(ctx, { ...prefsFor('family'), lineOnly: true });
    expect(line.drawn.has('SIS')).toBe(false);
    expect(line.drawn.has('W4')).toBe(false);
    expect(line.drawn.has('A1')).toBe(true);
    expect(line.drawn.has('K2')).toBe(true);
    const father = computeView(ctx, { ...prefsFor('branch'), side: 'father' });
    expect(father.roots).toEqual(['A1']);
    expect(father.drawn.has('C1')).toBe(true);
    expect(father.drawn.has('W4')).toBe(false);
    const mother = computeView(ctx, { ...prefsFor('branch'), side: 'mother' });
    expect(mother.drawn.has('W4')).toBe(true);
    expect(mother.drawn.has('C1')).toBe(false);
    expect(mother.focusId).toBe('ME');
  });

  it('without a claimed person: My branch asks for one; My family uses a stand-in and says so', () => {
    const ctx = ctxOf(null);
    const branch = computeView(ctx, prefsFor('branch'));
    expect(branch.missing).toBe('viewer');
    expect(branch.layout).toBeNull();
    const fam = computeView(ctx, prefsFor('family'));
    expect(fam.missing).toBe('viewer');
    expect(fam.focusId).toBe('A1');
    expect(fam.layout).not.toBeNull();
  });

  it('a side with no parent recorded is reported', () => {
    const ctx = createContext(sample().state, 'X1', null);
    expect(computeView(ctx, { ...prefsFor('branch'), side: 'father' }).missing).toBe('side');
  });
});

describe('Everyone, expand and collapse', () => {
  it('draws the founder trees side by side and lists who is not shown', () => {
    const ctx = ctxOf();
    const v = computeView(ctx, prefsFor('everyone'));
    expect(v.roots).toEqual(['A1', 'B1']);
    for (const id of ['A1', 'K2', 'C1', 'X1', 'B5', 'Y1', 'W3']) expect(v.drawn.has(id), id).toBe(true);
    expect([...v.notShown].sort()).toEqual(['W1', 'W2', 'W4', 'Z1', 'Z2', 'Z3']);
    // A married-in spouse with parents gets an up chip that adds her parents' family.
    expect(v.chips.get('W3')?.up).toMatchObject({ action: 'parents' });
    expect(v.chips.get('X1')).toBeUndefined();
    const withW = applyChip(ctx, prefsFor('everyone'), v, 'W3', 'up', v.chips.get('W3')!.up!);
    const v2 = computeView(ctx, withW);
    expect(v2.drawn.has('W4')).toBe(true);
    expect(v2.notShown.sort()).toEqual(['Z1', 'Z2', 'Z3']);
    // That extra tree can be removed again from its root's chip.
    expect(v2.chips.get('W1')?.up).toMatchObject({ action: 'remove' });
    const back = computeView(ctx, applyChip(ctx, withW, v2, 'W1', 'up', v2.chips.get('W1')!.up!));
    expect(back.drawn.has('W4')).toBe(false);
  });

  it('collapse keeps two generations; a chip opens one branch; expand all opens everything', () => {
    const ctx = ctxOf();
    let p = collapseAll(rootOn(prefsFor('descendants'), 'A1'));
    let v = computeView(ctx, p);
    expect(v.drawn.has('ME')).toBe(true);
    expect(v.drawn.has('K1')).toBe(false);
    // Hidden people below a collapsed branch are not "not shown".
    expect(v.notShown).not.toContain('K1');
    const chip = v.chips.get('ME')?.down;
    expect(chip).toEqual({ action: 'open', count: 2 });
    // His wife's children are the same children: no second chip on her card.
    expect(v.drawn.has('B3')).toBe(true);
    expect(v.chips.get('B3')?.down).toBeUndefined();
    p = applyChip(ctx, p, v, 'ME', 'down', chip!);
    v = computeView(ctx, p);
    expect(v.drawn.has('K1')).toBe(true);
    expect(v.drawn.has('C1')).toBe(true);
    // The opened branch can be closed again.
    expect(v.chips.get('ME')?.down).toEqual({ action: 'close', count: 0 });
    v = computeView(ctx, (p = applyChip(ctx, p, v, 'ME', 'down', v.chips.get('ME')!.down!)));
    expect(v.drawn.has('K1')).toBe(false);
    v = computeView(ctx, expandAll(p));
    expect(v.drawn.has('K1')).toBe(true);
    expect(expandAll(p).expand.descendants.closed).toEqual([]);
  });

  it('Everyone collapsed: grandchildren of any founder stay (K1 is B1’s grandchild), deeper ones close', () => {
    const ctx = ctxOf();
    const v = computeView(ctx, collapseAll(prefsFor('everyone')));
    expect(v.drawn.has('K1')).toBe(true);
    expect(v.drawn.has('B5')).toBe(true);
    // ME's own branch is closed (the children show in the partner's), so it can be opened here too.
    expect(v.chips.get('ME')?.down).toEqual({ action: 'open', count: 2 });
    const one = computeView(ctx, stepDepth(collapseAll(prefsFor('everyone')), 'everyone', 'down', -1, 3));
    expect(one.drawn.has('K1')).toBe(false);
    expect(one.drawn.has('B5')).toBe(false);
    expect(one.chips.get('A3')?.down?.action).toBe('open');
  });

  it('expand state is kept per view', () => {
    const ctx = ctxOf();
    const p = collapseAll(rootOn(prefsFor('descendants'), 'A1'));
    const v = computeView(ctx, p);
    const opened = applyChip(ctx, p, v, 'ME', 'down', v.chips.get('ME')!.down!);
    const elsewhere = { ...opened, view: 'everyone' as const };
    expect(elsewhere.expand.descendants.open).toEqual(['ME']);
    expect(elsewhere.expand.everyone.open).toEqual([]);
    expect(computeView(ctx, { ...elsewhere, view: 'descendants' }).drawn.has('K1')).toBe(true);
  });

  it('walkCollapsed: depth budgets, opened and closed people', () => {
    const g = createGraph(sample().state);
    const none = { open: [], closed: [] };
    expect([...walkCollapsed(g, ['A1'], 1, none, 'down').collapsed].sort()).toEqual(['A3', 'A4']);
    expect([...walkCollapsed(g, ['A1'], 2, none, 'down').collapsed]).toEqual(['ME']);
    expect([...walkCollapsed(g, ['A1'], 1, { open: ['A3'], closed: [] }, 'down').collapsed].sort()).toEqual(['A4', 'ME']);
    expect([...walkCollapsed(g, ['A1'], Infinity, { open: [], closed: ['A3'] }, 'down').collapsed]).toEqual(['A3']);
    expect([...walkCollapsed(g, ['ME'], 1, none, 'up').collapsed].sort()).toEqual(['A3', 'W3']);
    expect([...walkCollapsed(g, ['ME'], 0, none, 'up', new Set(['ME'])).collapsed]).toEqual([]);
    expect(walkCollapsed(g, ['A1'], 1, none, 'down').line).toEqual(new Set(['A1', 'A3', 'A4']));
  });

  it('generation steppers and depth chips', () => {
    let p = prefsFor('family');
    p = stepDepth(p, 'family', 'up', -1, 2);
    expect(p.depth.family.up).toBe(1);
    p = stepDepth(p, 'family', 'up', -1, 2);
    expect(p.depth.family.up).toBe(0);
    expect(stepDepth(p, 'family', 'up', -1, 2).depth.family.up).toBe(0);
    p = stepDepth(p, 'family', 'up', 1, 2);
    expect(p.depth.family.up).toBe(1);
    expect(stepDepth(p, 'family', 'up', 1, 2).depth.family.up).toBe(Infinity);
    // Up depth 0: the start gets a chip that brings one generation back.
    const ctx = ctxOf();
    const zero = { ...prefsFor('family'), depth: { ...prefsFor('family').depth, family: { up: 0, down: Infinity } } };
    const v = computeView(ctx, zero);
    expect(v.drawn.has('A3')).toBe(false);
    expect(v.chips.get('ME')?.up?.action).toBe('depth');
    expect(computeView(ctx, applyChip(ctx, zero, v, 'ME', 'up', v.chips.get('ME')!.up!)).drawn.has('A3')).toBe(true);
  });

  it('ancestors view: collapse a line and open it again', () => {
    const ctx = ctxOf();
    const p = { ...prefsFor('ancestors'), depth: { ...prefsFor('ancestors').depth, ancestors: { up: 1, down: Infinity } } };
    const v = computeView(ctx, p);
    expect(v.drawn.has('A1')).toBe(false);
    expect(v.chips.get('A3')?.up?.action).toBe('open');
    const v2 = computeView(ctx, applyChip(ctx, p, v, 'A3', 'up', v.chips.get('A3')!.up!));
    expect(v2.drawn.has('A1')).toBe(true);
    expect(v2.drawn.has('W1')).toBe(false);
  });

  it('root on a person, and back', () => {
    const ctx = ctxOf();
    const p = rootOn(prefsFor('everyone'), 'A3');
    expect(computeView(ctx, p).roots).toEqual(['A3']);
    expect(computeView(ctx, p).drawn.has('A1')).toBe(false);
    // Re-rooted on purpose: no "not shown" list.
    expect(computeView(ctx, p).notShown).toEqual([]);
    expect(computeView(ctx, resetRoot(p, 'everyone')).roots).toEqual(['A1', 'B1']);
    // The branch view has no single start: rooting switches to Descendants.
    const b = rootOn(prefsFor('branch'), 'W1');
    expect(b.view).toBe('descendants');
    expect(computeView(ctx, b).roots).toEqual(['W1']);
    const a = rootOn(prefsFor('ancestors'), 'K1');
    expect(computeView(ctx, a).drawn.has('B1')).toBe(true);
  });

  it('re-rooted Everyone: the start card has a chip that starts one generation higher', () => {
    const ctx = ctxOf();
    const p = rootOn(prefsFor('everyone'), 'A3');
    const v = computeView(ctx, p);
    expect(v.chips.get('A3')?.up?.action).toBe('higher');
    const v2 = computeView(ctx, applyChip(ctx, p, v, 'A3', 'up', v.chips.get('A3')!.up!));
    expect(v2.roots[0]).toBe('A1');
  });
});

describe('find in tree (reveal)', () => {
  it('keeps the view when the person is drawn, opens the branches on the way when collapsed', () => {
    const ctx = ctxOf();
    const p = collapseAll(rootOn(prefsFor('descendants'), 'A1'));
    const v = computeView(ctx, p);
    expect(planReveal(ctx, p, 'ME', v)?.prefs).toBe(p);
    const r = planReveal(ctx, p, 'K2', v)!;
    expect(r.prefs.view).toBe('descendants');
    expect(r.view.drawn.has('K2')).toBe(true);
    // Only the path was opened: the depth limit stays.
    expect(r.prefs.depth.descendants.down).toBe(2);
  });

  it('switches to Everyone (adding their family as a tree) when the current view cannot show them', () => {
    const ctx = ctxOf();
    const p = { ...prefsFor('branch'), side: 'father' as const };
    const r = planReveal(ctx, p, 'W4')!;
    expect(r.prefs.view).toBe('everyone');
    expect(r.prefs.expand.everyone.extraRoots).toEqual(['W1']);
    expect(r.view.drawn.has('W4')).toBe(true);
    const z = showInEveryone(ctx, prefsFor('everyone'), 'Z3');
    expect(computeView(ctx, z).drawn.has('Z3')).toBe(true);
    expect(planReveal(ctx, p, 'nobody')).toBeNull();
  });

  it('opens an ancestor line in a collapsed ancestors view', () => {
    const ctx = ctxOf();
    const p = { ...prefsFor('ancestors'), depth: { ...prefsFor('ancestors').depth, ancestors: { up: 1, down: Infinity } } };
    const r = planReveal(ctx, p, 'A2')!;
    expect(r.prefs.view).toBe('ancestors');
    expect(r.view.drawn.has('A2')).toBe(true);
  });
});

describe('remembered preferences', () => {
  it('round-trips through JSON, keeping "all generations"', () => {
    const p = collapseAll({ ...defaultPrefs(10), view: 'branch', side: 'mother', branchUp: 3, lineOnly: true, zoom: { branch: { x: 1, y: 2, k: 0.5, key: 'branch|3mother' } } });
    const back = parsePrefs(serializePrefs(p), 10)!;
    expect(back).toEqual(p);
    expect(back.depth.family.up).toBe(Infinity);
  });

  it('ignores garbage and keeps the good parts', () => {
    expect(parsePrefs(null, 5)).toBeNull();
    expect(parsePrefs('not json', 5)).toBeNull();
    expect(parsePrefs('42', 5)).toBeNull();
    const p = parsePrefs(JSON.stringify({ view: 'nope', side: 'left', branchUp: 9, depth: { family: { up: -3, down: 'x' } }, expand: { everyone: { open: [1, 'a'], closed: 'b' } }, zoom: { everyone: { x: 1, y: 2, k: -1 } } }), 50)!;
    expect(p.view).toBe('everyone');
    expect(p.side).toBe('both');
    expect(p.branchUp).toBe(2);
    expect(p.depth.family).toEqual({ up: 0, down: Infinity });
    expect(p.expand.everyone).toEqual({ open: ['a'], closed: [], extraRoots: [] });
    expect(p.zoom.everyone).toBeUndefined();
  });

  it('starts big trees on Everyone and small ones on the family view', () => {
    expect(defaultPrefs(174).view).toBe('everyone');
    expect(defaultPrefs(31).view).toBe('everyone');
    expect(defaultPrefs(30).view).toBe('family');
  });
});

describe('performance with 2,000 people', () => {
  const { fam, ids } = bigFamily(2000, 2, 5);
  const last = ids[ids.length - 1] as Id;

  it('builds the fixture', () => {
    expect(ids.length).toBe(2000);
  });

  it('computes Everyone, collapses, opens and finds quickly', () => {
    const t0 = performance.now();
    const ctx = createContext(fam.state, ids[10] as Id, null);
    const p = prefsFor('everyone');
    const v = computeView(ctx, p);
    const t1 = performance.now();
    expect(t1 - t0).toBeLessThan(1500);
    expect(v.drawn.size).toBeGreaterThan(1200);
    const c = collapseAll(p);
    const vc = computeView(ctx, c);
    expect(vc.drawn.size).toBeLessThan(v.drawn.size);
    const r = planReveal(ctx, c, last, vc);
    expect(r?.view.drawn.has(last)).toBe(true);
    const fam2 = computeView(ctx, prefsFor('family'));
    expect(fam2.drawn.size).toBeGreaterThan(5);
    expect(performance.now() - t1).toBeLessThan(3000);
  });
});

describe('a couple married within the family', () => {
  /** R1 + R2 → A, B; A → A1 (m); B → B1 (f); A1 + B1 → K. */
  const { state } = new Fam()
    .family('uR', 'R1', 'R2', [['A', 'male'], ['B', 'male']])
    .family('uA', 'A', 'AW', [['A1', 'male']])
    .family('uB', 'B', 'BW', [['B1', 'female']])
    .family('uK', 'A1', 'B1', [['K', 'male']]);
  const ctx = createContext(state, 'K', null);
  const boxes = (v: ReturnType<typeof computeView>, id: Id) => v.layout!.nodes.filter((n) => n.personId === id);

  it('is drawn in both branches, once in full and once greyed, from the same record', () => {
    const v = computeView(ctx, prefsFor('everyone'));
    for (const p of ['A1', 'B1', 'K']) {
      expect(boxes(v, p), p).toHaveLength(2);
      expect(boxes(v, p).filter((n) => n.duplicateOf), p).toHaveLength(1);
    }
    expect(v.notShown).toEqual([]);
  });

  it('opens and closes each branch on its own', () => {
    const p = prefsFor('everyone');
    const v = computeView(ctx, p);
    expect(v.chips.get('A1')?.down?.action).toBe('close');
    const closed = applyChip(ctx, p, v, 'A1', 'down', v.chips.get('A1')!.down!);
    const w = computeView(ctx, closed);
    expect(boxes(w, 'K')).toHaveLength(1);
    expect(w.chips.get('A1')?.down).toEqual({ action: 'open', count: 1 });
    expect(w.chips.get('B1')?.down?.action).toBe('close');
    const again = computeView(ctx, applyChip(ctx, closed, w, 'A1', 'down', w.chips.get('A1')!.down!));
    expect(boxes(again, 'K')).toHaveLength(2);
  });
});
