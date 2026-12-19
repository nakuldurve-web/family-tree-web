import { describe, expect, it } from 'vitest';
import { createGraph } from '@ft/core';
import { coParentJumps, compareKinPaths, findKinPaths, pathKey, type KinPath, type KinStep } from '../src/index';
import { TreeBuilder, bigFamily } from './fixtures';

const state = bigFamily();
const keys = (viewer: string, target: string, opts?: Parameters<typeof findKinPaths>[3]): string[] => findKinPaths(state, viewer, target, opts).map(pathKey);

function kp(key: string, link: KinStep['link'] = 'birth'): KinPath {
  const steps: KinStep[] = key.split('.').map((tok, i) => {
    const m = /^([ey]?)(.+)$/.exec(tok) as RegExpExecArray;
    const code = m[2] as KinStep['code'];
    const sib = code === 'B' || code === 'Z' || code === 'Sb';
    const spouse = code === 'H' || code === 'W' || code === 'Sp';
    return { code, personId: `p${i}`, link: spouse ? 'union' : link, ...(sib ? { age: (m[1] || 'u') as KinStep['age'] } : {}) };
  });
  return { viewerId: 'v', targetId: 't', viewerSex: 'male', targetSex: 'male', steps };
}

describe('findKinPaths', () => {
  it('returns distinct keys, most preferred first, all ending at the target', () => {
    const paths = findKinPaths(state, 'me', 'tau');
    expect(paths[0] && pathKey(paths[0])).toBe('F.eB');
    const ks = paths.map(pathKey);
    expect(new Set(ks).size).toBe(ks.length);
    for (const p of paths) {
      expect(p.viewerId).toBe('me');
      expect(p.targetId).toBe('tau');
      expect(p.steps.at(-1)?.personId).toBe('tau');
    }
    for (let i = 1; i < paths.length; i++) expect(compareKinPaths(paths[i - 1] as KinPath, paths[i] as KinPath)).toBeLessThan(0);
  });

  it('a sibling reached through both parents is one path', () => {
    expect(keys('me', 'sis')[0]).toBe('eZ');
    expect(keys('me', 'sis').filter((k) => k === 'eZ')).toHaveLength(1);
  });

  it('ranks fewer kin steps first even when the raw path is longer', () => {
    // me → wife's brother: "W.yB" (raw: spouse, parent, child = 3 moves, 2 kin steps).
    expect(keys('me', 'wb')[0]).toBe('W.yB');
  });

  it('ranks blood before marriage at equal length', () => {
    // A target who is both my father's sister's son (blood) and my wife's sister's husband (affinal).
    const s = new TreeBuilder()
      .people('male', 'gf', 'dad', 'me', 'x', 'wf')
      .people('female', 'gm', 'bua', 'wife', 'wsis')
      .child('dad', ['gf', 'gm'])
      .child('bua', ['gf', 'gm'])
      .child('me', ['dad'])
      .child('x', ['bua'])
      .child('wife', ['wf'])
      .child('wsis', ['wf'])
      .marry('me', 'wife')
      .marry('wsis', 'x')
      .build();
    expect(findKinPaths(s, 'me', 'x').map(pathKey)).toEqual(['F.Z.S', 'W.Z.H']);
  });

  it('ranks birth links before other links at equal shape', () => {
    // kid is my paternal half-brother (birth) and was also adopted by my mother. core lists the
    // route through "ma" first (parent ids sort before "zdad"), so ranking must put the birth route first.
    const s = new TreeBuilder()
      .people('male', 'me', 'kid', 'zdad')
      .people('female', 'ma', 'kidma')
      .child('me', ['ma', 'zdad'])
      .child('kid', ['zdad', 'kidma'])
      .link('kid', 'ma', 'adoptive')
      .build();
    const paths = findKinPaths(s, 'me', 'kid');
    expect(paths[0]?.steps).toEqual([{ code: 'B', age: 'u', link: 'birth', half: true, personId: 'kid' }]);
    expect(paths.map(pathKey).filter((k) => k === 'B')).toHaveLength(1);
    expect(compareKinPaths(kp('F.B', 'birth'), kp('F.B', 'adoptive'))).toBeLessThan(0);
  });

  it('prefers a recorded marriage over a co-parent jump at equal length', () => {
    expect(keys('me', 'ex')[0]).toBe('F.W');
    expect(keys('me', 'ex')).toContain('yZ.M');
  });

  it('honours maxPaths and maxDepth', () => {
    expect(findKinPaths(state, 'me', 'cousin', { maxPaths: 1 })).toHaveLength(1);
    expect(findKinPaths(state, 'me', 'cousin', { maxDepth: 3 })).toEqual([]);
    expect(findKinPaths(state, 'me', 'cousin', { maxPaths: 0 })).toEqual([]);
    expect(findKinPaths(state, 'me', 'cousin', { maxPaths: 50 }).length).toBeLessThanOrEqual(50);
  });

  it('handles self, unknown and unrelated people', () => {
    expect(findKinPaths(state, 'me', 'me')).toEqual([{ viewerId: 'me', targetId: 'me', viewerSex: 'male', targetSex: 'male', steps: [] }]);
    expect(findKinPaths(state, 'me', 'ghost')).toEqual([]);
    const s = new TreeBuilder().people('male', 'a', 'b').build();
    expect(findKinPaths(s, 'a', 'b')).toEqual([]);
  });

  it('reuses a prebuilt graph of the same state, and ignores one of another state', () => {
    const g = createGraph(state);
    expect(findKinPaths(state, 'me', 'tau', { graph: g })).toEqual(findKinPaths(state, 'me', 'tau'));
    const other = createGraph(new TreeBuilder().people('male', 'zz').build());
    expect(findKinPaths(state, 'me', 'tau', { graph: other }).map(pathKey)[0]).toBe('F.eB');
  });

  it('is deterministic', () => {
    expect(findKinPaths(state, 'wife', 'cousin')).toEqual(findKinPaths(state, 'wife', 'cousin'));
  });
});

describe('compareKinPaths', () => {
  it('orders by steps, co-parent jumps, spouse steps, non-birth links, then key', () => {
    expect(compareKinPaths(kp('F'), kp('F.B'))).toBeLessThan(0);
    expect(compareKinPaths(kp('F.W'), kp('yZ.M'))).toBeLessThan(0);
    expect(compareKinPaths(kp('M.B'), kp('W.B'))).toBeLessThan(0);
    expect(compareKinPaths(kp('F.B'), kp('F.B', 'step'))).toBeLessThan(0);
    expect(compareKinPaths(kp('F.eB'), kp('M.eB'))).toBeLessThan(0);
    expect(compareKinPaths(kp('F.eB'), kp('F.eB'))).toBe(0);
  });
});

describe('coParentJumps', () => {
  const j = (key: string): number => coParentJumps(kp(key).steps);
  it('is zero for blood shapes Par* Sib? Ch* and for spouse-separated blood paths', () => {
    for (const k of ['F', 'F.F.B.S.D', 'eB', 'S.S', 'M.Z.D', 'W.F.B', 'S.W.F', 'F.W.S']) expect(j(k), k).toBe(0);
  });
  it('counts each turn back up or second sideways move', () => {
    expect(j('S.M')).toBe(1);
    expect(j('yZ.M')).toBe(1);
    expect(j('B.Z')).toBe(1);
    expect(j('S.Z')).toBe(1);
    expect(j('S.M.S.F')).toBe(2);
  });
});
