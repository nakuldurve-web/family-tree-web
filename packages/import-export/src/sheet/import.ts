/**
 * From the family spreadsheet (./columns) to a tree.
 *
 * A relative is named by the number in "No." ("12", "12 Asha Kulkarni") or by name. What cannot
 * be read with certainty (a number nobody has, a name that fits two people, someone who would be
 * their own ancestor) stops the import with one sentence per cell to correct (SheetError): an
 * import happens once, into an empty tree, so a wrong or missing link is better put right in
 * the spreadsheet. A name with no row of its own becomes a person, and is listed in the warnings.
 *
 * Brothers and sisters are ordered by birth date when all of them have one, otherwise by their
 * rows, eldest first. Father and mother of one child become a couple.
 */
import { validateState, type Id, type NamePart, type NamePartType, type ParentLink, type Person, type Sex, type UnionKind, type UnionStatus } from '@ft/core';
import { approxOf, parseFamilyDate, type FamilyDate } from '@ft/dates';
import { detectScript, splitFullName } from '@ft/names';
import { refusalText, TreeBuilder } from '../internal/builder';
import { enforceTextLimits } from '../internal/limits';
import { emptyReport, stateCounts } from '../internal/report';
import { collapse } from '../internal/util';
import { ImportError, type BaseImportOptions, type ImportResult } from '../types';
import { SEX_NOT_KNOWN, type PeopleColumn, type SheetData, type SheetRow } from './columns';

/** Things to correct in the spreadsheet; `issues` has one sentence each. */
export class SheetError extends ImportError {
  constructor(issues: string[]) {
    super('The spreadsheet has to be corrected first', issues);
    this.name = 'SheetError';
  }
}

const fold = (s: string): string => collapse(s.normalize('NFKC').toLowerCase().replace(/[.,]/g, ' '));
const words = (s: string): number => fold(s).split(' ').filter(Boolean).length;
const isUnknownName = (s: string): boolean => /^\(?\s*(\?+|unknown|not known|name not known|अज्ञात)\s*\)?$/i.test(s);
const list = (s: string): string[] => s.split(/[;,\n]+/).map(collapse).filter(Boolean);

const SEXES = new Map<string, Sex>([
  ...['m', 'male', 'man', 'boy', 'पुरुष'].map((w) => [w, 'male'] as const),
  ...['f', 'female', 'woman', 'girl', 'स्त्री', 'महिला'].map((w) => [w, 'female'] as const),
  ['other', 'other'],
]);
const LIVING = new Set(['yes', 'y', 'living', 'alive', 'true', 'हो', 'होय', 'हाँ']);
const DECEASED = new Set(['no', 'n', 'died', 'dead', 'deceased', 'late', 'false', 'नाही', 'नहीं']);
const STATUSES = new Map<string, { kind?: UnionKind; status: UnionStatus }>([
  ['married', { status: 'current' }],
  ['divorced', { status: 'divorced' }],
  ['separated', { status: 'separated' }],
  ['widowed', { status: 'widowed' }],
  ['engaged', { kind: 'engagement', status: 'current' }],
  ['partners', { kind: 'partnership', status: 'current' }],
]);

interface P {
  id: Id;
  row: number;
  no: string;
  /** For messages: the name as written, or the row. */
  label: string;
  given: string;
  cells: Partial<Record<PeopleColumn, string>>;
  person: Person;
}

