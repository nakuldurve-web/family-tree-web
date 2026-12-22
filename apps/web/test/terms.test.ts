/** Correcting "What do I call them?": who a word is for, elder and younger, and going back. Fictional people only. */
import { describe, expect, it } from 'vitest';
import { applyOp, authorize, emptyTree, projectState, validateState, type OpBody, type Role, type TreeState } from '@ft/core';
import { ClientOpBodySchema } from '@ft/api-contract';
import { createCalls, createKinship } from '../src/domain/culture';
import { summarizeOps } from '../src/domain/summary';
import { describeKey, ownWords, removeOwnWordOp, resetTermOp, saveOwnWordOp, saveTermOp, suggestedTerm, termTarget, type TermScope } from '../src/domain/terms';

const OWNER = 'u-owner';
const ASHA = 'u-asha';
const NOW = Date.UTC(2026, 11, 1);
const DAY = { year: 2026, month: 12, day: 1 };
const MR = 'india/mr';
const HI = 'india/hi';

/** me → father → grandfather, his elder and younger sisters with a son each, and the father's elder and younger brothers. */
function tree(role: Role = 'viewer'): TreeState {
  let s = emptyTree({ name: 'Fictional' }, OWNER, NOW, 'Owner');
  s.members = { ...s.members, [ASHA]: { ...s.members[OWNER]!, userId: ASHA, role, displayName: 'Asha' } };
  const put = (b: OpBody) => (s = applyOp(s, b, { actor: OWNER, now: NOW }).state);
  const add = (id: string, sex: 'male' | 'female', parent?: string, order?: number) => {
    put({ type: 'entity.put', entity: 'person', value: { id, sex, living: 'living', createdBy: OWNER, createdAt: NOW } });
    if (parent) put({ type: 'entity.put', entity: 'parentLink', value: { id: `l-${id}`, parentId: parent, childId: id, kind: 'birth', ...(order !== undefined ? { siblingRank: order } : {}) } });
  };
  add('gg', 'male');
  add('elderSister', 'female', 'gg', 1);
  add('gf', 'male', 'gg', 2);
  add('youngerSister', 'female', 'gg', 3);
  add('elderSon', 'male', 'elderSister');
  add('youngerSon', 'male', 'youngerSister');
  add('elderUncle', 'male', 'gf', 1);
  add('dad', 'male', 'gf', 2);
  add('youngerUncle', 'male', 'gf', 3);
  add('me', 'female', 'dad');
  return s;
}

const kin = (s: TreeState, user: string, who: string, v = MR) => createKinship(s, 'me', v, user)(who)!;

function save(s: TreeState, user: string, role: Role, who: string, scope: TermScope, word: string, v = MR): { s: TreeState; op: OpBody | null } {
  let n = 0;
  const op = saveTermOp({ state: s, userId: user, now: NOW, newId: () => `o-${user}-${Object.keys(s.termOverrides).length}-${n++}` }, role, kin(s, user, who, v), v, scope, word);
  if (!op) return { s, op };
  const parsed = ClientOpBodySchema.safeParse(op);
  expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  const after = applyOp(s, op, { actor: user, now: NOW }).state;
  expect(validateState(after).filter((i) => i.message.includes('verride'))).toEqual([]);
  return { s: after, op };
}

describe('the wording of a relationship without a word', () => {
  it('says grandfather, not father’s father', () => {
    const s = tree();
    expect(kin(s, OWNER, 'elderSon', 'india/en-IN').label).toBe("grandfather's elder sister's son");
    expect(kin(s, OWNER, 'elderSon').description).toBe('आजोबांच्या मोठ्या बहिणीचा मुलगा');
  });
});

