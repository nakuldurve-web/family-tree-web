/**
 * Naming patterns: the Marathi variant computes the middle name from the tree
 * (father's given name before marriage, husband's after, for women; father's
 * given name always, for men). A widow keeps her late husband's name, and a
 * dattak or adopted child takes the adoptive father's. Hindi and Indian
 * English use the pack-level pattern with stored parts only.
 */
import { describe, expect, it } from 'vitest';
import { applyOps, type OpBody, type ParentLinkKind, type UnionStatus } from '@ft/core';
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

  it('a dattak son takes his adoptive father\'s given name, computed from the dattak link', () => {
    // Nothing is stored: the fixture's name record for Aditya has only his given name and surname.
    expect(computedParts(state, 'aditya', mr)).toEqual([{ type: 'father-name', value: 'महेश' }]);
    expect(text('aditya')).toBe('आदित्य महेश जोशी');
  });

  it('a widow keeps her late husband\'s given name', () => {
    // Govind died first (union status "widowed"); Gangubai's father is not in the tree.
    expect(computedParts(state, 'gangubai', mr)).toEqual([{ type: 'husband-name', value: 'गोविंद' }]);
    expect(text('gangubai')).toBe('गंगूबाई गोविंद जोशी');
    expect(text('gangubai', mr, { kind: 'birth' })).toBe('गंगूबाई खरे');
  });

  it('a widow who remarried takes her current husband\'s name, from the later union', () => {
    expect(text('pallavi')).toBe('पल्लवी कुणाल देशमुख');
  });

  it('a stepfather never gives his name: Ishaan keeps his late father\'s', () => {
    expect(computedParts(state, 'ishaan', mr)).toEqual([{ type: 'father-name', value: 'सचिन' }]);
    expect(text('ishaan')).toBe('ईशान सचिन गोखले');
    expect(text('riya')).toBe('रिया कुणाल देशमुख');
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

  describe('link kinds and union statuses', () => {
    const put = (body: OpBody[]) => applyOps(state, body, { actor: OWNER, now: NOW }).state;
    const personOp = (id: string, sex: 'male' | 'female'): OpBody => ({
      type: 'entity.put',
      entity: 'person',
      value: { id, sex, living: 'living', createdBy: OWNER, createdAt: NOW },
    });
    const nameOp = (id: string, given: string, surname: string): OpBody => ({
      type: 'entity.put',
      entity: 'name',
      value: { id: `n-${id}`, personId: id, kind: 'birth', script: 'Deva', parts: [{ type: 'given', value: given }, { type: 'surname', value: surname }], primary: true },
    });
    const linkOp = (child: string, parent: string, kind: ParentLinkKind): OpBody => ({
      type: 'entity.put',
      entity: 'parentLink',
      value: { id: `l-${child}-${parent}`, childId: child, parentId: parent, kind },
    });
    const statusOp = (union: string, status: UnionStatus): OpBody => ({ type: 'entity.patch', entity: 'union', id: union, patch: { status } });

    it('a dattak daughter takes her adoptive father\'s name, even when her birth father is recorded', () => {
      const s = put([
        personOp('gauri', 'female'),
        nameOp('gauri', 'गौरी', 'जोशी'),
        personOp('balwant', 'male'),
        nameOp('balwant', 'बळवंत', 'कुलकर्णी'),
        linkOp('gauri', 'balwant', 'birth'),
        linkOp('gauri', 'mahesh', 'dattak'),
        linkOp('gauri', 'vandana', 'dattak'),
      ]);
      expect(resolveName(s, 'gauri', mr).text).toBe('गौरी महेश जोशी');
    });

    it('an adopted son takes the adoptive father\'s name; a foster or step father gives none', () => {
      const s = put([
        personOp('omkar', 'male'),
        nameOp('omkar', 'ओंकार', 'जोशी'),
        personOp('dinesh', 'male'),
        nameOp('dinesh', 'दिनेश', 'जोशी'),
        linkOp('omkar', 'dinesh', 'adoptive'),
        personOp('chetan', 'male'),
        nameOp('chetan', 'चेतन', 'जोशी'),
        linkOp('chetan', 'dinesh', 'foster'),
        personOp('mihir', 'male'),
        nameOp('mihir', 'मिहीर', 'जोशी'),
        linkOp('mihir', 'dinesh', 'step'),
      ]);
      expect(resolveName(s, 'omkar', mr).text).toBe('ओंकार दिनेश जोशी');
      expect(resolveName(s, 'chetan', mr).text).toBe('चेतन जोशी');
      expect(resolveName(s, 'mihir', mr).text).toBe('मिहीर जोशी');
    });

    it('a divorced woman shows her father\'s name again', () => {
      const s = put([statusOp('u-sanjay-madhuri', 'divorced')]);
      expect(resolveName(s, 'madhuri', mr).text).toBe('माधुरी श्रीकांत जोशी');
    });

    it('a widow does not show her father\'s name next to her husband\'s', () => {
      const s = put([statusOp('u-sanjay-madhuri', 'widowed')]);
      expect(computedParts(s, 'madhuri', mr)).toEqual([{ type: 'husband-name', value: 'संजय' }]);
      expect(resolveName(s, 'madhuri', mr).text).toBe('माधुरी संजय जोशी');
    });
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
    for (const id of ['sanjay', 'madhuri', 'anita', 'smita', 'aditya', 'aarav', 'gangubai', 'pallavi', 'ishaan']) expect(resolve(id).text).toBe(text(id));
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
