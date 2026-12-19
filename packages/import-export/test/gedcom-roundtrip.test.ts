import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fieldForKey, groupForAttribute, resolvePackVariant } from '@ft/packs';
import { indiaPack } from '@ft/pack-india';
import { ATTRIBUTE_GROUPS, emptyTree, validateState, type TreeState } from '@ft/core';
import type { DateParts, FamilyDate } from '@ft/dates';
import { TreeStateSchema } from '@ft/api-contract';
import { exportGedcom, importGedcom, type GedcomVersion } from '../src';
import { NOW, OWNER, clean, counterIds, richTree, structure } from './helpers';

const versions: GedcomVersion[] = ['7.0', '5.5.1'];

describe.each(versions)('GEDCOM %s round trip', (version) => {
  const original = richTree();
  const text = exportGedcom(original, { version, now: NOW });
  const { state, report } = importGedcom(text, { owner: OWNER, now: NOW, treeName: 'Imported', newId: counterIds('g') });

  it('produces a valid state', () => {
    expect(validateState(state)).toEqual([]);
    expect(TreeStateSchema.safeParse(state).success).toBe(true);
  });

  it('keeps people, names, links, unions, events, ties, attributes and notes', () => {
    const a = clean(structure(original));
    const b = clean(structure(state));
    // Media come back as notes on each person ("OBJE/FILE as notes").
    const mediaNotes = (b.notes as Array<{ body: string }>).filter((n) => n.body.includes('trees/t1/photo-1.jpg'));
    expect(mediaNotes).toHaveLength(2);
    b.notes = (b.notes as Array<{ body: string }>).filter((n) => !n.body.includes('trees/t1/photo-1.jpg'));
    expect(b).toEqual(a);
  });

  it('reports no warnings for its own files', () => {
    expect(report.warnings).toEqual([]);
  });
});

describe.each(versions)('GEDCOM %s specifics', (version) => {
  const original = richTree();
  const text = exportGedcom(original, { version, now: NOW });
  const { state } = importGedcom(text, { owner: OWNER, now: NOW, treeName: 'Imported', newId: counterIds('s') });

  it('keeps two concurrent wives and their children apart', () => {
    const unions = Object.values(state.unions).filter((u) => u.partners.includes('ramchandra'));
    expect(unions.map((u) => [u.id, u.status, u.order]).sort()).toEqual([
      ['u1', 'current', { ramchandra: 1, sita: 1 }],
      ['u2', 'current', { ramchandra: 2, gita: 1 }],
    ]);
    const childrenOf = (unionId: string) => [...new Set(Object.values(state.parentLinks).filter((l) => l.unionId === unionId).map((l) => l.childId))].sort();
    expect(childrenOf('u1')).toEqual(['aditya', 'shobha', 'vinayak']);
    expect(childrenOf('u2')).toEqual(['mohan', 'step-kid']);
  });

  it('keeps sibling ranks and link kinds', () => {
    const link = (c: string, p: string) => Object.values(state.parentLinks).find((l) => l.childId === c && l.parentId === p);
    expect(link('vinayak', 'sita')).toMatchObject({ kind: 'birth', siblingRank: 1 });
    expect(link('shobha', 'ramchandra')).toMatchObject({ kind: 'birth', siblingRank: 2 });
    expect(link('step-kid', 'ramchandra')?.kind).toBe('step');
    expect(link('dattak-son', 'vinayak')?.kind).toBe('dattak');
    expect(link('foster-kid', 'gita')?.kind).toBe('foster');
  });

  it('writes standard structures other tools understand', () => {
    expect(text).toContain(version === '7.0' ? '2 PEDI ADOPTED' : '2 PEDI adopted');
    expect(text).toContain(version === '7.0' ? '2 PEDI FOSTER' : '2 PEDI foster');
    expect(text).toMatch(/1 FAMS @F\d+@\n2 _ORDER 2/);
    expect(text).toContain('_TITHI calendar=hindu-amanta year=2018 masa=phalguna paksha=krishna tithi=11');
    expect(text).toContain('2 _SIBRANK 2');
    expect(text).toContain('2 DATE BET 1948 AND 1949');
    expect(text).toContain('2 DATE FROM 1970 TO 1985');
    expect(text).toContain(version === '7.0' ? '3 PHRASE during the monsoon after the war' : '2 DATE (during the monsoon after the war)');
    expect(text).toContain(version === '7.0' ? '2 TRAN रामचंद्र /जोशी/' : '2 _TRAN रामचंद्र /जोशी/');
    expect(text).toContain(version === '7.0' ? '1 UID ramchandra' : '1 _UID ramchandra');
    if (version === '7.0') expect(text).toMatch(/1 SCHMA\n(?:2 TAG .*\n)*2 TAG _TITHI https:/);
    else expect(text).toContain('1 CHAR UTF-8');
  });
});