export function importSheet(data: SheetData, opts: BaseImportOptions): ImportResult {
  const b = new TreeBuilder(opts);
  const report = emptyReport('spreadsheet');
  const issues: string[] = [];
  const warn = (m: string): void => void report.warnings.push(m);
  for (const w of data.warnings) warn(w);
  report.counts.inputRows = data.people.length + data.couples.length + data.links.length;

  // ── people ──
  const people: P[] = [];
  const byId = new Map<Id, P>();
  const byNo = new Map<string, P>();
  /** Numbers of rows without a name (the template comes with numbers filled in). */
  const emptyNos = new Map<string, number>();
  const byName = new Map<string, Set<P>>();
  const byGiven = new Map<string, Set<P>>();
  const index = (m: Map<string, Set<P>>, key: string, p: P): void => {
    const k = fold(key);
    if (k) m.set(k, (m.get(k) ?? new Set()).add(p));
  };

  function addPerson(row: number, no: string, cells: P['cells'], sex: Sex): P {
    const died = cells.died ?? '';
    const said = fold(cells.living ?? '');
    const living = died || DECEASED.has(said) ? 'deceased' : LIVING.has(said) ? 'living' : 'unknown';
    if (said && !DECEASED.has(said) && !LIVING.has(said)) warn(`Row ${row}: “${cells.living}” under Living is neither Yes nor No; it was left open.`);
    const given = cells.given ?? '';
    const unknown = isUnknownName(given) || (!given && !cells.surname && !cells.otherGiven);
    const person = b.person({ sex, living, ...(unknown ? { placeholder: true } : {}) });
    const label = unknown ? `the person in row ${row}` : collapse([given || cells.otherGiven, cells.middle, cells.surname].filter(Boolean).join(' '));
    const p: P = { id: person.id, row, no, label, given: unknown ? '' : given, cells, person };
    people.push(p);
    byId.set(p.id, p);
    if (!unknown) {
      const { middle = '', surname = '', otherGiven = '', otherMiddle = '', otherSurname = '', maidenGiven, maidenMiddle = '', maidenSurname = '' } = cells;
      const sets: Array<[string, string, string]> = [[given, middle, surname], [otherGiven, otherMiddle, otherSurname]];
      if (maidenGiven || maidenMiddle || maidenSurname) sets.push([maidenGiven || given, maidenMiddle, maidenSurname]);
      for (const [g, m, s] of sets) {
        if (!g) continue;
        index(byGiven, g, p);
        if (words(`${g} ${s}`) > 1) index(byName, `${g} ${s}`, p);
        if (m) index(byName, `${g} ${m} ${s}`, p);
      }
    }
    return p;
  }

  for (const { row, cells: raw } of data.people) {
    const cells = splitFull(raw);
    const no = collapse(cells.no ?? '').replace(/^#\s*/, '').replace(/\.$/, '');
    const other = Object.keys(cells).filter((k) => k !== 'no');
    if (!cells.given && !cells.surname && !cells.otherGiven) {
      if (no) emptyNos.set(fold(no), row);
      if (other.length) issues.push(`Row ${row}: the first name is missing. If nobody knows it, write ?`);
      continue;
    }
    const typed = fold(cells.sex ?? '');
    const sex = SEXES.get(typed) ?? 'unknown';
    if (typed && sex === 'unknown' && typed !== fold(SEX_NOT_KNOWN)) warn(`Row ${row}: “${cells.sex}” is neither Male nor Female; it was left open.`);
    const p = addPerson(row, no, cells, sex);
    if (!no) continue;
    const twin = byNo.get(fold(no));
    if (twin) issues.push(`Rows ${twin.row} and ${row} both have No. ${no}. Give each person a number of their own.`);
    else byNo.set(fold(no), p);
  }

  // ── who is meant ──
  const spouses = new Map<Id, Id[]>();
  const spousesOf = (p: P): P[] => (spouses.get(p.id) ?? []).map((id) => byId.get(id) as P);
  const added = new Map<string, P>();
  /** Null: an issue was noted. `near`: people a first name alone most likely means. */
  function find(ref: string, what: string, row: number, self: P | null, o: { sex?: Sex; near?: P[]; context: string }): P | null {
    const k = fold(ref);
    const num = /^#?\s*(\d+)(?:\s|$)/.exec(k)?.[1];
    const direct = byNo.get(k) ?? (num !== undefined ? byNo.get(num) : undefined);
    if (direct) return direct;
    if (num !== undefined) {
      const empty = emptyNos.get(num);
      issues.push(empty !== undefined ? `Row ${row}: ${what} is No. ${num}, but row ${empty} with that number has no name.` : `Row ${row}: ${what} is No. ${num}, but nobody has that number.`);
      return null;
    }
    const fits = (p: P): boolean => p !== self && (o.sex === undefined || p.person.sex === 'unknown' || p.person.sex === o.sex);
    const near = (o.near ?? []).filter((p) => fold(p.given) === k || byName.get(k)?.has(p) || byGiven.get(k)?.has(p));
    if (near.length === 1) return near[0] as P;
    // A mother's first name alone is no reason to take someone else's wife.
    const full = [...(byName.get(k) ?? [])].filter(fits);
    const found = full.length ? full : [...(byGiven.get(k) ?? [])].filter((p) => fits(p) && !(o.near && spousesOf(p).length > 0));
    if (found.length === 1) return found[0] as P;
    if (found.length > 1) {
      issues.push(`Row ${row}: ${what} “${ref}” could be row ${found.map((p) => p.row).join(' or row ')}. Write the number from the No. column instead.`);
      return null;
    }
    const key = `${o.context}\u0000${k}`;
    const before = added.get(key);
    if (before) return before;
    const parts = splitFullName(collapse(ref), ['given', 'father-name', 'surname']);
    const of = (t: NamePartType): string => parts.filter((x) => x.type === t).map((x) => x.value).join(' ');
    const p = addPerson(row, '', { given: of('given'), ...(of('father-name') ? { middle: of('father-name') } : {}), ...(of('surname') ? { surname: of('surname') } : {}) }, o.sex ?? 'unknown');
    added.set(key, p);
    warn(`“${collapse(ref)}” (${what}, row ${row}) has no row and was added as a new person. If they do have one, the name is written differently there.`);
    return p;
  }

  // ── couples ──
  const pairKey = (a: Id, c: Id): string => (a < c ? `${a} ${c}` : `${c} ${a}`);
  const unions = new Map<string, Id>();
  function couple(a: P, c: P): Id {
    const k = pairKey(a.id, c.id);
    const had = unions.get(k);
    if (had) return had;
    const u = b.union([a.id, c.id], { kind: 'marriage', status: 'current' });
    unions.set(k, u.id);
    spouses.set(a.id, [...(spouses.get(a.id) ?? []), c.id]);
    spouses.set(c.id, [...(spouses.get(c.id) ?? []), a.id]);
    return u.id;
  }
  const rows = [...people];
  for (const p of rows) {
    for (const ref of list(p.cells.spouse ?? '')) {
      const opposite = p.person.sex === 'male' ? 'female' : p.person.sex === 'female' ? 'male' : undefined;
      const s = find(ref, 'Husband or wife', p.row, p, { near: spousesOf(p), context: p.id, ...(opposite ? { sex: opposite } : {}) });
      if (s === p) issues.push(`Row ${p.row}: ${p.label} is written as their own husband or wife.`);
      else if (s) couple(p, s);
    }
  }
  const told = new Map<Id, { kind?: UnionKind; status: UnionStatus }>();
  for (const { row, cells } of data.couples) {
    if (!cells.a || !cells.b) {
      issues.push(`${sheetRow('Couples', row)}: both people are needed.`);
      continue;
    }
    const what = 'Couples: Person';
    const a = find(cells.a, what, row, null, { context: 'couples' });
    const c = a && find(cells.b, 'Couples: Husband or wife', row, a, { near: spousesOf(a), context: a.id });
    if (!a || !c) continue;
    if (a === c) {
      issues.push(`${sheetRow('Couples', row)}: the same person is written twice.`);
      continue;
    }
    const unionId = couple(a, c);
    const u = b.state.unions[unionId];
    const said = fold(cells.status ?? '');
    const st = STATUSES.get(said);
    if (said && !st) warn(`${sheetRow('Couples', row)}: “${cells.status}” under Now was not understood; it was left out.`);
    if (u && st) {
      told.set(unionId, st);
      u.status = st.status;
      if (st.kind) u.kind = st.kind;
    }
    const date = cells.on ? readDate(cells.on) : undefined;
    if (cells.on && !date) {
      warn(`${sheetRow('Couples', row)}: the date “${cells.on}” could not be read; it was kept as a note.`);
      b.note(`Married on: ${cells.on}`, a.id);
    }
    if (date || cells.place) b.event({ unionId, type: 'marriage', ...(date ? { date } : {}), ...(cells.place ? { placeId: b.place(cells.place) } : {}) });
  }

  // ── parents ──
  /** Parent → children in row order. */
  const children = new Map<Id, Id[]>();
  const refuse = (p: P, what: string, r: Parameters<typeof refusalText>[0]): void => void issues.push(`Row ${p.row}: ${what} of ${p.label} cannot be right: ${refusalText(r)}.`);
  for (const p of rows) {
    const father = p.cells.father ? find(p.cells.father, 'Father', p.row, p, { sex: 'male', context: 'father' }) : null;
    const mother = p.cells.mother ? find(p.cells.mother, 'Mother', p.row, p, { sex: 'female', context: `mother ${father?.id ?? ''}`, ...(father ? { near: spousesOf(father) } : {}) }) : null;
    if (father && father === mother) {
      issues.push(`Row ${p.row}: father and mother are the same person.`);
      continue;
    }
    for (const [who, sex, what] of [[father, 'male', 'Father'], [mother, 'female', 'Mother']] as const) {
      if (!who) continue;
      if (fold(who.cells.sex ?? '') === fold(SEX_NOT_KNOWN)) continue;
      if (who.person.sex === 'unknown') {
        who.person.sex = sex;
        if (who.row !== p.row) report.inferredSexes.push({ personId: who.id, label: who.label, sex, reasons: [`${what} of ${p.label}`] });
      } else if (who.person.sex !== sex && who.person.sex !== 'other') issues.push(`Row ${p.row}: ${what} is ${who.label} (row ${who.row}), who is marked ${who.person.sex === 'male' ? 'Male' : 'Female'}.`);
    }
    const unionId = father && mother ? couple(father, mother) : undefined;
    for (const [who, what] of [[father, 'the father'], [mother, 'the mother']] as const) {
      if (!who) continue;
      const l = b.link(p.id, who.id, 'birth', unionId ? { unionId } : {});
      if (typeof l === 'string') refuse(p, what, l);
      else children.set(who.id, [...(children.get(who.id) ?? []), p.id]);
    }
    for (const ref of list(p.cells.adoptive ?? '')) {
      const who = find(ref, 'Adoptive parents', p.row, p, { context: 'adoptive' });
      const l = who && b.link(p.id, who.id, 'adoptive');
      if (typeof l === 'string') refuse(p, 'an adoptive parent', l);
    }
  }
  if (issues.length) throw new SheetError(issues);
  const linksOf = new Map<Id, ParentLink[]>();
  for (const l of Object.values(b.state.parentLinks)) if (l.kind === 'birth') linksOf.set(l.childId, [...(linksOf.get(l.childId) ?? []), l]);
  for (const [parentId, kids] of children) {
    if (kids.length < 2) continue;
    const born = new Map(kids.map((id) => [id, birthKey(byId.get(id)?.cells.born)]));
    const order = [...born.values()].every((x) => x !== null) ? [...kids].sort((x, y) => (born.get(x) as number) - (born.get(y) as number)) : kids;
    for (const id of order) for (const l of linksOf.get(id) ?? []) if (l.parentId === parentId) l.siblingRank = order.indexOf(id) + 1;
  }
  for (const [id, mates] of spouses) {
    if (mates.length < 2) continue;
    mates.forEach((m, i) => {
      const u = b.state.unions[unions.get(pairKey(id, m)) as Id];
      if (u) u.order = { ...u.order, [id]: i + 1 };
    });
  }
  for (const u of Object.values(b.state.unions)) {
    // Ended by a death, unless the spreadsheet says what it is.
    if (!told.has(u.id) && u.partners.some((x) => b.state.persons[x]?.living === 'deceased')) u.status = 'widowed';
  }

  // ── each person's details ──
  for (const p of people) {
    names(p);
    const { cells } = p;
    const date = (text: string | undefined, what: string): FamilyDate | undefined => {
      if (!text) return undefined;
      const d = readDate(text);
      if (!d) {
        // "Died: Yes" says no more than the Living column.
        if (!LIVING.has(fold(text)) && !DECEASED.has(fold(text))) {
          warn(`Row ${p.row}: ${what} “${text}” could not be read as a date; it was kept as a note.`);
          b.note(`${what}: ${text}`, p.id);
        }
      }
      return d ?? undefined;
    };
    const born = date(cells.born, 'Born');
    if (born || cells.bornIn) b.event({ personId: p.id, type: 'birth', ...(born ? { date: born } : {}), ...(cells.bornIn ? { placeId: b.place(cells.bornIn) } : {}) });
    const died = date(cells.died, 'Died');
    if (died) b.event({ personId: p.id, type: 'death', date: died });
    if (cells.livesIn) b.event({ personId: p.id, type: 'residence', placeId: b.place(cells.livesIn) });
    for (const kind of ['phone', 'email'] as const) list(cells[kind] ?? '').forEach((v, i) => b.attribute(p.id, `contact.${kind}${i ? i + 1 : ''}`, v));
    if (cells.note) b.note(cells.note, p.id);
    if (p.person.sex === 'unknown' && !p.person.placeholder) report.unknownSexes.push({ personId: p.id, label: p.label, reason: 'not filled in' });
  }

  function names(p: P): void {
    const { cells, person } = p;
    if (person.placeholder) return;
    const female = person.sex === 'female';
    const husbands = female ? spousesOf(p).flatMap((s) => [s.cells.given, s.cells.otherGiven]).map((g) => fold(g ?? '').split(' ')[0]).filter(Boolean) : [];
    const make = (given = '', middle = '', surname = '', middleType: NamePartType, nickname = ''): NamePart[] =>
      ([['given', given], [middleType, middle], ['surname', surname], ['nickname', nickname]] as Array<[NamePartType, string]>).filter(([, v]) => v).map(([type, value]) => ({ type, value }));
    const script = (parts: NamePart[]): string => detectScript(parts.map((x) => x.value).join(' '));
    const taken = new Set<string>();
    const put = (kind: 'birth' | 'married', parts: NamePart[], variantOf?: Id): Id | undefined => {
      if (!parts.length) return undefined;
      const s = script(parts);
      const n = b.name({ personId: p.id, kind, script: s, parts, primary: !taken.has(s), ...(variantOf ? { variantOf } : {}) });
      taken.add(s);
      return n.id;
    };
    const maiden = female && (cells.maidenGiven || cells.maidenMiddle || cells.maidenSurname) ? make(cells.maidenGiven || cells.given, cells.maidenMiddle, cells.maidenSurname, 'father-name') : [];
    const byHusband = [cells.middle, cells.otherMiddle].some((m) => m && husbands.includes(fold(m).split(' ')[0] as string));
    const same = maiden.length > 0 && JSON.stringify(maiden) === JSON.stringify(make(cells.given, cells.middle, cells.surname, 'father-name'));
    const kind = (maiden.length && !same) || byHusband ? 'married' : 'birth';
    const middleType: NamePartType = kind === 'married' && (byHusband || fold(cells.middle ?? '') !== fold(cells.maidenMiddle ?? '')) ? 'husband-name' : 'father-name';
    const main = put(kind, make(cells.given, cells.middle, cells.surname, middleType, cells.nickname));
    const other = make(cells.otherGiven, cells.otherMiddle, cells.otherSurname, middleType);
    if (main && other.length && taken.has(script(other))) warn(`Row ${p.row}: the name in Marathi or Hindi is written in the same letters as the first one; it was kept as a second name.`);
    put(kind, other, main);
    if (!same) put('birth', maiden);
  }

  for (const { cells } of data.links) {
    const body = [cells.text, cells.link].filter(Boolean).join('\n');
    if (body) b.note(body, undefined, /admin/i.test(cells.who ?? '') ? 'admins' : undefined);
  }

  enforceTextLimits(b, warn);
  const problems = validateState(b.state);
  if (problems.length) throw new ImportError('The family in the spreadsheet breaks a rule of the tree', problems.map((x) => x.message));
  report.counts = { ...report.counts, ...stateCounts(b.state) };
  return { state: b.state, report };
}

const sheetRow = (sheet: string, row: number): string => `Sheet “${sheet}”, row ${row}`;

/** A list with one "Name" column: its words are the first, middle and last name. */
function splitFull(raw: SheetRow<PeopleColumn>['cells']): SheetRow<PeopleColumn>['cells'] {
  const { full, ...cells } = raw;
  if (!full || cells.given || isUnknownName(full)) return full && !cells.given ? { ...cells, given: full } : cells;
  const parts = splitFullName(collapse(full), cells.surname ? ['given', 'father-name'] : ['given', 'father-name', 'surname']);
  const of = (...types: NamePartType[]): string => parts.filter((x) => types.includes(x.type)).map((x) => x.value).join(' ');
  const middle = cells.middle ?? of('father-name', 'middle');
  const surname = cells.surname ?? of('surname');
  return { ...cells, given: of('given'), ...(middle ? { middle } : {}), ...(surname ? { surname } : {}) };
}

/** A birth date as a number to sort by, null when it says too little. */
function birthKey(text: string | undefined): number | null {
  const d = text ? readDate(text) : null;
  const a = d && approxOf(d);
  return a ? a.year * 10_000 + (a.month ?? 0) * 100 + (a.day ?? 0) : null;
}

/** Day first ("3/4/1950" is 3 April), as families in India write it. */
function readDate(text: string): FamilyDate | null {
  const d = parseFamilyDate(text, { numericOrder: 'dmy' });
  if (!d) return null;
  // A two-digit year would be a year of the Roman empire.
  if (d.parts.calendar === 'gregorian' && d.parts.year !== undefined && d.parts.year < 1000) return null;
  const { original, ...rest } = d;
  return d.parts.calendar === 'gregorian' && !d.qualifier && !d.rangeEnd ? rest : { ...rest, ...(original !== undefined ? { original } : {}) };
}
