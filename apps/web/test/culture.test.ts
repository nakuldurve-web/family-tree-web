import { describe, expect, it } from 'vitest';
import { applyOp, emptyTree, type OpBody, type TreeState } from '@ft/core';
import { createBirthNamer, createKinship, createNamer, createSearch, supportedVariant } from '../src/domain/culture';
import { addParentOp, addSelfOp, type PersonInput } from '../src/domain/ops';
import { formatDate, fromFamilyDate, lifeYears, toFamilyDate } from '../src/domain/dates';
import { syncUrl } from '../src/tree/useTreeSync';
import { clip, wrapName } from '../src/tree/TreeView';
import { whatsappLink } from '../src/tree/InvitePanel';

const O = 'u1';
const NOW = Date.UTC(2026, 0, 1);

function family(): { s: TreeState; me: string; dad: string } {
  let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, O, NOW);
  const ctx = () => ({ state: s, userId: O, now: NOW });
  const apply = (op: OpBody) => (s = applyOp(s, op, { actor: O, now: NOW }).state);
  const p = (given: string, sex: PersonInput['sex'], extra: Partial<PersonInput> = {}): PersonInput => ({ given, surname: 'Kulkarni', sex, living: 'living', ...extra });
  const me = addSelfOp(ctx(), p('Meera', 'female', { otherGiven: 'मीरा', otherSurname: 'कुलकर्णी' }), 'owner');
  apply(me.op);
  const dad = addParentOp(ctx(), me.personId, p('Ravi', 'male', { otherGiven: 'रवी', otherSurname: 'कुलकर्णी', living: 'deceased', birth: { year: 1950 }, death: { year: 2019 } }));
  apply(dad.op);
  return { s, me: me.personId, dad: dad.personId };
}

describe('name before marriage on the card', () => {
  const wife = (maiden: PersonInput['maiden'], extra: Partial<PersonInput> = {}) => {
    let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, O, NOW);
    const input: PersonInput = { given: 'Kamala', surname: 'Kulkarni', sex: 'female', living: 'living', ...(maiden ? { maiden } : {}), ...extra };
    const r = addSelfOp({ state: s, userId: O, now: NOW }, input, 'owner');
    s = applyOp(s, r.op, { actor: O, now: NOW }).state;
    return (v: string) => createBirthNamer(s, v)(r.personId);
  };
  it('is the whole name: first name, father’s name and surname', () => {
    expect(wife({ given: '', middle: 'Vishnu', surname: 'Patil' })('india/mr')).toBe('Kamala Vishnu Patil');
    expect(wife({ given: 'Sudha', middle: '', surname: 'Patil' })('india/mr')).toBe('Sudha Patil');
    expect(wife({ given: 'Sudha', middle: '', surname: '' })('india/en-IN')).toBe('Sudha');
  });
  it('takes the father’s name from the tree, in every language', () => {
    let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, O, NOW);
    const add = (r: { op: Parameters<typeof applyOp>[1] }) => void (s = applyOp(s, r.op, { actor: O, now: NOW }).state);
    const her = addSelfOp({ state: s, userId: O, now: NOW }, { given: 'Kamala', surname: 'Kulkarni', sex: 'female', living: 'living', maiden: { given: 'Sudha', middle: '', surname: 'Patil' } }, 'owner');
    add(her);
    add(addParentOp({ state: s, userId: O, now: NOW }, her.personId, { given: 'Vishnu', surname: 'Patil', sex: 'male', living: 'living' }));
    for (const v of ['india/mr', 'india/hi', 'india/en-IN']) expect(createBirthNamer(s, v)(her.personId)).toBe('Sudha Vishnu Patil');
  });
  it('is nothing for men, and for women shown by the name they were born with', () => {
    const { s, me, dad } = family();
    expect([me, dad].map(createBirthNamer(s, 'india/mr'))).toEqual(['', '']);
    expect(wife(null)('india/mr')).toBe('');
  });
});

describe('display names', () => {
  it('uses the variant: Devanagari for Marathi (with the computed father name), Latin for English', () => {
    const { s, me, dad } = family();
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Meera Kulkarni');
    // Marathi full names carry the father's given name as the middle name.
    expect(createNamer(s, 'india/mr')(me)).toBe('मीरा रवी कुलकर्णी');
    expect(createNamer(s, 'india/hi')(dad)).toBe('रवी कुलकर्णी');
    expect(createNamer(s, 'india/mr', 'short')(dad)).toBe('रवी');
  });
});