describe('GEDCOM with naming rules', () => {
  it('shows computed parts on the NAME line but keeps stored pieces', () => {
    const original = richTree();
    const rules = resolvePackVariant(indiaPack, 'mr').names;
    for (const version of versions) {
      const text = exportGedcom(original, { version, now: NOW, nameRules: rules });
      expect(text).toMatch(/1 NAME Vinayak Ramchandra \/Joshi\/ Jr\./);
      const { state } = importGedcom(text, { owner: OWNER, now: NOW, treeName: 'x', newId: counterIds() });
      expect(clean(structure(state)).names).toEqual(clean(structure(original)).names);
    }
  });
});

// ───────────────────────────── Random trees ─────────────────────────────


const word = fc.stringMatching(/^[A-Z][a-z]{1,7}$/);
const sexArb = fc.constantFrom('male' as const, 'female' as const, 'other' as const, 'unknown' as const);
const livingArb = fc.constantFrom('living' as const, 'deceased' as const, 'unknown' as const);
const linkKindArb = fc.constantFrom('birth' as const, 'birth' as const, 'adoptive' as const, 'step' as const, 'foster' as const, 'dattak' as const, 'unknown' as const);
const personEventArb = fc.constantFrom(
  'birth' as const, 'death' as const, 'burial' as const, 'cremation' as const, 'naming' as const, 'thread-ceremony' as const,
  'graduation' as const, 'migration' as const, 'residence' as const, 'occupation' as const, 'custom' as const,
);
const gregArb: fc.Arbitrary<DateParts> = fc
  .record({ year: fc.option(fc.integer({ min: 1500, max: 2030 }), { nil: undefined }), month: fc.option(fc.integer({ min: 1, max: 12 }), { nil: undefined }), day: fc.integer({ min: 1, max: 28 }) })
  .map(({ year, month, day }) => ({ calendar: 'gregorian', ...(year !== undefined ? { year } : {}), ...(month !== undefined ? { month, day } : {}) }) as DateParts);
const dateArb: fc.Arbitrary<FamilyDate> = fc
  .record(
    {
      parts: gregArb,
      qualifier: fc.constantFrom('about' as const, 'before' as const, 'after' as const, 'estimated' as const),
      rangeEnd: gregArb,
      original: fc.string({ unit: fc.constantFrom('a', ' ', '(', '1', '@'), minLength: 1, maxLength: 12 }),
    },
    { requiredKeys: ['parts'] },
  )
  .map((d) => d as FamilyDate);
const textArb = fc.string({ unit: fc.constantFrom('a', 'b', ' ', '\n', '@', 'ü', '/'), minLength: 1, maxLength: 40 }).filter((s) => s.trim() !== '');

const treeArb = fc.record({
  people: fc.array(
    fc.record({ sex: sexArb, living: livingArb, given: word, surname: fc.option(word, { nil: undefined }), nick: fc.option(word, { nil: undefined }), deva: fc.boolean(), alias: fc.option(word, { nil: undefined }) }),
    { minLength: 1, maxLength: 7 },
  ),
  unions: fc.array(fc.record({ a: fc.nat(), b: fc.nat(), status: fc.constantFrom('current' as const, 'divorced' as const, 'widowed' as const), start: fc.option(dateArb, { nil: undefined }), marr: fc.boolean() }), { maxLength: 4 }),
  links: fc.array(fc.record({ child: fc.nat(), parent: fc.nat(), kind: linkKindArb, union: fc.option(fc.nat(), { nil: undefined }), rank: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }) }), { maxLength: 10 }),
  events: fc.array(fc.record({ person: fc.nat(), type: personEventArb, date: fc.option(dateArb, { nil: undefined }), place: fc.option(word, { nil: undefined }), description: fc.option(word, { nil: undefined }) }), { maxLength: 8 }),
  notes: fc.array(fc.record({ person: fc.option(fc.nat(), { nil: undefined }), body: textArb }), { maxLength: 3 }),
  attrs: fc.array(
    fc.record(
      {
        person: fc.nat(),
        key: fc.constantFrom('custom.a', 'custom.b', 'india.gotra', 'india.native-place'),
        value: fc.oneof(word, fc.integer({ min: -5, max: 500 }), fc.boolean(), fc.constant(null)),
        group: fc.constantFrom(...ATTRIBUTE_GROUPS),
      },
      { requiredKeys: ['person', 'key', 'value'] },
    ),
    { maxLength: 4 },
  ),
});

type TreeSpec = typeof treeArb extends fc.Arbitrary<infer T> ? T : never;

