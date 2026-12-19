import { describe, expect, it } from 'vitest';
import { emptyTree, type TreeState } from '@ft/core';
import { BACKUP_FORMAT, BACKUP_VERSION, ImportError, exportJson, importJson } from '../src';
import { NOW, OWNER, richTree } from './helpers';

const errorOf = (f: () => unknown): ImportError => {
  try {
    f();
  } catch (e) {
    if (e instanceof ImportError) return e;
    throw e;
  }
  throw new Error('expected an ImportError');
};

describe('exportJson', () => {
  it('wraps the state in the backup envelope', () => {
    const state = richTree();
    const backup = JSON.parse(exportJson(state, NOW)) as Record<string, unknown>;
    expect(backup.format).toBe(BACKUP_FORMAT);
    expect(backup.version).toBe(BACKUP_VERSION);
    expect(backup.exportedAt).toBe('2026-01-15T10:30:00.000Z');
    expect(backup.state).toEqual(state);
  });

  it('is pure: the state is unchanged and the output depends only on the inputs', () => {
    const state = richTree();
    const before = structuredClone(state);
    const a = exportJson(state, NOW);
    expect(state).toEqual(before);
    expect(exportJson(state, NOW)).toBe(a);
  });

  it('rejects a bad timestamp', () => {
    expect(() => exportJson(richTree(), Number.NaN)).toThrow(TypeError);
    expect(() => exportJson(richTree(), -1)).toThrow(TypeError);
  });
});

describe('importJson', () => {
  it('round-trips a rich tree losslessly', () => {
    const state = richTree();
    expect(importJson(exportJson(state, NOW))).toEqual(state);
  });

  it('round-trips an empty tree and accepts a bare state and a BOM', () => {
    const state = emptyTree({ name: 'Empty' }, OWNER, NOW);
    expect(importJson(exportJson(state, NOW))).toEqual(state);
    expect(importJson(JSON.stringify(state))).toEqual(state);
    expect(importJson(`\uFEFF${exportJson(state, NOW)}`)).toEqual(state);
  });

  it('explains files that are not backups', () => {
    expect(errorOf(() => importJson('{not json')).message).toMatch(/not valid JSON/);
    expect(errorOf(() => importJson('[1,2]')).message).toMatch(/must be a JSON object/);
    expect(errorOf(() => importJson('{"hello":1}')).message).toMatch(/not a family-tree backup/);
    expect(errorOf(() => importJson('{"format":"gedcom"}')).message).toMatch(/format is "gedcom"/);
    expect(errorOf(() => importJson(`{"format":"${BACKUP_FORMAT}","version":1}`)).message).toMatch(/no "state" object/);
  });

  it('explains version mismatches', () => {
    const state = emptyTree({ name: 'E' }, OWNER, NOW);
    const newer = JSON.stringify({ format: BACKUP_FORMAT, version: 2, exportedAt: '', state });
    expect(errorOf(() => importJson(newer)).message).toMatch(/newer version of the app/);
    const odd = JSON.stringify({ format: BACKUP_FORMAT, version: '1', exportedAt: '', state });
    expect(errorOf(() => importJson(odd)).message).toMatch(/Unsupported backup version "1"/);
  });

  it('lists schema problems with their paths', () => {
    const state = richTree() as unknown as { persons: Record<string, Record<string, unknown>> };
    (state.persons.vinayak as Record<string, unknown>).sex = 'robot';
    (state.persons.shobha as Record<string, unknown>).extra = 1;
    const e = errorOf(() => importJson(exportJson(state as unknown as TreeState, NOW)));
    expect(e.message).toMatch(/does not match the tree format \(2 problems\)/);
    expect(e.issues.some((i) => i.startsWith('persons.vinayak.sex:'))).toBe(true);
    expect(e.issues.some((i) => i.startsWith('persons.shobha'))).toBe(true);
    expect(e.message).toContain('persons.vinayak.sex');
  });

  it('lists broken tree rules', () => {
    const state = richTree();
    // A third birth parent.
    state.parentLinks.extra = { id: 'extra', childId: 'vinayak', parentId: 'godfather', kind: 'birth' };
    // A cycle.
    state.parentLinks.cycle = { id: 'cycle', childId: 'ramchandra', parentId: 'vinayak', kind: 'adoptive' };
    const e = errorOf(() => importJson(exportJson(state, NOW)));
    expect(e.message).toMatch(/breaks \d+ tree rules?/);
    expect(e.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('caps the listed problems', () => {
    const state = richTree() as unknown as { persons: Record<string, Record<string, unknown>> };
    for (const p of Object.values(state.persons)) {
      p.sex = 'x';
      p.living = 'x';
    }
    const e = errorOf(() => importJson(JSON.stringify(state)));
    expect(e.issues).toHaveLength(26);
    expect(e.issues[25]).toMatch(/and \d+ more/);
  });
});
