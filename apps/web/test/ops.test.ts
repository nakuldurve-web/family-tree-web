import { describe, expect, it } from 'vitest';
import { applyOp, authorize, createGraph, emptyTree, validateState, type OpBody, type Role, type TreeState } from '@ft/core';
import { ClientOpSchema } from '@ft/api-contract';
import {
  importOrderOp,
  addChildOp,
  addParentOp,
  addSelfOp,
  addSiblingOp,
  addSpouseOp,
  birthLinksOf,
  claimOp,
  deletePersonOp,
  editPersonOp,
  personInputOf,
  singleParentChildren,
  type OpCtx,
  type PersonInput,
} from '../src/domain/ops';
import { albumsOf, embedUrlOf } from '../src/domain/albums';
import { familyOf, siblingFamilies, siblingOrderOp } from '../src/domain/siblings';
import { Fam } from './fixtures/family';
import { createKinship, createNamer, createSearch, computedMiddleOf, shownNameOf } from '../src/domain/culture';
import { summarizeOps } from '../src/domain/summary';

const OWNER = 'u-owner';
const EDITOR = 'u-editor';
const CONTRIB = 'u-contrib';
const NOW = Date.UTC(2026, 11, 1);
const TODAY = { year: 2026, month: 12, day: 1 };

function tree(): TreeState {
  let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW, 'Asha');
  for (const [userId, role] of [
    [EDITOR, 'editor'],
    [CONTRIB, 'contributor'],
  ] as Array<[string, Role]>) {
    s = applyOp(s, { type: 'member.put', member: { userId, role, joinedAt: NOW } }, { actor: OWNER, now: NOW }).state;
  }
  return s;
}

let seq = 0;
const ctxFor = (state: TreeState, userId = OWNER): OpCtx => ({ state, userId, now: NOW, newId: () => `id-${++seq}` });

/** Authorizes (expecting `kind`), checks the wire schema, applies and validates the result. */
function commit(state: TreeState, body: OpBody, actor = OWNER, kind: 'allow' | 'suggest' = 'allow'): TreeState {
  const decision = authorize(state, actor, body, TODAY);
  expect(decision).toEqual({ kind });
  const wire = ClientOpSchema.safeParse({ ...body, opId: crypto.randomUUID(), actor, hlc: '0000000000a:0000:w1' });
  expect(wire.success, wire.success ? '' : JSON.stringify(wire.error.issues)).toBe(true);
  const next = applyOp(state, body, { actor, now: NOW }).state;
  expect(validateState(next)).toEqual([]);
  return next;
}

const person = (given: string, surname: string, sex: PersonInput['sex'], extra: Partial<PersonInput> = {}): PersonInput => ({
  given,
  surname,
  sex,
  living: 'living',
  ...extra,
});

function familyWithSelf() {
  let s = tree();
  const self = addSelfOp(ctxFor(s), person('Asha', 'Kulkarni', 'female', { birth: { year: 1990 } }), 'owner');
  s = commit(s, self.op);
  return { s, me: self.personId };
}