function buildTree(t: TreeSpec): TreeState {
  const s = emptyTree({ name: 'Random', packs: ['india'], defaultVariant: 'india/mr' }, OWNER, NOW);
  const ids = t.people.map((_, i) => `p${i}`);
  const at = (n: number): string => ids[n % ids.length] as string;
  let k = 0;
  const id = (p: string): string => `${p}${++k}`;
  t.people.forEach((p, i) => {
    const pid = ids[i] as string;
    s.persons[pid] = { id: pid, sex: p.sex, living: p.living, createdBy: OWNER, createdAt: NOW };
    const nid = id('n');
    s.names[nid] = {
      id: nid,
      personId: pid,
      kind: 'birth',
      script: 'Latn',
      primary: true,
      parts: [{ type: 'given', value: p.given }, ...(p.nick ? [{ type: 'nickname' as const, value: p.nick }] : []), ...(p.surname ? [{ type: 'surname' as const, value: p.surname }] : [])],
    };
    if (p.deva) {
      const did = id('n');
      s.names[did] = { id: did, personId: pid, kind: 'birth', script: 'Deva', primary: true, variantOf: nid, parts: [{ type: 'given', value: 'राम' }] };
    }
    if (p.alias) {
      const aid = id('n');
      s.names[aid] = { id: aid, personId: pid, kind: 'alias', script: 'Latn', primary: false, parts: [{ type: 'given', value: p.alias }, { type: 'father-name', value: p.given }] };
    }
  });
  const unionIds: string[] = [];
  for (const u of t.unions) {
    const a = at(u.a);
    const b = at(u.b);
    if (a === b) continue;
    const uid = id('u');
    s.unions[uid] = { id: uid, partners: [a, b], kind: 'marriage', status: u.status, ...(u.start ? { start: u.start } : {}) };
    unionIds.push(uid);
    if (u.marr) {
      const eid = id('e');
      s.events[eid] = { id: eid, unionId: uid, type: 'marriage', ...(u.start ? { date: u.start } : {}) };
    }
  }
  const births = new Map<string, number>();
  const linked = new Set<string>();
  for (const l of t.links) {
    // Parents always have a lower index than their children: no cycles.
    const ci = l.child % ids.length;
    const pi = l.parent % ids.length;
    if (pi >= ci) continue;
    const child = ids[ci] as string;
    const parent = ids[pi] as string;
    if (linked.has(`${child}|${parent}`)) continue;
    if (l.kind === 'birth' && (births.get(child) ?? 0) >= 2) continue;
    const union = l.union !== undefined && unionIds.length ? unionIds[l.union % unionIds.length] : undefined;
    const unionId = union !== undefined && s.unions[union]?.partners.includes(parent) ? union : undefined;
    const lid = id('l');
    s.parentLinks[lid] = { id: lid, childId: child, parentId: parent, kind: l.kind, ...(unionId ? { unionId } : {}), ...(l.rank !== undefined ? { siblingRank: l.rank } : {}) };
    linked.add(`${child}|${parent}`);
    if (l.kind === 'birth') births.set(child, (births.get(child) ?? 0) + 1);
  }
  for (const e of t.events) {
    const eid = id('e');
    let placeId: string | undefined;
    if (e.place) {
      placeId = Object.values(s.places).find((p) => p.name === e.place)?.id;
      if (!placeId) {
        placeId = id('pl');
        s.places[placeId] = { id: placeId, name: e.place };
      }
    }
    s.events[eid] = {
      id: eid,
      personId: at(e.person),
      type: e.type,
      ...(e.type === 'custom' ? { customType: `Ritual ${e.description ?? ''}`.trim() } : {}),
      ...(e.date ? { date: e.date } : {}),
      ...(placeId ? { placeId } : {}),
      ...(e.description ? { description: e.description } : {}),
    };
  }
  for (const n of t.notes) {
    const nid = id('note');
    s.notes[nid] = { id: nid, body: n.body, authorUserId: OWNER, createdAt: NOW, ...(n.person !== undefined ? { personId: at(n.person) } : {}) };
  }
  const attrKeys = new Set<string>();
  for (const a of t.attrs) {
    const pid = at(a.person);
    if (attrKeys.has(`${pid}|${a.key}`)) continue;
    attrKeys.add(`${pid}|${a.key}`);
    const aid = id('a');
    const sensitivity = a.key === 'india.gotra' ? 'special' : 'normal';
    // A pack field gets its field's group (what a pack-aware client stores); other keys any group, or none.
    const group = fieldForKey([indiaPack], a.key) ? groupForAttribute([indiaPack], a.key, sensitivity) : a.group;
    s.attributes[aid] = { id: aid, personId: pid, key: a.key, value: a.value, sensitivity, ...(group !== undefined ? { group } : {}) };
  }
  return s;
}

describe('random trees survive a GEDCOM round trip', () => {
  it.each(versions)('%s', (version) => {
    fc.assert(
      fc.property(treeArb, (t) => {
        const original = buildTree(t);
        expect(validateState(original)).toEqual([]);
        const { state } = importGedcom(exportGedcom(original, { version, now: NOW }), { owner: OWNER, now: NOW, treeName: 'x', newId: counterIds('r') });
        expect(validateState(state)).toEqual([]);
        expect(clean(structure(state))).toEqual(clean(structure(original)));
      }),
      { numRuns: 150 },
    );
  });
});
