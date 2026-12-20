import { describe, expect, it } from 'vitest';
import { findPaths, type GraphPath } from '@ft/core';
import { normalizePath, pathKey, stepToken, type KinStep } from '../src/index';
import { TreeBuilder, bigFamily } from './fixtures';

const state = bigFamily();

describe('normalizePath', () => {
  it('maps parent, child and spouse steps by the reached person’s sex', () => {
    const p: GraphPath = {
      from: 'me',
      to: 'wife',
      steps: [
        { kind: 'parent', personId: 'dad', linkKind: 'birth' },
        { kind: 'parent', personId: 'gm', linkKind: 'birth' },
      ],
    };
    const k = normalizePath(state, p);
    expect(k.steps.map((s) => s.code)).toEqual(['F', 'M']);
    expect(k.steps.map((s) => s.link)).toEqual(['birth', 'birth']);
    expect(k.viewerId).toBe('me');
    expect(k.targetId).toBe('wife');
    expect(k.viewerSex).toBe('male');
    expect(k.targetSex).toBe('female');

    const down = normalizePath(state, { from: 'gf', to: 'bua', steps: [{ kind: 'child', personId: 'bua', linkKind: 'birth' }] });
    expect(down.steps).toEqual([{ code: 'D', link: 'birth', personId: 'bua' }]);

    // Spouse steps carry the union's status (for "~current" / "~former" / "~widowed" qualifiers)
    // and its kind (for "~engaged" / "~married").
    const sp = normalizePath(state, { from: 'me', to: 'wife', steps: [{ kind: 'spouse', personId: 'wife', unionId: 'u-me-wife' }] });
    expect(sp.steps).toEqual([{ code: 'W', link: 'union', unionStatus: 'current', unionKind: 'marriage', personId: 'wife' }]);
    const ex = normalizePath(state, { from: 'ex', to: 'dad', steps: [{ kind: 'spouse', personId: 'dad', unionId: 'u-dad-ex' }] });
    expect(ex.steps).toEqual([{ code: 'H', link: 'union', unionStatus: 'divorced', unionKind: 'marriage', personId: 'dad' }]);
  });

  it('uses the sex-neutral codes for other/unknown sex', () => {
    const s = new TreeBuilder().person('a', 'unknown').person('b', 'other').people('male', 'c', 'd').link('a', 'b').link('c', 'b').marry('b', 'd').build();
    expect(pathKey(normalizePath(s, { from: 'a', to: 'b', steps: [{ kind: 'parent', personId: 'b', linkKind: 'birth' }] }))).toBe('P');
    expect(pathKey(normalizePath(s, { from: 'b', to: 'a', steps: [{ kind: 'child', personId: 'a', linkKind: 'birth' }] }))).toBe('C');
    expect(pathKey(normalizePath(s, { from: 'd', to: 'b', steps: [{ kind: 'spouse', personId: 'b' }] }))).toBe('Sp');
    const sib = normalizePath(s, {
      from: 'c',
      to: 'a',
      steps: [
        { kind: 'parent', personId: 'b', linkKind: 'birth' },
        { kind: 'child', personId: 'a', linkKind: 'birth' },
      ],
    });
    expect(sib.steps).toEqual([{ code: 'Sb', age: 'u', link: 'birth', personId: 'a' }]);
    expect(sib.viewerSex).toBe('male');
    expect(sib.targetSex).toBe('unknown');
  });

  it('collapses [parent, child] into one sibling step with the age relative to the previous person', () => {
    const k = normalizePath(state, {
      from: 'me',
      to: 'tau',
      steps: [
        { kind: 'parent', personId: 'dad', linkKind: 'birth' },
        { kind: 'parent', personId: 'gf', linkKind: 'birth' },
        { kind: 'child', personId: 'tau', linkKind: 'birth' },
      ],
    });
    expect(k.steps).toEqual([
      { code: 'F', link: 'birth', personId: 'dad' },
      { code: 'B', age: 'e', link: 'birth', personId: 'tau' },
    ]);
    expect(pathKey(k)).toBe('F.eB');
  });

  it('marks age from sibling rank, from birth dates, or unknown', () => {
    const key = (target: string): string[] => findPaths(state, 'me', target).map((p) => pathKey(normalizePath(state, p)));
    expect(key('chacha')[0]).toBe('F.yB'); // rank 3 vs dad's 2
    expect(key('uncleU')[0]).toBe('F.B'); // no rank, no date
    expect(key('mamaE')[0]).toBe('M.eB'); // 1960 vs 1965
    expect(key('mamaY')[0]).toBe('M.yB'); // 1970 vs 1965
    expect(key('sis')[0]).toBe('eZ');
    expect(key('yb')[0]).toBe('yB');
  });

  it('keeps [child, parent] pairs as two steps', () => {
    const s = new TreeBuilder().person('me', 'male').person('kid', 'female').person('ma', 'female').child('kid', ['me', 'ma']).build();
    const [p] = findPaths(s, 'me', 'ma');
    expect(p).toBeDefined();
    expect(pathKey(normalizePath(s, p as GraphPath))).toBe('D.M');
  });

  it('does not collapse going up and straight back down to the same person', () => {
    const k = normalizePath(state, {
      from: 'me',
      to: 'me',
      steps: [
        { kind: 'parent', personId: 'dad', linkKind: 'birth' },
        { kind: 'child', personId: 'me', linkKind: 'birth' },
      ],
    });
    expect(pathKey(k)).toBe('F.S');
  });

  it('flags half-siblings (exactly one shared birth parent, a different other parent recorded)', () => {
    const [toHalf] = findPaths(state, 'me', 'half');
    const step = normalizePath(state, toHalf as GraphPath).steps[0] as KinStep;
    expect(step).toMatchObject({ code: 'Z', age: 'y', half: true, personId: 'half' });
    const [toSis] = findPaths(state, 'me', 'sis');
    expect(normalizePath(state, toSis as GraphPath).steps[0]?.half).toBeUndefined();
  });

  it('does not call siblings half when the second parent is simply not recorded', () => {
    const s = new TreeBuilder().people('male', 'dad', 'a', 'b').child('a', ['dad'], 1).child('b', ['dad'], 2).build();
    const [p] = findPaths(s, 'a', 'b');
    const step = normalizePath(s, p as GraphPath).steps[0];
    expect(step).toMatchObject({ code: 'B', age: 'y' });
    expect(step?.half).toBeUndefined();
  });

  it('takes the non-birth link kind through the shared parent for sibling steps', () => {
    const s = new TreeBuilder()
      .people('male', 'stepdad', 'me', 'kid')
      .link('me', 'stepdad', 'step')
      .link('kid', 'stepdad', 'birth')
      .build();
    const [p] = findPaths(s, 'me', 'kid');
    expect(normalizePath(s, p as GraphPath).steps).toEqual([{ code: 'B', age: 'u', link: 'step', personId: 'kid' }]);
    const back = findPaths(s, 'kid', 'me')[0] as GraphPath;
    expect(normalizePath(s, back).steps[0]?.link).toBe('step');
  });

  it('keeps parent/child link kinds', () => {
    const s = new TreeBuilder().people('female', 'ma', 'me').link('me', 'ma', 'adoptive').build();
    const [p] = findPaths(s, 'me', 'ma');
    expect(normalizePath(s, p as GraphPath).steps).toEqual([{ code: 'M', link: 'adoptive', personId: 'ma' }]);
  });

  it('handles the empty path and unknown people', () => {
    expect(normalizePath(state, { from: 'me', to: 'me', steps: [] })).toEqual({ viewerId: 'me', targetId: 'me', viewerSex: 'male', targetSex: 'male', steps: [] });
    const k = normalizePath(state, { from: 'ghost', to: 'nobody', steps: [{ kind: 'spouse', personId: 'nobody' }] });
    expect(k.viewerSex).toBe('unknown');
    expect(pathKey(k)).toBe('Sp');
  });

  it('does not mutate its inputs', () => {
    const path: GraphPath = {
      from: 'me',
      to: 'cousin',
      steps: [
        { kind: 'parent', personId: 'dad', linkKind: 'birth' },
        { kind: 'parent', personId: 'gf', linkKind: 'birth' },
        { kind: 'child', personId: 'tau', linkKind: 'birth' },
        { kind: 'child', personId: 'cousin', linkKind: 'birth' },
      ],
    };
    const before = structuredClone(path);
    const stateBefore = structuredClone(state);
    expect(pathKey(normalizePath(state, path))).toBe('F.eB.S');
    expect(path).toEqual(before);
    expect(state).toEqual(stateBefore);
  });
});

describe('pathKey', () => {
  const step = (code: KinStep['code'], age?: KinStep['age']): KinStep => ({ code, personId: 'x', ...(age ? { age } : {}) });

  it('joins tokens with "." and prefixes known sibling ages', () => {
    expect(pathKey([step('F'), step('B', 'e'), step('W')])).toBe('F.eB.W');
    expect(pathKey([step('M'), step('Z', 'u')])).toBe('M.Z');
    expect(pathKey([step('B')])).toBe('B');
    expect(pathKey([step('Sb', 'y'), step('Sp')])).toBe('ySb.Sp');
    expect(pathKey([])).toBe('');
  });

  it('accepts a KinPath or a step array', () => {
    const steps = [step('F'), step('Z', 'y')];
    expect(pathKey({ viewerId: 'a', targetId: 'b', viewerSex: 'male', targetSex: 'female', steps })).toBe(pathKey(steps));
  });

  it('ignores stray age marks on non-sibling steps', () => {
    expect(stepToken(step('F', 'e'))).toBe('F');
  });
});