describe('kinship terms', () => {
  it('labels relatives from the viewer\'s own node in each variant', () => {
    const { s, me, dad } = family();
    expect(createKinship(s, me, 'india/mr', O)(dad)?.label).toBe('बाबा');
    expect(createKinship(s, me, 'india/hi', O)(dad)?.label).toBe('पिताजी');
    expect(createKinship(s, me, 'india/en-IN', O)(dad)?.label).toBe('father');
    expect(createKinship(s, dad, 'india/en-IN', O)(me)?.label).toBe('daughter');
  });

  it('gives nothing without a viewer node', () => {
    const { s, dad } = family();
    expect(createKinship(s, null, 'india/mr', O)(dad)).toBeNull();
    expect(createKinship(s, 'missing', 'india/mr', O)(dad)).toBeNull();
  });

  it('family term overrides win', () => {
    let { s, me, dad } = family();
    s = applyOp(s, { type: 'entity.put', entity: 'termOverride', value: { id: 'ov1', scope: 'family', path: 'F', variant: 'india/mr', term: 'अण्णा' } }, { actor: O, now: NOW }).state;
    expect(createKinship(s, me, 'india/mr', O)(dad)?.label).toBe('अण्णा');
  });

  it('unknown variants fall back to English (India)', () => {
    expect(supportedVariant('other/xx')).toBe('india/en-IN');
    expect(supportedVariant('india/hi')).toBe('india/hi');
  });
});

describe('search', () => {
  it('finds people across scripts', () => {
    const { s, dad } = family();
    const search = createSearch(s, 'india/mr');
    expect(search('ravi')).toContain(dad);
    expect(search('रवी')).toContain(dad);
    expect(search('   ')).toEqual([]);
  });
});

describe('dates', () => {
  it('keeps the precision it was given', () => {
    expect(toFamilyDate({ year: 1950 })).toEqual({ parts: { calendar: 'gregorian', year: 1950 }, approx: { year: 1950 } });
    expect(toFamilyDate({ year: 1950, month: 2, day: 30 })).toEqual({ parts: { calendar: 'gregorian', year: 1950, month: 2 }, approx: { year: 1950, month: 2 } });
    expect(toFamilyDate({ year: 1950, month: 3, day: 12, about: true })?.qualifier).toBe('about');
    expect(toFamilyDate({})).toBeNull();
    expect(toFamilyDate({ year: 0 })).toBeNull();
    expect(fromFamilyDate(toFamilyDate({ year: 1990, month: 5, day: 12 })!)).toEqual({ year: 1990, month: 5, day: 12 });
    expect(formatDate(toFamilyDate({ year: 1990, month: 5, day: 12 })!)).toBe('12 May 1990');
    expect(formatDate(toFamilyDate({ year: 1990, about: true })!)).toBe('about 1990');
  });

  it('life years', () => {
    const { s, me, dad } = family();
    expect(lifeYears(s, dad)).toBe('1950–2019');
    expect(lifeYears(s, me)).toBe('');
  });
});

describe('small helpers', () => {
  it('builds the sync URL for the page origin', () => {
    expect(syncUrl('tree-1', { protocol: 'https:', host: 'family.example.org' })).toBe('wss://family.example.org/trees/tree-1/sync');
    expect(syncUrl('tree-1', { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/trees/tree-1/sync');
  });

  it('clips long names', () => {
    expect(clip('Meera', 10)).toBe('Meera');
    expect(clip('Meera Ravi Kulkarni-Deshpande', 10)).toBe('Meera Rav…');
  });

  it('wraps long names over two lines between words', () => {
    expect(wrapName('Asha Kulkarni', 19)).toEqual(['Asha Kulkarni']);
    expect(wrapName('Sunita Ravi Kulkarni', 19)).toEqual(['Sunita Ravi', 'Kulkarni']);
    expect(wrapName('सुनीता रवी कुलकर्णी', 12)).toEqual(['सुनीता रवी', 'कुलकर्णी']);
    expect(wrapName('Venkatasubramanian Iyer', 10)).toEqual(['Venkatasu…', 'Iyer']);
    expect(wrapName('A B C D E F G H I J K L M N O P', 7)).toEqual(['A B C D', 'E F G…']);
  });

  it('makes a WhatsApp share link', () => {
    expect(whatsappLink('Join “Kulkarni family”: https://x.example/invite/abc')).toBe(
      'https://wa.me/?text=Join%20%E2%80%9CKulkarni%20family%E2%80%9D%3A%20https%3A%2F%2Fx.example%2Finvite%2Fabc',
    );
  });
});