describe('start with yourself', () => {
  it('creates the person and an approved claim for the owner', () => {
    const { s, me } = familyWithSelf();
    expect(s.persons[me]).toMatchObject({ sex: 'female', createdBy: OWNER, claimedBy: OWNER });
    expect(s.members[OWNER]?.personId).toBe(me);
    expect(Object.values(s.claims)).toEqual([expect.objectContaining({ personId: me, userId: OWNER, status: 'approved', decidedBy: OWNER })]);
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Asha Kulkarni');
  });

  it('an editor can only request the claim (an admin decides)', () => {
    let s = tree();
    const r = addSelfOp(ctxFor(s, EDITOR), person('Ravi', 'Kulkarni', 'male'), 'editor');
    s = commit(s, r.op, EDITOR);
    expect(Object.values(s.claims)[0]?.status).toBe('pending');
    expect(s.persons[r.personId]?.claimedBy).toBeUndefined();
  });

  it('claims an existing node', () => {
    let s = tree();
    const p = addSelfOp(ctxFor(s, EDITOR), person('Meera', 'Kulkarni', 'female'), 'editor');
    s = commit(s, p.op, EDITOR);
    // A second node, unclaimed, that the owner claims as themselves.
    const other = addSpouseOp(ctxFor(s), p.personId, person('Vikram', 'Kulkarni', 'male'));
    s = commit(s, other.op);
    s = commit(s, claimOp(ctxFor(s), other.personId, 'owner'));
    expect(s.persons[other.personId]?.claimedBy).toBe(OWNER);
  });

  it('a second name in Devanagari is a variant of the first', () => {
    let s = tree();
    const r = addSelfOp(ctxFor(s), person('Asha', 'Kulkarni', 'female', { otherGiven: 'आशा', otherSurname: 'कुलकर्णी' }), 'owner');
    s = commit(s, r.op);
    const names = Object.values(s.names);
    expect(names).toHaveLength(2);
    const latn = names.find((n) => n.script === 'Latn');
    const deva = names.find((n) => n.script === 'Deva');
    expect(deva).toMatchObject({ variantOf: latn?.id, primary: true });
    expect(createNamer(s, 'india/mr')(r.personId)).toBe('आशा कुलकर्णी');
    expect(createNamer(s, 'india/en-IN')(r.personId)).toBe('Asha Kulkarni');
  });
});

