/** "Tidy up": detection of import gaps and the ops that fill them. Fictional people only. */
import { describe, expect, it } from 'vitest';
import { applyOp, applyOps, authorize, emptyTree, projectState, validateState, type Id, type NamePart, type OpBody, type Role, type TreeState } from '@ft/core';
import { ClientOpSchema } from '@ft/api-contract';
import { importLegacy } from '@ft/import-export/portable';
import {
  BULK_CHUNK,
  birthOp,
  birthProblem,
  canApply,
  canTidy,
  deceasedOp,
  findPlace,
  findTidyItems,
  formatProposed,
  isPlaceLike,
  livesInAllOps,
  livesInOp,
  livingOp,
  nameFixOp,
  openItems,
  placeNameOf,
  readMarks,
  sexOp,
  splitBrackets,
  tidyCount,
  tidyCounts,
  TIDY_SECTIONS,
  unionStatusOp,
  writeMarks,
  type NameItem,
  type TidyList,
} from '../src/domain/tidy';
import type { OpCtx } from '../src/domain/ops';

const OWNER = 'u-owner';
const ADMIN = 'u-admin';
const EDITOR = 'u-editor';
const CONTRIB = 'u-contrib';
const VIEWER = 'u-viewer';
const NOW = Date.UTC(2026, 11, 1);
const TODAY = { year: 2026, month: 12, day: 1 };

let seq = 0;
const ctxFor = (state: TreeState, userId = OWNER): OpCtx => ({ state, userId, now: NOW, newId: () => `t-${++seq}` });

