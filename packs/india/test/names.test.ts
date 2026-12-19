/**
 * Naming patterns: the Marathi variant computes the middle name from the tree
 * (father's given name before marriage, husband's after, for women; father's
 * given name always, for men); Hindi and Indian English use the pack-level
 * pattern with stored parts only.
 */
import { describe, expect, it } from 'vitest';
import { applyOps, type OpBody } from '@ft/core';
import { computedParts, createNameResolver, resolveName } from '@ft/names';
import { resolvePackVariant } from '@ft/packs';
import { indiaPack } from '../src/index';
import { NOW, OWNER, joshiFamily } from './fixture';

const state = joshiFamily();
const mr = resolvePackVariant(indiaPack, 'mr').names;
const hi = resolvePackVariant(indiaPack, 'hi').names;
const en = resolvePackVariant(indiaPack, 'en-IN').names;

const text = (id: string, rules = mr, opts: Parameters<typeof resolveName>[3] = {}): string => resolveName(state, id, rules, opts).text;

describe('Marathi computed names (variant mr)', () => {
  it.each([
    // Men carry the father's given name whether or not they are married.
    ['sanjay', 'संजय सुरेश जोशी'],
    ['ajay', 'अजय सुरेश जोशी'],
    ['aarav', 'आरव संजय जोशी'],
    ['vinayak', 'विनायक गोविंद जोशी'],
    // An unmarried woman carries her father's given name.
    ['anita', 'अनिता सुरेश जोशी'],
    ['diya', 'दिया संजय जोशी'],
    // A married woman shows her married record with her husband's given name.
    ['madhuri', 'माधुरी संजय जोशी'],
    ['asha', 'आशा सुरेश जोशी'],
    ['smita', 'स्मिता नितीन पाटील'],
  ])('%s → %s', (id, expected) => {
    expect(text(id)).toBe(expected);
  });

  it('a married woman\'s birth record keeps her maiden pattern (father\'s name, birth surname)', () => {
    expect(text('madhuri', mr, { kind: 'birth' })).toBe('माधुरी श्रीकांत देशमुख');
    expect(text('asha', mr, { kind: 'birth' })).toBe('आशा रामचंद्र देशपांडे');
    expect(text('smita', mr, { kind: 'birth' })).toBe('स्मिता सुरेश जोशी');
  });

  it('computes the parts from the links, never from stored text', () => {
    expect(computedParts(state, 'madhuri', mr)).toEqual([{ type: 'husband-name', value: 'संजय' }]);
    expect(computedParts(state, 'anita', mr)).toEqual([{ type: 'father-name', value: 'सुरेश' }]);
    expect(computedParts(state, 'sanjay', mr)).toEqual([{ type: 'father-name', value: 'सुरेश' }]);
    expect(computedParts(state, 'madhuri', mr, 'Deva', { kind: 'birth' })).toEqual([{ type: 'father-name', value: 'श्रीकांत' }]);
  });

  it('a dattak son has no computed father-name (birth links only), so the family stores it', () => {
    // Limitation of @ft/names: 'birth-father' reads birth links only. The stored part is shown instead.
    expect(computedParts(state, 'aditya', mr)).toEqual([]);
    expect(text('aditya')).toBe('आदित्य महेश जोशी');
  });

  it('follows a marriage: the middle name changes when the union is recorded', () => {
    const withUnion = (kind: 'marriage' | 'engagement') =>
      applyOps(
        state,
        [
          { type: 'entity.put', entity: 'person', value: { id: 'kiran', sex: 'male', living: 'living', createdBy: OWNER, createdAt: NOW } },
          {
            type: 'entity.put',
            entity: 'name',
            value: { id: 'n-kiran', personId: 'kiran', kind: 'birth', script: 'Deva', parts: [{ type: 'given', value: 'किरण' }, { type: 'surname', value: 'गोखले' }], primary: true },
          },
          { type: 'entity.put', entity: 'union', value: { id: 'u-anita-kiran', partners: ['anita', 'kiran'], kind, status: 'current' } },
        ] satisfies OpBody[],
        { actor: OWNER, now: NOW },
      ).state;
    // No married record yet: her birth record is shown with her husband's name.
    expect(resolveName(withUnion('marriage'), 'anita', mr).text).toBe('अनिता किरण जोशी');
    // An engagement is not a marriage.
    expect(resolveName(withUnion('engagement'), 'anita', mr).text).toBe('अनिता सुरेश जोशी');
  });

  it('works in Latin script from Latin records', () => {
    expect(text('sanjay', mr, { script: 'Latn' })).toBe('Sanjay Suresh Joshi');
  });

  it('short, formal and sort contexts', () => {
    expect(text('sanjay', mr, { context: 'short' })).toBe('संजय');
    expect(text('vinayak', mr, { context: 'formal' })).toBe('श्री. विनायक गोविंद जोशी');
    expect(text('madhuri', mr, { context: 'sort' })).toBe('जोशी माधुरी संजय');
  });

  it('the batch resolver agrees with resolveName', () => {
    const resolve = createNameResolver(state, mr);
    for (const id of ['sanjay', 'madhuri', 'anita', 'smita', 'aditya', 'aarav']) expect(resolve(id).text).toBe(text(id));
  });

  it('people without names resolve to empty text', () => {
    expect(text('dilip')).toBe('');
    expect(text('dilip', mr, { fallbackText: '?' })).toBe('?');
  });
});

describe('pack-level names (variants hi and en-IN)', () => {
  it('hi and en-IN share the pack-level rules; mr overrides them', () => {
    expect(hi).toBe(indiaPack.names);
    expect(en).toBe(indiaPack.names);
    expect(mr).not.toBe(indiaPack.names);
  });

  it('shows stored parts only, with the honorific', () => {
    expect(text('sanjay', hi)).toBe('संजय जोशी');
    expect(text('vinayak', hi)).toBe('श्री. विनायक जोशी');
    expect(text('madhuri', hi)).toBe('माधुरी जोशी');
    expect(text('madhuri', hi, { kind: 'birth' })).toBe('माधुरी देशमुख');
    expect(text('sanjay', hi, { context: 'short' })).toBe('संजय');
  });

  it('Indian English asks for Latin script', () => {
    expect(text('sanjay', en, { script: 'Latn' })).toBe('Sanjay Joshi');
    expect(resolveName(state, 'suresh', en, { script: 'Latn' })).toMatchObject({ script: 'Latn', text: 'Suresh Joshi' });
  });

  it('the pack-level rules compute no parts', () => {
    expect(computedParts(state, 'madhuri', hi)).toEqual([]);
  });
});