describe('adding relatives', () => {
  it('add father, then mother: the second parent forms a couple with the first', () => {
    let { s, me } = familyWithSelf();
    const f = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male', { birth: { year: 1960 } }));
    s = commit(s, f.op);
    const m = addParentOp(ctxFor(s), me, person('Meera', 'Kulkarni', 'female'));
    s = commit(s, m.op);
    const links = birthLinksOf(s, me);
    expect(links.map((l) => l.parentId).sort()).toEqual([f.personId, m.personId].sort());
    const unionIds = new Set(links.map((l) => l.unionId));
    expect(unionIds.size).toBe(1);
    const u = s.unions[[...unionIds][0] as string];
    expect(u?.partners.slice().sort()).toEqual([f.personId, m.personId].sort());
    const kin = createKinship(s, me, 'india/mr', OWNER);
    expect(kin(f.personId)?.label).toBe('बाबा');
    expect(kin(m.personId)?.label).toBe('आई');
    expect(createKinship(s, me, 'india/en-IN', OWNER)(f.personId)?.label).toBe('father');
    // A third parent is refused.
    expect(() => addParentOp(ctxFor(s), me, person('X', 'Y', 'male'))).toThrow(/two parents/);
  });

  it('add sibling without parents creates placeholder parents; elder/younger sets the terms', () => {
    let { s, me } = familyWithSelf();
    const b = addSiblingOp(ctxFor(s), me, person('Ajay', 'Kulkarni', 'male'), 'elder');
    s = commit(s, b.op);
    const z = addSiblingOp(ctxFor(s), me, person('Anita', 'Kulkarni', 'female'), 'younger');
    s = commit(s, z.op);
    const parents = birthLinksOf(s, me).map((l) => s.persons[l.parentId]);
    expect(parents).toHaveLength(2);
    expect(parents.every((p) => p?.placeholder)).toBe(true);
    expect(birthLinksOf(s, b.personId).map((l) => l.parentId).sort()).toEqual(birthLinksOf(s, me).map((l) => l.parentId).sort());
    const kin = createKinship(s, me, 'india/mr', OWNER);
    expect(kin(b.personId)?.label).toBe('दादा');
    expect(kin(z.personId)?.label).toBe('धाकटी बहीण');
    expect(createKinship(s, me, 'india/hi', OWNER)(b.personId)?.label).toBe('भैया');
    expect(createGraph(s).siblingsOf(me).map((x) => x.relativeAge).sort()).toEqual(['elder', 'younger']);

    // "Add father" now fills the placeholder father in: the siblings share him.
    const f = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male'));
    s = commit(s, f.op);
    expect(s.persons[f.personId]?.placeholder).toBeUndefined();
    expect(birthLinksOf(s, b.personId).some((l) => l.parentId === f.personId)).toBe(true);
    expect(createKinship(s, b.personId, 'india/en-IN', OWNER)(f.personId)?.label).toBe('father');
    expect(createNamer(s, 'india/en-IN')(f.personId)).toBe('Ravi Kulkarni');
  });

  it('add sibling with known parents links the same parents and union', () => {
    let { s, me } = familyWithSelf();
    s = commit(s, addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male')).op);
    s = commit(s, addParentOp(ctxFor(s), me, person('Meera', 'Kulkarni', 'female')).op);
    const sib = addSiblingOp(ctxFor(s), me, person('Kiran', 'Kulkarni', 'male'), 'younger');
    s = commit(s, sib.op);
    const mine = birthLinksOf(s, me);
    const theirs = birthLinksOf(s, sib.personId);
    expect(theirs.map((l) => [l.parentId, l.unionId]).sort()).toEqual(mine.map((l) => [l.parentId, l.unionId]).sort());
    expect(createKinship(s, me, 'india/en-IN', OWNER)(sib.personId)?.label).toBe('younger brother');
  });

  it('add spouse and children; the spouse can become the other parent of existing children', () => {
    let { s, me } = familyWithSelf();
    const son = addChildOp(ctxFor(s), me, person('Rohan', 'Kulkarni', 'male', { birth: { year: 2015 } }));
    s = commit(s, son.op);
    expect(singleParentChildren(s, me)).toEqual([son.personId]);
    const sp = addSpouseOp(ctxFor(s), me, person('Vikram', 'Kulkarni', 'male'), [son.personId]);
    s = commit(s, sp.op);
    expect(birthLinksOf(s, son.personId)).toHaveLength(2);
    const d = addChildOp(ctxFor(s), me, person('Diya', 'Kulkarni', 'female'), sp.personId);
    s = commit(s, d.op);
    const dl = birthLinksOf(s, d.personId);
    expect(dl).toHaveLength(2);
    expect(new Set(dl.map((l) => l.unionId)).size).toBe(1);
    const kin = createKinship(s, me, 'india/en-IN', OWNER);
    expect(kin(sp.personId)?.label).toBe('husband');
    expect(kin(son.personId)?.label).toBe('son');
    expect(kin(d.personId)?.label).toBe('daughter');
  });

  it('editors may add relatives directly; contributors make suggestions', () => {
    let { s, me } = familyWithSelf();
    const byEditor = addParentOp(ctxFor(s, EDITOR), me, person('Ravi', 'Kulkarni', 'male'));
    s = commit(s, byEditor.op, EDITOR);
    expect(s.persons[byEditor.personId]?.createdBy).toBe(EDITOR);
    const byContrib = addSiblingOp(ctxFor(s, CONTRIB), me, person('Kiran', 'Kulkarni', 'male'));
    expect(authorize(s, CONTRIB, byContrib.op, TODAY)).toEqual({ kind: 'suggest' });
  });
});

describe('editing', () => {
  it('round-trips the form and changes only what changed', () => {
    let { s, me } = familyWithSelf();
    const input = personInputOf(s, me);
    expect(input).toMatchObject({ given: 'Asha', surname: 'Kulkarni', sex: 'female', birth: { year: 1990 } });
    expect(editPersonOp(ctxFor(s), me, input)).toBeNull();
    const op = editPersonOp(ctxFor(s), me, { ...input, surname: 'Deshpande', birth: { year: 1990, month: 5, day: 12 }, otherGiven: 'आशा' });
    expect(op).not.toBeNull();
    s = commit(s, op!);
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Asha Deshpande');
    expect(personInputOf(s, me)).toMatchObject({ surname: 'Deshpande', otherGiven: 'आशा', birth: { year: 1990, month: 5, day: 12 } });
  });

  /** Anant, married, son of Govind: his nickname was once filed as a married surname. */
  function nicknameAsSurname() {
    let { s, me } = familyWithSelf();
    const dad = addParentOp(ctxFor(s), me, person('Anant', 'Joshi', 'male'));
    s = commit(s, dad.op);
    const id = dad.personId;
    s = commit(s, addParentOp(ctxFor(s), id, person('Govind', 'Joshi', 'male')).op);
    s = commit(s, addSpouseOp(ctxFor(s), id, person('Kamala', 'Joshi', 'female')).op);
    s = commit(s, { type: 'entity.put', entity: 'name', value: { id: 'wrong', personId: id, kind: 'married', script: 'Latn', primary: false, parts: [{ type: 'given', value: 'Anant' }, { type: 'surname', value: 'Nana' }] } });
    return { s, id };
  }

  it('shows a man under his own name, and a wrong second name can be removed and kept as a nickname', () => {
    let { s, id } = nicknameAsSurname();
    for (const v of ['india/mr', 'india/hi', 'india/en-IN']) expect(createNamer(s, v)(id)).not.toMatch(/Nana|नाना/);
    const input = personInputOf(s, id, shownNameOf(s, id, 'india/mr'));
    expect(input).toMatchObject({ given: 'Anant', surname: 'Joshi', middle: '', nickname: '', others: [{ nameId: 'wrong', kind: 'married', surname: 'Nana' }] });
    expect(computedMiddleOf(s, id, 'india/mr', input.nameId ?? null)).toBe('Govind');
    expect(editPersonOp(ctxFor(s), id, input)).toBeNull();
    s = commit(s, editPersonOp(ctxFor(s), id, { ...input, nickname: 'Nana', others: [], removedNames: ['wrong'] })!);
    expect(s.names.wrong?.deletedAt).toBe(NOW);
    expect(personInputOf(s, id)).toMatchObject({ surname: 'Joshi', nickname: 'Nana', others: [] });
  });

  it('opens on the name the tree shows, so correcting a married name changes the tree', () => {
    let { s, me } = familyWithSelf();
    s = commit(s, { type: 'entity.put', entity: 'name', value: { id: 'wed', personId: me, kind: 'married', script: 'Latn', primary: false, parts: [{ type: 'honorific', value: 'Dr.' }, { type: 'given', value: 'Asha' }, { type: 'surname', value: 'Ptil' }] } });
    const input = personInputOf(s, me, shownNameOf(s, me, 'india/en-IN'));
    expect(input).toMatchObject({ nameId: 'wed', surname: 'Ptil', maiden: { surname: 'Kulkarni' }, others: [] });
    s = commit(s, editPersonOp(ctxFor(s), me, { ...input, surname: 'Patil', middle: 'Vikram' })!);
    expect(s.names.wed?.parts).toEqual([
      { type: 'honorific', value: 'Dr.' },
      { type: 'given', value: 'Asha' },
      { type: 'husband-name', value: 'Vikram' },
      { type: 'surname', value: 'Patil' },
    ]);
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Dr. Asha Vikram Patil');

    // The birth name goes; the married one becomes the main name. Then a new other name is added.
    const birthId = input.maiden?.nameId as string;
    s = commit(s, editPersonOp(ctxFor(s), me, { ...personInputOf(s, me, 'wed'), others: [{ kind: 'alias', given: 'Ashu', middle: '', surname: '', nickname: '' }], maiden: { nameId: birthId, given: '', middle: '', surname: '' } })!);
    expect(s.names.wed?.primary).toBe(true);
    expect(personInputOf(s, me)).toMatchObject({ nameId: 'wed', others: [{ kind: 'alias', given: 'Ashu' }] });
    expect(() => editPersonOp(ctxFor(s), me, { ...input, nameId: birthId })).toThrow(/changed by someone else/);
  });

  it('keeps a woman’s name before marriage beside the one the tree shows', () => {
    let { s, me } = familyWithSelf();
    const dad = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male'));
    s = commit(s, dad.op);
    // A new wife, with her earlier surname only: her first name stayed.
    const wife = addSpouseOp(ctxFor(s), dad.personId, person('Meera', 'Kulkarni', 'female', { otherGiven: 'मीरा', maiden: { given: '', middle: 'Vinayak', surname: 'Joshi' } }));
    s = commit(s, wife.op);
    const id = wife.personId;
    for (const v of ['india/en-IN', 'india/mr']) expect(shownNameOf(s, id, v)).toBe(Object.values(s.names).find((n) => n.personId === id && n.kind === 'married' && (n.variantOf !== undefined) === (v === 'india/mr'))?.id);
    expect(createNamer(s, 'india/en-IN')(id)).toBe('Meera Kulkarni');
    expect(createNamer(s, 'india/mr')(id)).toMatch(/^मीरा रव/);
    expect(createSearch(s, 'india/en-IN')('Joshi')).toContain(id);
    const shown = () => personInputOf(s, id, shownNameOf(s, id, 'india/en-IN'));
    expect(shown()).toMatchObject({ surname: 'Kulkarni', others: [], maiden: { given: 'Meera', middle: 'Vinayak', surname: 'Joshi' } });
    expect(editPersonOp(ctxFor(s), id, shown())).toBeNull();
    s = commit(s, editPersonOp(ctxFor(s), id, { ...shown(), maiden: { ...shown().maiden!, given: 'Usha' } })!);
    expect(shown()).toMatchObject({ given: 'Meera', maiden: { given: 'Usha', surname: 'Joshi' } });
    s = commit(s, editPersonOp(ctxFor(s), id, { ...shown(), maiden: { nameId: shown().maiden?.nameId, given: '', middle: '', surname: '' } } as PersonInput)!);
    expect(shown()).toMatchObject({ given: 'Meera', surname: 'Kulkarni', maiden: { surname: '' } });
    expect(createNamer(s, 'india/en-IN')(id)).toBe('Meera Kulkarni');
  });

  it('adding it later turns the name she has now into her married one, with its other spelling', () => {
    let { s, me } = familyWithSelf();
    s = commit(s, editPersonOp(ctxFor(s), me, { ...personInputOf(s, me), middle: 'Suresh', otherGiven: 'आशा' })!);
    const same = personInputOf(s, me);
    expect(editPersonOp(ctxFor(s), me, { ...same, maiden: { given: '', middle: 'Suresh', surname: 'Kulkarni' } })).toBeNull();
    s = commit(s, editPersonOp(ctxFor(s), me, { ...same, maiden: { given: '', middle: '', surname: 'Joshi' } })!);
    const mine = Object.values(s.names).filter((n) => n.personId === me && n.deletedAt === undefined);
    expect(mine.map((n) => `${n.kind} ${n.parts.map((p) => `${p.type}:${p.value}`).join(' ')}`).sort()).toEqual(['birth given:Asha surname:Joshi', 'married given:Asha husband-name:Suresh surname:Kulkarni', 'married given:आशा']);
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Asha Suresh Kulkarni');
    // Nothing of it for a man.
    const dad = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male', { maiden: { given: '', middle: '', surname: 'Joshi' } }));
    s = commit(s, dad.op);
    expect(Object.values(s.names).filter((n) => n.personId === dad.personId)).toHaveLength(1);
    expect(personInputOf(s, dad.personId).maiden).toBeNull();
  });

  it('a typed middle name shows in every language', () => {
    let { s, me } = familyWithSelf();
    s = commit(s, editPersonOp(ctxFor(s), me, { ...personInputOf(s, me), middle: 'Ravindra' })!);
    expect(createNamer(s, 'india/en-IN')(me)).toBe('Asha Ravindra Kulkarni');
    expect(createNamer(s, 'india/mr')(me)).toContain('Ravindra');
  });

  it('marks someone deceased with a death year, and clears a birth date', () => {
    let { s, me } = familyWithSelf();
    const f = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male', { birth: { year: 1950 } }));
    s = commit(s, f.op);
    const op = editPersonOp(ctxFor(s), f.personId, { ...personInputOf(s, f.personId), living: 'deceased', death: { year: 2020 }, birth: {} });
    s = commit(s, op!);
    expect(s.persons[f.personId]?.living).toBe('deceased');
    const events = Object.values(s.events).filter((e) => e.personId === f.personId && e.deletedAt === undefined);
    expect(events.map((e) => e.type)).toEqual(['death']);
  });

  it('deletes a person and their links', () => {
    let { s, me } = familyWithSelf();
    const f = addParentOp(ctxFor(s), me, person('Ravi', 'Kulkarni', 'male'));
    s = commit(s, f.op);
    s = commit(s, deletePersonOp(f.personId));
    expect(s.persons[f.personId]?.deletedAt).toBe(NOW);
    expect(birthLinksOf(s, me)).toEqual([]);
  });
});

describe('summaries', () => {
  it('describes a suggestion in words', () => {
    const { s, me } = familyWithSelf();
    const r = addParentOp(ctxFor(s, CONTRIB), me, person('Ravi', 'Kulkarni', 'male'));
    const lines = summarizeOps([r.op], s, createNamer(s, 'india/en-IN'));
    expect(lines).toEqual(['Add Ravi Kulkarni', 'Ravi Kulkarni is a parent of Asha Kulkarni']);
  });
});

describe('the imported order of brothers and sisters', () => {
  const fam = () => new Fam().family('u', 'PA', 'MA', [['c', 'male'], ['b', 'female'], ['a', 'male']]).state;
  const groups = ['PA', 'MA'].map((parentId) => ({ parentId, childIds: ['c', 'gone', 'a', 'b'] }));
  const kids = (s: TreeState) => createGraph(s).childrenOf('PA').map((x) => x.personId);

  it('is applied as one change and then has nothing left to do', () => {
    const s = fam();
    expect(kids(s)).toEqual(['a', 'b', 'c']);
    const op = importOrderOp(s, groups)!;
    expect(op).toMatchObject({ type: 'batch', ops: [{ type: 'siblings.reorder', parentId: 'PA', childIds: ['c', 'a', 'b'] }, { parentId: 'MA' }] });
    const next = applyOp(s, op, { actor: 'u-owner', now: NOW }).state;
    expect(kids(next)).toEqual(['c', 'a', 'b']);
    expect(importOrderOp(next, groups)).toBeNull();
    expect(importOrderOp(s, [])).toBeNull();
  });
});

describe('changing the order of brothers and sisters', () => {
  const kids = (s: TreeState, p: string) => createGraph(s).childrenOf(p).map((x) => x.personId);
  const at = (state: TreeState, op: OpBody | null) => applyOp(state, op!, { actor: 'u-owner', now: NOW });

  it('orders them under both parents, and undo brings the old order back', () => {
    const s = new Fam().family('u', 'PA', 'MA', [['a', 'male'], ['b', 'female'], ['c', 'male']]).state;
    const f = familyOf(s, 'b')!;
    expect(f).toMatchObject({ parentIds: ['MA', 'PA'], childIds: ['a', 'b', 'c'], generation: 1 });
    expect(siblingOrderOp(s, f, ['a', 'b', 'c'])).toBeNull();
    const r = at(s, siblingOrderOp(s, f, ['c', 'a', 'b']));
    expect([kids(r.state, 'PA'), kids(r.state, 'MA'), familyOf(r.state, 'a')!.childIds]).toEqual([['c', 'a', 'b'], ['c', 'a', 'b'], ['c', 'a', 'b']]);
    expect(kids(r.inverse.reduce((x, b) => applyOp(x, b, { actor: 'u-owner', now: NOW }).state, r.state), 'PA')).toEqual(['a', 'b', 'c']);
    // Placed by hand, dates or not; someone gone meanwhile is left out.
    expect(kids(at(s, siblingOrderOp(s, f, ['b', 'gone', 'c', 'a'])).state, 'PA')).toEqual(['b', 'c', 'a']);
  });

  it('keeps the children of another marriage apart, in their own order and place', () => {
    const s = new Fam().family('u', 'PA', 'MA', [['a', 'male'], ['b', 'female']]).family('v', 'PA', 'STEP', [['x', 'male'], ['y', 'female']]).state;
    const first = at(s, siblingOrderOp(s, familyOf(s, 'x')!, ['y', 'x'])).state;
    expect(kids(first, 'STEP')).toEqual(['y', 'x']);
    expect(siblingFamilies(first).map((f) => f.childIds)).toEqual([['a', 'b'], ['y', 'x']]);
    const both = at(first, siblingOrderOp(first, familyOf(first, 'a')!, ['b', 'a'])).state;
    expect(siblingFamilies(both).map((f) => f.childIds)).toEqual([['b', 'a'], ['y', 'x']]);
  });

  it('lists families of every generation from the oldest, and nobody without brothers or sisters', () => {
    const s = new Fam().family('u2', 'b', 'W', [['k1', 'male'], ['k2', 'male']]).family('u1', 'PA', 'MA', [['a', 'male'], ['b', 'male']]).family('u3', 'a', 'V', [['only', 'male']]).state;
    expect(siblingFamilies(s).map((f) => [f.generation, f.childIds])).toEqual([[1, ['a', 'b']], [2, ['k1', 'k2']]]);
    expect(familyOf(s, 'only')).toBeNull();
  });
});

describe('album previews', () => {
  it.each([
    ['https://drive.google.com/drive/folders/Ab_c-1?usp=share_link', 'https://drive.google.com/embeddedfolderview?id=Ab_c-1#grid'],
    ['https://drive.google.com/drive/u/0/folders/Ab1?resourcekey=0-x', 'https://drive.google.com/embeddedfolderview?id=Ab1&resourcekey=0-x#grid'],
    ['https://drive.google.com/file/d/Ab1/view?usp=share_link', 'https://drive.google.com/file/d/Ab1/preview'],
    ['https://photos.app.goo.gl/abc', null],
    ['https://docs.google.com/document/d/Ab1/edit', null],
    ['http://drive.google.com/drive/folders/Ab1', null],
    ['https://drive.google.com.example.com/drive/folders/Ab1', null],
    ['https://drive.google.com/drive/folders/a%22b', null],
    ['nonsense', null],
  ])('%s', (href, want) => expect(embedUrlOf(href)).toBe(want));
});

describe('photo albums below the tree', () => {
  it('lists the Google links of the tree’s own notes by title, and no other links', () => {
    const { state } = new Fam().person('P');
    const note = (id: string, body: string, extra: object = {}) => {
      state.notes[id] = { id, body, authorUserId: 'u-owner', createdAt: NOW, ...extra };
    };
    note('1', 'Photo album\nWedding 10\nhttps://drive.google.com/drive/folders/x10');
    note('2', 'Photo album\nWedding 2\nhttps://drive.google.com/drive/folders/x2');
    note('3', 'https://photos.app.goo.gl/abc');
    note('4', 'See https://example.com/drive.google.com and javascript:alert(1)');
    note('5', 'Photo album\nOf one person\nhttps://drive.google.com/x', { personId: 'P' });
    note('6', 'Photo album\nDeleted\nhttps://drive.google.com/y', { deletedAt: NOW });
    note('7', 'https://drive.google.com.example.com/z');
    expect(albumsOf(state).map((a) => [a.title, a.href])).toEqual([
      ['Wedding 2', 'https://drive.google.com/drive/folders/x2'],
      ['Wedding 10', 'https://drive.google.com/drive/folders/x10'],
      ['', 'https://photos.app.goo.gl/abc'],
    ]);
  });
});