describe('correcting a word', () => {
  it('for the whole tree: names everyone related the same way, elder or younger, for every member', () => {
    const before = tree();
    const suggested = kin(before, OWNER, 'elderSon').label;
    const { s } = save(before, OWNER, 'owner', 'elderSon', 'family', '  आते   काका ');
    for (const user of [OWNER, ASHA]) for (const who of ['elderSon', 'youngerSon']) expect(kin(s, user, who)).toMatchObject({ label: 'आते काका', source: 'override-family' });
    expect(suggestedTerm(kin(s, OWNER, 'elderSon'), MR)).toBe(suggested);
    // Other relationships and other languages keep theirs.
    expect(kin(s, OWNER, 'dad').source).toBe('rule');
    expect(kin(s, OWNER, 'elderSon', HI).source).not.toBe('override-family');
  });

  it('keeps elder and younger apart where the language does', () => {
    const before = tree();
    expect(termTarget(kin(before, OWNER, 'elderUncle', HI).path!, HI).key).toBe('F.eB');
    const { s } = save(before, OWNER, 'owner', 'elderUncle', 'family', 'बड़े पापा', HI);
    expect(kin(s, OWNER, 'elderUncle', HI).label).toBe('बड़े पापा');
    expect(kin(s, OWNER, 'youngerUncle', HI).label).toBe('चाचा');
  });

  it('for oneself: nobody else sees or gets it, and it goes before the family’s', () => {
    let s = save(tree(), OWNER, 'owner', 'dad', 'family', 'अण्णा').s;
    s = save(s, ASHA, 'viewer', 'dad', 'me', 'दादा').s;
    expect(kin(s, ASHA, 'dad')).toMatchObject({ label: 'दादा', source: 'override-user' });
    expect(kin(s, OWNER, 'dad')).toMatchObject({ label: 'अण्णा', source: 'override-family' });
    expect(Object.values(projectState(s, OWNER, DAY).termOverrides).map((o) => o.term)).toEqual(['अण्णा']);
  });

  it('changes the same record the second time, and does nothing for the word already used', () => {
    const first = save(tree(), OWNER, 'owner', 'elderSon', 'family', 'एक');
    expect(save(first.s, OWNER, 'owner', 'youngerSon', 'family', 'एक').op).toBeNull();
    const second = save(first.s, OWNER, 'owner', 'youngerSon', 'family', 'दोन');
    expect(second.op).toMatchObject({ type: 'entity.patch' });
    expect(Object.values(second.s.termOverrides)).toHaveLength(1);
    expect(save(tree(), OWNER, 'owner', 'dad', 'family', kin(tree(), OWNER, 'dad').label).op).toBeNull();
    expect(save(tree(), OWNER, 'owner', 'dad', 'family', '   ').op).toBeNull();
  });

  it('a word shared with everyone replaces one’s own, even when it is the same word', () => {
    const mine = save(tree(), OWNER, 'owner', 'dad', 'me', 'अण्णा').s;
    const { s } = save(mine, OWNER, 'owner', 'dad', 'family', 'अण्णा');
    expect(kin(s, OWNER, 'dad')).toMatchObject({ label: 'अण्णा', source: 'override-family' });
    expect(kin(s, ASHA, 'dad').label).toBe('अण्णा');
  });

  it('going back: one’s own first, then the family’s, then the suggestion', () => {
    const plain = kin(tree(), OWNER, 'elderSon').label;
    let s = save(tree(), OWNER, 'owner', 'elderSon', 'family', 'एक').s;
    s = save(s, OWNER, 'owner', 'youngerSon', 'me', 'दोन').s;
    for (const next of ['एक', plain]) {
      s = applyOp(s, resetTermOp(s, OWNER, kin(s, OWNER, 'elderSon'), MR)!, { actor: OWNER, now: NOW }).state;
      expect(kin(s, OWNER, 'elderSon').label).toBe(next);
    }
    expect(resetTermOp(s, OWNER, kin(s, OWNER, 'elderSon'), MR)).toBeNull();
  });

  it('goes back from a record written another way (elder only, or the bare language id)', () => {
    for (const value of [
      { id: 'x', scope: 'family' as const, path: 'F.F.eZ.S', variant: MR, term: 'एक' },
      { id: 'x', scope: 'family' as const, path: 'F.F.Z.S', variant: 'mr', term: 'एक' },
    ]) {
      const s = applyOp(tree(), { type: 'entity.put', entity: 'termOverride', value }, { actor: OWNER, now: NOW }).state;
      const r = kin(s, OWNER, 'elderSon');
      expect(r.label).toBe('एक');
      expect(resetTermOp(s, OWNER, r, MR)).toMatchObject({ type: 'entity.delete', id: 'x' });
      expect(saveTermOp({ state: s, userId: OWNER, now: NOW }, 'owner', r, MR, 'family', 'दोन')).toMatchObject({ type: 'entity.patch', id: 'x' });
    }
  });
});