/** A tree built record by record (as an import leaves it: sex and living unknown, unions current). */
class Tree {
  state: TreeState = emptyTree({ name: 'Fictional Deshmukh family', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW, 'Owner');
  private n = 0;

  constructor() {
    for (const [userId, role] of [
      [ADMIN, 'admin'],
      [EDITOR, 'editor'],
      [CONTRIB, 'contributor'],
      [VIEWER, 'viewer'],
    ] as Array<[string, Role]>) {
      this.state.members[userId] = { userId, role, joinedAt: NOW };
    }
  }

  person(id: Id, parts: NamePart[] | string, opts: { sex?: 'male' | 'female' | 'unknown'; living?: 'living' | 'deceased' | 'unknown'; kind?: 'birth' | 'married' | 'alias' } = {}): this {
    this.state.persons[id] = { id, sex: opts.sex ?? 'unknown', living: opts.living ?? 'unknown', createdBy: OWNER, createdAt: NOW + this.n++ };
    const p: NamePart[] =
      typeof parts === 'string'
        ? (() => {
            const w = parts.split(' ');
            return w.length === 1 ? [{ type: 'given', value: w[0] as string }] : [{ type: 'given', value: w[0] as string }, { type: 'surname', value: w[w.length - 1] as string }];
          })()
        : parts;
    this.state.names[`n-${id}`] = { id: `n-${id}`, personId: id, kind: opts.kind ?? 'birth', script: 'Latn', primary: true, parts: p };
    return this;
  }

  name(id: Id, personId: Id, parts: NamePart[], kind: 'birth' | 'married' | 'alias' = 'alias'): this {
    this.state.names[id] = { id, personId, kind, script: 'Latn', primary: false, parts };
    return this;
  }

  union(id: Id, a: Id, b: Id, status: 'current' | 'divorced' = 'current', kind: 'marriage' | 'engagement' = 'marriage'): this {
    this.state.unions[id] = { id, partners: [a, b], kind, status };
    return this;
  }

  child(child: Id, ...parents: Id[]): this {
    for (const p of parents) {
      const id = `l${this.n++}`;
      this.state.parentLinks[id] = { id, childId: child, parentId: p, kind: 'birth' };
    }
    return this;
  }

  note(id: Id, personId: Id | undefined, body: string, audience?: 'admins'): this {
    this.state.notes[id] = { id, body, authorUserId: OWNER, createdAt: NOW + this.n++, ...(personId ? { personId } : {}), ...(audience ? { audience } : {}) };
    return this;
  }

  birth(personId: Id, year: number): this {
    const id = `e${this.n++}`;
    this.state.events[id] = { id, personId, type: 'birth', date: { parts: { calendar: 'gregorian', year }, approx: { year } } };
    return this;
  }

  place(id: Id, name: string): this {
    this.state.places[id] = { id, name };
    return this;
  }

  check(): TreeState {
    expect(validateState(this.state)).toEqual([]);
    return this.state;
  }
}

const find = (state: TreeState, userId = OWNER): TidyList => findTidyItems(state, { userId, today: TODAY });

/** Records without tombstones: what a user sees. */
function liveView(s: TreeState) {
  const out: Record<string, unknown> = {};
  for (const k of ['persons', 'names', 'parentLinks', 'unions', 'events', 'places', 'notes', 'attributes'] as const) {
    out[k] = Object.fromEntries(
      Object.entries(s[k] as Record<string, { deletedAt?: number }>)
        .filter(([, r]) => r.deletedAt === undefined)
        .map(([id, r]) => [id, JSON.parse(JSON.stringify(r))]),
    );
  }
  return out;
}

/** Authorizes, checks the wire schema, applies, validates, then undoes with the inverse and compares. */
function applyAndUndo(state: TreeState, body: OpBody, actor = OWNER): TreeState {
  expect(authorize(state, actor, body, TODAY)).toEqual({ kind: 'allow' });
  const wire = ClientOpSchema.safeParse({ ...body, opId: crypto.randomUUID(), actor, hlc: '0000000000a:0000:w1' });
  expect(wire.success, wire.success ? '' : JSON.stringify(wire.error.issues)).toBe(true);
  const r = applyOp(state, body, { actor, now: NOW });
  expect(validateState(r.state)).toEqual([]);
  const back = applyOps(r.state, r.inverse, { actor, now: NOW + 1 });
  expect(validateState(back.state)).toEqual([]);
  expect(liveView(back.state)).toEqual(liveView(state));
  return r.state;
}

// ───────────── brackets ─────────────

describe('splitBrackets', () => {
  it.each([
    ['Kamala Joshi (Kulkarni)', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala (Kulkarni) Joshi', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi [Kulkarni]', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi <Kulkarni>', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi（Kulkarni）', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi(Kulkarni)', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala   Joshi  (  Kamala Vinayak   Kulkarni )', 'Kamala Joshi', ['Kamala Vinayak Kulkarni']],
    ['Kamala (Tai) Joshi (Kulkarni)', 'Kamala Joshi', ['Tai', 'Kulkarni']],
    ['Kamala Joshi ((Kulkarni))', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi (Kulkarni', 'Kamala Joshi', ['Kulkarni']],
    ['Kamala Joshi Kulkarni)', 'Kamala Joshi Kulkarni', []],
    ['Kamala Joshi ()', 'Kamala Joshi', []],
    ['(Kulkarni)', '', ['Kulkarni']],
    ['कमला जोशी (कुलकर्णी)', 'कमला जोशी', ['कुलकर्णी']],
    ['Kamala Joshi', 'Kamala Joshi', []],
  ])('%s', (text, outside, inside) => {
    expect(splitBrackets(text)).toEqual({ outside, inside });
  });
});

// ───────────── place-like notes ─────────────

describe('isPlaceLike', () => {
  it.each(['Pune', 'Navi Mumbai', 'Pune, Maharashtra', 'पुणे', ' Kolhapur ', 'Sangli-Miraj', "Dombivli East", 'New Delhi India'])('accepts %j', (s) => {
    expect(isPlaceLike(s)).toBe(true);
  });
  it.each([
    ['a web address', 'https://example.com/album'],
    ['a bare host', 'www.example.com'],
    ['a domain', 'example.com'],
    ['www without dots', 'www example'],
    ['a phone number', '+91 98200 12345'],
    ['digits', '9820012345'],
    ['a PIN code', 'Pune 411001'],
    ['a year', 'Born 1950'],
    ['an email', 'asha@example.com'],
    ['a sentence', 'Lives in Pune.'],
    ['a question', 'Pune?'],
    ['a long sentence', 'He taught at a school in Pune for years'],
    ['five words', 'Near the old temple road'],
    ['two lines', 'Pune\nMumbai'],
    ['a colon', 'address: Pune'],
    ['brackets', 'Pune (Kothrud)'],
    ['a danda', 'पुणे।'],
    ['empty', '   '],
    ['too long', 'Abcdefghijklmnopqrstuvwxyz Abcdefghijklmnopq'],
  ])('refuses %s', (_why, s) => {
    expect(isPlaceLike(s)).toBe(false);
  });
  it('turns a note into a tidy place name', () => {
    expect(placeNameOf('  Navi   Mumbai, ')).toBe('Navi Mumbai');
  });
});

// ───────────── sections ─────────────

/**
 *   Govind (?) + Ganga (f)  → Vinayak (?), Shobha (?)
 *   Vinayak + Kamala "Kamala Joshi (Kulkarni)" (?) → Suresh (m)
 *   Ravi (?) alone, Pune note
 */
function family(): Tree {
  return new Tree()
    .person('govind', 'Govind Joshi')
    .person('ganga', 'Ganga Joshi', { sex: 'female' })
    .union('u1', 'govind', 'ganga')
    .person('vinayak', 'Vinayak Joshi')
    .person('shobha', 'Shobha Joshi')
    .child('vinayak', 'govind', 'ganga')
    .child('shobha', 'govind', 'ganga')
    .person('kamala', [
      { type: 'given', value: 'Kamala' },
      { type: 'surname', value: 'Joshi (Kulkarni)' },
    ])
    .union('u2', 'vinayak', 'kamala')
    .person('suresh', 'Suresh Joshi', { sex: 'male', living: 'living' })
    .child('suresh', 'vinayak', 'kamala')
    .person('ravi', 'Ravi Kulkarni')
    .note('note1', 'ravi', 'Pune');
}

describe('sex', () => {
  it('lists people whose sex is unknown, with family context and only a spouse hint', () => {
    const s = family().check();
    const sex = find(s).sex;
    // Oldest generation first (most descendants first), then the next; a married-in spouse counts with their partner.
    expect(sex.map((x) => x.personId)).toEqual(['govind', 'ravi', 'kamala', 'vinayak', 'shobha']);
    const govind = sex.find((x) => x.personId === 'govind');
    expect(govind).toMatchObject({ spouses: ['ganga'], children: ['shobha', 'vinayak'], parents: [], spouseSex: 'female' });
    // Vinayak's spouse is unknown too: no hint; a lone person gets none either (nothing from names).
    expect(sex.find((x) => x.personId === 'vinayak')?.spouseSex).toBeUndefined();
    expect(sex.find((x) => x.personId === 'ravi')).toEqual({ section: 'sex', key: 'sex:ravi', personId: 'ravi', parents: [], spouses: [], children: [] });
  });

  it('never applies the hint itself; a choice is one patch that undo reverses', () => {
    const s = family().check();
    const next = applyAndUndo(s, sexOp('govind', 'male'));
    expect(next.persons.govind?.sex).toBe('male');
    expect(find(next).sex.map((x) => x.personId)).not.toContain('govind');
    expect(s.persons.govind?.sex).toBe('unknown');
  });

  it('leaves out placeholders and people whose sex was chosen as other', () => {
    const t = family();
    t.state.persons.shobha = { ...(t.state.persons.shobha as TreeState['persons'][string]), sex: 'other' };
    t.state.persons.ph = { id: 'ph', sex: 'unknown', living: 'unknown', placeholder: true, createdBy: OWNER, createdAt: NOW };
    expect(find(t.check()).sex.map((x) => x.personId)).not.toEqual(expect.arrayContaining(['shobha', 'ph']));
  });
});

describe('names', () => {
  const item = (s: TreeState, nameId: Id): NameItem => {
    const it = find(s).names.find((x) => x.nameId === nameId);
    if (!it) throw new Error(`no item for ${nameId}`);
    return it;
  };

  it('splits a bracketed surname into married and birth names', () => {
    const s = family().check();
    const it = item(s, 'n-kamala');
    expect(it).toMatchObject({ reason: 'brackets', text: 'Kamala Joshi (Kulkarni)' });
    const [split, nick] = it.proposals;
    expect(split?.id).toBe('split');
    // Joshi is her husband's surname: married; Kulkarni her birth name.
    expect(split?.names.map((n) => [n.kind, formatProposed(n)])).toEqual([
      ['married', 'Kamala Joshi'],
      ['birth', 'Kamala Kulkarni'],
    ]);
    expect(nick?.id).toBe('nickname');
    const op = nameFixOp(ctxFor(s), it, split?.names ?? []);
    const next = applyAndUndo(s, op as OpBody);
    expect(next.names['n-kamala']).toMatchObject({ kind: 'married', primary: true, parts: [{ type: 'given', value: 'Kamala' }, { type: 'surname', value: 'Joshi' }] });
    const added = Object.values(next.names).filter((n) => n.personId === 'kamala' && n.id !== 'n-kamala');
    expect(added).toEqual([expect.objectContaining({ kind: 'birth', primary: false, script: 'Latn', parts: [{ type: 'given', value: 'Kamala' }, { type: 'surname', value: 'Kulkarni' }] })]);
    expect(find(next).names.map((x) => x.nameId)).not.toContain('n-kamala');
  });

  it('a daughter of the family is listed under her birth name: the bracket is her married name', () => {
    const t = new Tree()
      .person('dad', 'Hari Joshi', { sex: 'male' })
      .person('asha', [
        { type: 'given', value: 'Asha' },
        { type: 'father-name', value: 'Hari' },
        { type: 'surname', value: 'Joshi' },
        { type: 'nickname', value: 'Patil' },
      ])
      .child('asha', 'dad')
      .person('anil', 'Anil Patil', { sex: 'male' })
      .union('u', 'asha', 'anil');
    const s = t.check();
    const it = item(s, 'n-asha');
    expect(it.reason).toBe('nickname');
    expect(it.proposals[0]?.id).toBe('split');
    expect(it.proposals[0]?.names.map((n) => [n.kind, formatProposed(n), n.middleType])).toEqual([
      ['birth', 'Asha Hari Joshi', 'father-name'],
      ['married', 'Asha Patil', 'husband-name'],
    ]);
  });

  it('a one-word nickname that is no surname in the tree is kept as a nickname by default', () => {
    const s = new Tree()
      .person('anant', [
        { type: 'given', value: 'Anant' },
        { type: 'surname', value: 'Joshi' },
        { type: 'nickname', value: 'Dada' },
      ])
      .check();
    const it = item(s, 'n-anant');
    expect(it.proposals.map((p) => p.id)).toEqual(['nickname', 'split']);
    // Keeping it changes nothing.
    expect(nameFixOp(ctxFor(s), it, it.proposals[0]?.names ?? [])).toBeNull();
    // Without a spouse the other surname is an alternative name.
    expect(it.proposals[1]?.names[1]?.kind).toBe('alias');
  });

  it('never proposes a married surname for a man, and does not ask about a plain nickname', () => {
    const tree = (nick: string) =>
      new Tree()
        .person('dad', 'Govind Joshi', { sex: 'male' })
        .person('anant', [{ type: 'given', value: 'Anant' }, { type: 'surname', value: 'Joshi' }, { type: 'nickname', value: nick }], { sex: 'male' })
        .child('anant', 'dad')
        .person('kamala', 'Kamala Joshi', { sex: 'female' })
        .person('x', 'Mohan Nana', { sex: 'male' })
        .union('u', 'anant', 'kamala')
        .check();
    expect(find(tree('Dada')).names).toEqual([]);
    // Someone else has the word as a surname: still a nickname first, and never "married".
    const it = item(tree('Nana'), 'n-anant');
    expect(it.proposals.map((p) => p.id)).toEqual(['nickname', 'split']);
    expect(it.proposals[1]?.names.map((n) => n.kind)).toEqual(['birth', 'alias']);
  });

  it('handles née, brackets in the given name, a whole name in brackets and honorifics', () => {
    const s = new Tree()
      .person('a', [
        { type: 'honorific', value: 'Smt.' },
        { type: 'given', value: 'Sunita' },
        { type: 'surname', value: 'Deshmukh (née Pawar)' },
      ])
      .person('b', [
        { type: 'given', value: 'Mohan (Bapu)' },
        { type: 'surname', value: 'Pawar' },
      ])
      .person('c', [{ type: 'given', value: 'Leela Deshmukh (Leela Madhav Gokhale)' }])
      .person('h', 'Madhav Deshmukh', { sex: 'male' })
      .union('u', 'a', 'h')
      .check();
    const a = item(s, 'n-a');
    expect(a.proposals[0]?.names.map((n) => [n.kind, formatProposed(n)])).toEqual([
      ['married', 'Sunita Deshmukh'],
      ['birth', 'Sunita Pawar'],
    ]);
    const next = applyAndUndo(s, nameFixOp(ctxFor(s), a, a.proposals[0]?.names ?? []) as OpBody);
    expect(next.names['n-a']?.parts[0]).toEqual({ type: 'honorific', value: 'Smt.' });

    const b = item(s, 'n-b');
    expect(b.proposals.map((p) => p.id)).toEqual(['one']);
    expect(b.proposals[0]?.names.map(formatProposed)).toEqual(['Mohan Pawar (Bapu)']);
    applyAndUndo(s, nameFixOp(ctxFor(s), b, b.proposals[0]?.names ?? []) as OpBody);

    const c = item(s, 'n-c');
    expect(c.proposals[0]?.names.map((n) => [n.kind, formatProposed(n)])).toEqual([
      ['birth', 'Leela Deshmukh'],
      ['alias', 'Leela Madhav Gokhale'],
    ]);
  });

  it('proposes a split for a middle name of several words', () => {
    const s = new Tree()
      .person('k', [
        { type: 'given', value: 'Kusum' },
        { type: 'father-name', value: 'Raghunath Bhave' },
        { type: 'surname', value: 'Kale' },
      ])
      .person('h', 'Shankar Kale', { sex: 'male' })
      .union('u', 'k', 'h')
      .check();
    const it = item(s, 'n-k');
    expect(it.reason).toBe('mis-split');
    expect(it.proposals.map((p) => p.id)).toEqual(['split', 'one']);
    expect(it.proposals[0]?.names.map((n) => [n.kind, formatProposed(n)])).toEqual([
      ['married', 'Kusum Raghunath Kale'],
      ['birth', 'Kusum Bhave'],
    ]);
    // An edited proposal: the user swaps which surname goes where.
    const edited = (it.proposals[0]?.names ?? []).map((n, i) => (i === 0 ? { ...n, kind: 'birth' as const, surname: 'Bhave', middleType: 'father-name' as const } : { ...n, kind: 'married' as const, surname: 'Kale' }));
    const next = applyAndUndo(s, nameFixOp(ctxFor(s), it, edited) as OpBody);
    expect(next.names['n-k']).toMatchObject({ kind: 'birth', parts: [{ type: 'given', value: 'Kusum' }, { type: 'father-name', value: 'Raghunath' }, { type: 'surname', value: 'Bhave' }] });
  });

  it('asks for the kind of an alternative name whose surname differs', () => {
    const s = new Tree()
      .person('m', 'Mira Gokhale')
      .name('alt', 'm', [
        { type: 'given', value: 'Mira' },
        { type: 'surname', value: 'Sathe' },
      ])
      .person('h', 'Arun Gokhale', { sex: 'male' })
      .union('u', 'm', 'h')
      .check();
    const it = item(s, 'alt');
    expect(it.reason).toBe('alias-kind');
    expect(it.proposals[0]?.names.map((n) => [n.nameId, n.kind])).toEqual([
      ['alt', 'birth'],
      ['n-m', 'married'],
    ]);
    const next = applyAndUndo(s, nameFixOp(ctxFor(s), it, it.proposals[0]?.names ?? []) as OpBody);
    expect([next.names.alt?.kind, next.names['n-m']?.kind]).toEqual(['birth', 'married']);
  });

  it('refuses a proposal whose first name is empty', () => {
    const s = family().check();
    const it = item(s, 'n-kamala');
    const names = (it.proposals[0]?.names ?? []).map((n, i) => (i === 0 ? { ...n, given: ' ', surname: '' } : n));
    expect(() => nameFixOp(ctxFor(s), it, names)).toThrow(/needs a given name or a surname/);
  });
});

describe('marriages', () => {
  it('lists current unions (not engagements), oldest couples first, and sets a status in one patch', () => {
    const t = family().union('eng', 'ravi', 'shobha', 'current', 'engagement').union('div', 'suresh', 'shobha', 'divorced');
    const s = t.check();
    const m = find(s).marriages;
    expect(m.map((x) => x.unionId)).toEqual(['u1', 'u2']);
    for (const status of ['divorced', 'separated', 'widowed'] as const) {
      const next = applyAndUndo(s, unionStatusOp('u2', status));
      expect(next.unions.u2?.status).toBe(status);
      expect(find(next).marriages.map((x) => x.unionId)).toEqual(['u1']);
    }
  });

  it('notes partners already marked deceased', () => {
    const t = family();
    t.state.persons.govind = { ...(t.state.persons.govind as TreeState['persons'][string]), living: 'deceased' };
    expect(find(t.check()).marriages[0]?.deceased).toEqual(['govind']);
  });
});

describe('living or deceased', () => {
  it('lists unknown, oldest generations and most descendants first; leaves out claimed people', () => {
    const t = family().birth('ravi', 1990);
    t.state.persons.ravi = { ...(t.state.persons.ravi as TreeState['persons'][string]), claimedBy: EDITOR };
    t.state.members[EDITOR] = { ...(t.state.members[EDITOR] as TreeState['members'][string]), personId: 'ravi' };
    t.state.claims.c1 = { id: 'c1', personId: 'ravi', userId: EDITOR, status: 'approved', requestedAt: NOW, decidedBy: OWNER, decidedAt: NOW };
    const s = t.check();
    const living = find(s).living;
    // Govind and Ganga (generation 0, 3 descendants); Kamala married in (generation 1 like Vinayak).
    expect(living.map((x) => x.personId)).toEqual(['ganga', 'govind', 'kamala', 'vinayak', 'shobha']);
    expect(living[1]).toMatchObject({ generation: 0, descendants: 3, reason: 'unknown' });
    expect(living.find((x) => x.personId === 'kamala')?.generation).toBe(1);
  });

  it('also lists "living" people born over a century ago or with a death date', () => {
    const t = new Tree().person('old', 'Hari Joshi', { living: 'living' }).birth('old', 1900).person('young', 'Ravi Joshi', { living: 'living' }).birth('young', 1990);
    expect(find(t.check()).living.map((x) => [x.personId, x.reason, x.birthYear])).toEqual([['old', 'old', 1900]]);
  });

  it('marks deceased with an optional death year (living plus a death event), undoably', () => {
    const s = family().check();
    const plain = applyAndUndo(s, deceasedOp(ctxFor(s), 'govind'));
    expect(plain.persons.govind?.living).toBe('deceased');
    expect(Object.values(plain.events).filter((e) => e.type === 'death')).toEqual([]);
    const withYear = applyAndUndo(s, deceasedOp(ctxFor(s), 'govind', 1971));
    const death = Object.values(withYear.events).find((e) => e.personId === 'govind' && e.type === 'death');
    expect(death?.date).toEqual({ parts: { calendar: 'gregorian', year: 1971 }, approx: { year: 1971 } });
    expect(find(withYear).living.map((x) => x.personId)).not.toContain('govind');
    // A second year patches the same event.
    const again = deceasedOp(ctxFor(withYear), 'govind', 1972);
    expect(again).toMatchObject({ type: 'entity.patch', entity: 'event', id: death?.id });
    expect(() => deceasedOp(ctxFor(s), 'govind', 99999)).toThrow();
    const living = applyAndUndo(s, livingOp('vinayak'));
    expect(living.persons.vinayak?.living).toBe('living');
  });
});

describe('birth dates', () => {
  const born = (s: TreeState, id: Id) => Object.values(s.events).filter((e) => e.personId === id && e.type === 'birth' && e.deletedAt === undefined);

  it('lists people with no birth date, youngest generation first, brothers and sisters together', () => {
    const t = new Tree()
      .person('gm', 'Hari Joshi')
      .person('a', 'Anil Joshi')
      .person('b', 'Bharat Joshi')
      .person('a1', 'Amol Joshi')
      .person('b1', 'Beena Joshi')
      .person('a2', 'Asha Joshi')
      .person('dated', 'Deepa Joshi')
      .child('a', 'gm')
      .child('b', 'gm')
      .child('a1', 'a')
      .child('a2', 'a')
      .child('dated', 'a')
      .child('b1', 'b')
      .birth('dated', 1990);
    const list = find(t.check()).birth;
    expect(list.map((x) => x.personId)).toEqual(['a1', 'a2', 'b1', 'a', 'b', 'gm']);
    expect(list[0]?.parents).toEqual(['a']);
  });

  it('saves a year or a full date undoably, on the birth event the person already has if any', () => {
    const t = family();
    const s = t.check();
    const year = applyAndUndo(s, birthOp(ctxFor(s), 'govind', { year: 1931, about: true }));
    expect(born(year, 'govind').map((e) => e.date)).toEqual([{ parts: { calendar: 'gregorian', year: 1931 }, qualifier: 'about', approx: { year: 1931 } }]);
    expect(find(year).birth.map((x) => x.personId)).not.toContain('govind');
    t.state.events = { ...t.state.events, undated: { id: 'undated', personId: 'vinayak', type: 'birth', description: 'At home' } };
    const s2 = t.check();
    expect(find(s2).birth.map((x) => x.personId)).toContain('vinayak');
    const full = applyAndUndo(s2, birthOp(ctxFor(s2), 'vinayak', { year: 1960, month: 3, day: 12 }));
    expect(born(full, 'vinayak')).toMatchObject([{ id: 'undated', description: 'At home', date: { parts: { year: 1960, month: 3, day: 12 } } }]);
    expect(() => birthOp(ctxFor(s), 'govind', {})).toThrow();
    expect(() => birthOp(ctxFor(s), 'nobody', { year: 1950 })).toThrow();
  });

  it('refuses dates that cannot be right', () => {
    const s0 = family().check();
    const s = applyAndUndo(s0, deceasedOp(ctxFor(s0), 'govind', 1971));
    const problem = (d: Parameters<typeof birthProblem>[2]) => birthProblem(s, 'govind', d, TODAY);
    expect(problem({})).toBe('empty');
    expect(problem({ year: 0 })).toBe('year');
    expect(problem({ year: 1972 })).toBe('after-death');
    expect(problem({ year: 1971, month: 5 })).toBeNull();
    expect(birthProblem(s, 'vinayak', { year: 2027 }, TODAY)).toBe('future');
    expect(birthProblem(s, 'vinayak', { year: 2026, month: 12, day: 2 }, TODAY)).toBe('future');
    expect(birthProblem(s, 'vinayak', { year: 2026, month: 12, day: 1 }, TODAY)).toBeNull();
  });

  it('lists nobody whose dates the tree hides from the viewer, and leaves claimed people to themselves', () => {
    const t = family().birth('govind', 1931);
    const { privacy } = t.state.settings;
    t.state.settings = { ...t.state.settings, privacy: { ...privacy, livingAdult: { ...privacy.livingAdult, dates: 'admins' } } };
    t.state.persons.ravi = { ...(t.state.persons.ravi as TreeState['persons'][string]), claimedBy: ADMIN };
    t.state.members[ADMIN] = { ...(t.state.members[ADMIN] as TreeState['members'][string]), personId: 'ravi' };
    t.state.claims.c1 = { id: 'c1', personId: 'ravi', userId: ADMIN, status: 'approved', requestedAt: NOW, decidedBy: OWNER, decidedAt: NOW };
    const s = t.check();
    const editorView = projectState(s, EDITOR, TODAY);
    expect(born(editorView, 'govind')).toEqual([]);
    expect(find(editorView, EDITOR).birth).toEqual([]);
    expect(find(projectState(s, ADMIN, TODAY), ADMIN).birth.map((x) => x.personId)).not.toContain('govind');
    expect(find(s, OWNER).birth.map((x) => x.personId)).not.toContain('ravi');
    expect(find(s, ADMIN).birth.map((x) => x.personId)).toContain('ravi');
  });
});

describe('lives in', () => {
  it('finds place-like person notes only (no tree notes, no notes with their own audience)', () => {
    const t = family()
      .note('tree', undefined, 'Pune')
      .note('secret', 'shobha', 'Nashik', 'admins')
      .note('long', 'shobha', 'She taught at the school in Nashik.')
      .note('url', 'shobha', 'https://example.com');
    expect(find(t.check()).places.map((x) => [x.noteId, x.place, x.placeId ?? null, x.already])).toEqual([['note1', 'Pune', null, false]]);
  });

  it('creates the place, a residence event and deletes the note in one batch; undo restores the note', () => {
    const s = family().check();
    const it = find(s).places[0];
    if (!it) throw new Error('no item');
    const op = livesInOp(ctxFor(s), it);
    expect(op.type).toBe('batch');
    const next = applyAndUndo(s, op);
    expect(next.notes.note1?.deletedAt).toBe(NOW);
    const pid = findPlace(next, 'pune');
    expect(pid && next.places[pid]?.name).toBe('Pune');
    expect(Object.values(next.events).filter((e) => e.type === 'residence')).toEqual([expect.objectContaining({ personId: 'ravi', placeId: pid })]);
    expect(find(next).places).toEqual([]);
  });

  it('reuses an existing place, case- and space-insensitively, and does not repeat a residence', () => {
    const t = family().place('p1', ' pune ').note('note2', 'shobha', 'PUNE');
    const s = t.check();
    const items = find(s).places;
    expect(items.map((x) => x.placeId)).toEqual(['p1', 'p1']);
    const op = livesInOp(ctxFor(s), items[0] as (typeof items)[number]);
    expect(op).toMatchObject({ type: 'batch', ops: [{ type: 'entity.put', entity: 'event', value: { placeId: 'p1', type: 'residence' } }, { type: 'entity.delete', entity: 'note' }] });
    const next = applyAndUndo(s, op);
    const t2 = { ...next, notes: { ...next.notes, note3: { id: 'note3', personId: 'ravi', body: 'Pune', authorUserId: OWNER, createdAt: NOW } } };
    const again = find(t2).places.find((x) => x.noteId === 'note3');
    expect(again?.already).toBe(true);
    expect(livesInOp(ctxFor(t2), again as NonNullable<typeof again>)).toEqual({ type: 'batch', ops: [{ type: 'entity.delete', entity: 'note', id: 'note3' }] });
  });

  it('moves many at once in batches of BULK_CHUNK, creating each new place once', () => {
    const t = new Tree();
    for (let i = 0; i < BULK_CHUNK + 5; i++) t.person(`p${i}`, `Person${i} Joshi`).note(`n${i}`, `p${i}`, i % 2 ? 'Satara' : 'Wai');
    const s = t.check();
    const items = find(s).places;
    expect(items).toHaveLength(BULK_CHUNK + 5);
    const ops = livesInAllOps(ctxFor(s), items);
    expect(ops).toHaveLength(2);
    let cur = s;
    for (const op of ops) cur = applyAndUndo(cur, op);
    expect(Object.values(cur.places).map((p) => p.name).sort()).toEqual(['Satara', 'Wai']);
    expect(find(cur).places).toEqual([]);
    for (const op of ops) expect(JSON.stringify(op).length).toBeLessThan(100_000);
  });

  it('keeps a note whose town would be shown to different people as a place', () => {
    const t = family();
    t.state.persons.ravi = { ...(t.state.persons.ravi as TreeState['persons'][string]), privacy: { places: 'admins' } };
    expect(find(t.check()).places).toEqual([]);
  });
});

// ───────────── access ─────────────

describe('who may tidy up', () => {
  it('owners, admins and editors; not contributors or viewers', () => {
    expect((['owner', 'admin', 'editor', 'contributor', 'viewer', null] as const).map((r) => canTidy(r))).toEqual([true, true, true, false, false, false]);
  });

  it('follows core: an editor may not change whether someone else’s claimed person is living', () => {
    const t = family();
    t.state.persons.ravi = { ...(t.state.persons.ravi as TreeState['persons'][string]), claimedBy: ADMIN };
    t.state.members[ADMIN] = { ...(t.state.members[ADMIN] as TreeState['members'][string]), personId: 'ravi' };
    t.state.claims.c1 = { id: 'c1', personId: 'ravi', userId: ADMIN, status: 'approved', requestedAt: NOW, decidedBy: OWNER, decidedAt: NOW };
    const s = t.check();
    const dead = deceasedOp(ctxFor(s, EDITOR), 'ravi');
    expect(canApply(s, EDITOR, dead, TODAY)).toBe(false);
    expect(canApply(s, OWNER, dead, TODAY)).toBe(true);
    expect(canApply(s, ADMIN, deceasedOp(ctxFor(s, ADMIN), 'govind'), TODAY)).toBe(true);
    // Sex, unions, names and notes of anyone they see.
    expect(canApply(s, EDITOR, sexOp('ravi', 'male'), TODAY)).toBe(true);
    expect(canApply(s, EDITOR, unionStatusOp('u1', 'widowed'), TODAY)).toBe(true);
    const pl = find(s, EDITOR).places[0];
    expect(pl && canApply(s, EDITOR, livesInOp(ctxFor(s, EDITOR), pl), TODAY)).toBe(true);
    // Contributors' edits would be suggestions, viewers' are refused: neither is offered.
    expect(canApply(s, CONTRIB, sexOp('govind', 'male'), TODAY)).toBe(false);
    expect(canApply(s, VIEWER, sexOp('govind', 'male'), TODAY)).toBe(false);
  });
});

// ───────────── skipped and settled ─────────────

describe('marks', () => {
  it('are kept per user and tree, and hide items from the count', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readMarks(storage, OWNER, 't1')).toEqual({ skipped: [], done: [] });
    const s = family().check();
    const list = find(s);
    const total = tidyCount(list, { skipped: [], done: [] });
    expect(total).toBe(list.sex.length + list.names.length + list.marriages.length + list.living.length + list.birth.length + list.places.length);
    writeMarks(storage, OWNER, 't1', { skipped: ['sex:govind'], done: ['union:u1'] });
    const marks = readMarks(storage, OWNER, 't1');
    expect(tidyCount(list, marks)).toBe(total - 2);
    // Per section (the Review tab's rows), in display order and adding up to the total.
    const counts = tidyCounts(list, marks);
    expect(Object.keys(counts)).toEqual([...TIDY_SECTIONS]);
    expect(Object.values(counts).reduce((n, c) => n + c, 0)).toBe(total - 2);
    expect(openItems(list.sex, marks).map((x) => x.personId)).not.toContain('govind');
    expect(readMarks(storage, OWNER, 't2')).toEqual({ skipped: [], done: [] });
    store.set('ft.tidy.u-owner.t3', '{not json');
    expect(readMarks(storage, OWNER, 't3')).toEqual({ skipped: [], done: [] });
  });
});

// ───────────── a fictional legacy import ─────────────

describe('after a legacy spreadsheet import', () => {
  it('finds every kind of gap the old site leaves', () => {
    const row = (n: number, person: string, personFull: string, parent = '', tooltip = '', spouse = '', spouseFull = '') => ({ row: n, person, personFull, parent, tooltip, spouse, spouseFull });
    const { state } = importLegacy(
      {
        main: [
          row(2, 'Narayan', 'Narayan Keshav Gokhale', '', 'Wai', 'Radha', 'Radha Narayan Gokhale (Bhave)'),
          row(3, 'Madhav', 'Madhav Narayan Gokhale', 'Narayan', 'Pune', 'Leela', 'Leela Madhav Gokhale'),
          row(4, 'Usha', 'Usha Narayan Gokhale (Sathe)', 'Narayan', 'Lives near the river temple.', 'Vasant', 'Vasant Ramchandra Sathe'),
          row(5, 'Arvind', 'Arvind Madhav Gokhale', 'Madhav', '+91 98200 12345'),
          row(6, 'Kusum', 'Kusum Narayan Bhave Kale', 'Narayan', 'Satara'),
          row(7, 'Bhave', 'Shridhar Bhave'),
        ],
        images: [],
        links: [],
        gdrives: [],
        warnings: [],
      },
      { owner: OWNER, now: NOW, treeName: 'Fictional Gokhale family', variant: 'india/mr' },
    );
    expect(validateState(state)).toEqual([]);
    const list = find(state);
    expect(list.marriages.length).toBe(3);
    expect(list.living.length).toBe(Object.keys(state.persons).length);
    expect(list.places.map((p) => p.place).sort()).toEqual(['Pune', 'Satara', 'Wai']);
    expect(list.names.map((n) => n.reason).sort()).toEqual(expect.arrayContaining(['mis-split', 'nickname']));
    expect(list.names.find((n) => n.text.includes('Kusum'))?.reason).toBe('mis-split');
    // Usha's bracketed one word went into a nickname; it is a surname elsewhere in the tree.
    expect(list.names.find((n) => n.text.startsWith('Usha'))?.proposals[0]?.id).toBe('split');
  });
});