describe('what I call one person', () => {
  const own = (s: TreeState, user: string, who: string, word: string, v = MR) => {
    const op = saveOwnWordOp({ state: s, userId: user, now: NOW, newId: () => `w-${user}-${who}` }, who, v, word);
    if (!op) return s;
    expect(ClientOpBodySchema.safeParse(op).success).toBe(true);
    expect(authorize(s, user, op, DAY).kind).toBe('allow');
    return applyOp(s, op, { actor: user, now: NOW }).state;
  };

  it('is only for that person and only for me; the word for the relationship stays as it was', () => {
    const plain = tree();
    const s = own(plain, ASHA, 'elderSon', '  मधु   काका ');
    expect(createCalls(s, 'me', MR, ASHA)('elderSon')).toBe('मधु काका');
    expect(kin(s, ASHA, 'elderSon')).toEqual(kin(plain, ASHA, 'elderSon'));
    for (const [user, who] of [[ASHA, 'youngerSon'], [OWNER, 'elderSon']] as const) expect(createCalls(s, 'me', MR, user)(who)).toBe(kin(plain, user, who).label);
    expect(projectState(s, OWNER, DAY).termOverrides).toEqual({});
    // In every language, and also with no place of one's own in the tree.
    expect(createCalls(s, 'me', HI, ASHA)('elderSon')).toBe('मधु काका');
    expect([createCalls(s, null, MR, ASHA)('elderSon'), createCalls(s, null, MR, ASHA)('dad')]).toEqual(['मधु काका', '']);
  });

  it('goes with the word for the relationship, which can be corrected without touching it', () => {
    let s = own(tree(), OWNER, 'dad', 'पप्पा');
    s = save(s, OWNER, 'owner', 'dad', 'family', 'अण्णा').s;
    s = save(s, OWNER, 'owner', 'dad', 'me', 'दादा').s;
    s = save(s, OWNER, 'owner', 'dad', 'family', 'अण्णा').s;
    expect([createCalls(s, 'me', MR, OWNER)('dad'), kin(s, OWNER, 'dad').label, createCalls(s, 'me', MR, ASHA)('dad')]).toEqual(['पप्पा', 'अण्णा', 'अण्णा']);
  });

  it('is changed in place and taken away', () => {
    const s = own(own(tree(), ASHA, 'dad', 'एक'), ASHA, 'dad', 'दोन', HI);
    expect([...ownWords(s, ASHA).values()]).toMatchObject([{ personId: 'dad', term: 'दोन' }]);
    expect(saveOwnWordOp({ state: s, userId: ASHA, now: NOW }, 'dad', MR, 'दोन')).toBeNull();
    expect(saveOwnWordOp({ state: s, userId: ASHA, now: NOW }, 'dad', MR, '  ')).toBeNull();
    const back = applyOp(s, removeOwnWordOp(s, ASHA, 'dad')!, { actor: ASHA, now: NOW }).state;
    expect(ownWords(back, ASHA).size).toBe(0);
    expect(removeOwnWordOp(back, ASHA, 'dad')).toBeNull();
  });
});

describe('who may', () => {
  it.each([
    ['viewer', 'me', 'allow'],
    ['viewer', 'family', 'deny'],
    ['contributor', 'me', 'allow'],
    ['contributor', 'family', 'suggest'],
    ['editor', 'family', 'allow'],
  ] as const)('%s, for %s: %s', (role, scope, want) => {
    const s = tree(role);
    const op = saveTermOp({ state: s, userId: ASHA, now: NOW }, role, kin(s, ASHA, 'dad'), MR, scope, 'अण्णा')!;
    expect(authorize(s, ASHA, op, DAY).kind).toBe(want);
  });

  it('the review list says the word and the relationship', () => {
    const s = tree();
    const op = saveTermOp({ state: s, userId: ASHA, now: NOW }, 'contributor', kin(s, ASHA, 'elderSon'), MR, 'family', 'आते काका')!;
    expect(summarizeOps([op], s, () => '')).toEqual(["Use the word “आते काका” for grandfather's sister's son"]);
    expect(describeKey('nonsense', MR)).toBeNull();
  });
});
