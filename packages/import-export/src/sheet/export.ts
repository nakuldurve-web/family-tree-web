/**
 * From a tree to the family spreadsheet (./columns): what a family can read, print and edit in
 * Excel or Google Sheets, and import again. Not the whole tree: `leftOut` counts the records it
 * has no column for, and the JSON backup keeps everything.
 */
import { createGraph, type Id, type Name, type NamePart, type TreeState, type Union } from '@ft/core';
import { formatFamilyDate, parseFamilyDate, type FamilyDate } from '@ft/dates';
import { NO, SEX_NOT_KNOWN, UNKNOWN_NAME, WHO_WORDS, YES, type CoupleColumn, type LinkColumn, type PeopleColumn, type SheetData } from './columns';

export interface SheetExport {
  data: SheetData;
  people: number;
  leftOut: { photos: number; other: number };
}

const STATUS: Partial<Record<Union['status'], string>> = { current: 'Married', divorced: 'Divorced', separated: 'Separated', widowed: 'Widowed' };
const KIND: Partial<Record<Union['kind'], string>> = { engagement: 'Engaged', partnership: 'Partners' };
const MIDDLE = new Set<NamePart['type']>(['father-name', 'husband-name', 'middle', 'patronymic']);
/** A note's last line, when it is a web address and nothing else is. */
const LINK_AT_END = /^(?:([\s\S]*)\n)?(https?:\/\/\S+)$/;

const isActive = <T extends { deletedAt?: number }>(r: T | undefined): r is T => r !== undefined && r.deletedAt === undefined;
const live = <T extends { deletedAt?: number }>(o: Record<string, T>): T[] => Object.values(o).filter(isActive);
const compact = <K extends string>(cells: Record<K, string>): Partial<Record<K, string>> => Object.fromEntries(Object.entries(cells).filter(([, v]) => v !== '')) as Partial<Record<K, string>>;
const part = (n: Name | undefined, is: (t: NamePart['type']) => boolean): string => (n?.parts ?? []).filter((p) => is(p.type)).map((p) => p.value).join(' ');
const given = (n?: Name): string => part(n, (t) => t === 'given');
const middle = (n?: Name): string => part(n, (t) => MIDDLE.has(t));
const surname = (n?: Name): string => part(n, (t) => t === 'surname');
const KNOWN_PARTS = new Set<NamePart['type']>([...MIDDLE, 'given', 'surname', 'nickname']);

function dateText(d: FamilyDate | undefined): string {
  if (!d) return '';
  const text = formatFamilyDate(d, 'en');
  return d.original && !parseFamilyDate(text, { numericOrder: 'dmy' }) ? d.original : text;
}

export function toSheet(state: TreeState): SheetExport {
  const g = createGraph(state);
  const persons = live(state.persons);
  const alive = new Set(persons.map((p) => p.id));
  let other = 0;

  const namesOf = new Map<Id, Name[]>();
  for (const n of live(state.names)) if (alive.has(n.personId)) namesOf.set(n.personId, [...(namesOf.get(n.personId) ?? []), n]);
  const picked = new Map<Id, { main?: Name; other?: Name; maiden?: Name }>();
  for (const p of persons) {
    const all = namesOf.get(p.id) ?? [];
    const female = p.sex === 'female';
    // The name the tree shows: a woman's married one if she has it, otherwise the main one.
    const rank = (n: Name): number => (n.script === 'Latn' ? 0 : 8) + (n.kind === (female ? 'married' : 'birth') ? 0 : n.kind === (female ? 'birth' : 'married') ? 2 : 4) + (n.primary ? 0 : 1);
    const main = [...all].sort((a, b) => rank(a) - rank(b))[0];
    const second = main && all.find((n) => n !== main && n.script !== main.script && (n.variantOf === main.id || main.variantOf === n.id || n.kind === main.kind));
    const maiden = main && female && main.kind !== 'birth' ? all.filter((n) => n.kind === 'birth' && n !== second).sort((a, b) => Number(a.script !== main.script) - Number(b.script !== main.script))[0] : undefined;
    picked.set(p.id, { ...(main ? { main } : {}), ...(second ? { other: second } : {}), ...(maiden ? { maiden } : {}) });
    const used = [main, second, maiden].filter((n) => n !== undefined);
    other += all.length - used.length + used.reduce((sum, n) => sum + n.parts.filter((x) => !KNOWN_PARTS.has(x.type)).length, 0);
  }

  // Everyone after their parents' generation starts, brothers and sisters eldest first: the
  // import takes that order from the rows. Someone married within the family stays in their
  // own parents' place; a partner without parents here follows their husband or wife.
  const order: Id[] = [];
  const done = new Set<Id>();
  const birthParents = (id: Id): Id[] => g.parentsOf(id, ['birth']).map((x) => x.personId).filter((x) => alive.has(x));
  const partners = (id: Id): Array<{ personId: Id; union: Union }> =>
    g.spousesOf(id).filter((s) => alive.has(s.personId)).sort((a, b) => (a.union.order?.[id] ?? 99) - (b.union.order?.[id] ?? 99));
  function walk(root: Id): void {
    const stack = [root];
    while (stack.length) {
      const id = stack.pop() as Id;
      if (done.has(id)) continue;
      done.add(id);
      order.push(id);
      const next: Id[] = [];
      for (const s of partners(id)) if (birthParents(s.personId).length === 0) next.push(s.personId);
      for (const c of g.childrenOf(id, ['birth'])) if (alive.has(c.personId)) next.push(c.personId);
      stack.push(...next.reverse().filter((x) => !done.has(x)));
    }
  }
  const roots = persons.filter((p) => birthParents(p.id).length === 0);
  // A husband or wife who only married in is no beginning of a branch of their own.
  const startsBranch = (id: Id): boolean => !partners(id).some((s) => birthParents(s.personId).length > 0);
  for (const p of roots) if (startsBranch(p.id)) walk(p.id);
  for (const p of [...roots, ...persons]) walk(p.id);

  const no = new Map(order.map((id, i) => [id, i + 1]));
  const ref = (id: Id): string => {
    const n = picked.get(id)?.main;
    return [String(no.get(id)), given(n), surname(n)].filter(Boolean).join(' ').replace(/[;,\n]+/g, ' ');
  };

  const events = new Map<Id, TreeState['events'][string][]>();
  for (const e of live(state.events)) {
    const k = e.personId ?? e.unionId ?? '';
    events.set(k, [...(events.get(k) ?? []), e]);
  }
  const placeName = (id: Id | undefined): string => (id !== undefined && isActive(state.places[id]) ? (state.places[id]?.name ?? '') : '');
  const notes = live(state.notes);
  const contacts = new Map<Id, { phone: string[]; email: string[] }>();
  for (const a of live(state.attributes).sort((x, y) => (x.key.length - y.key.length || (x.key < y.key ? -1 : 1)))) {
    const kind = /^contact\.(phone|email)\d*$/.exec(a.key)?.[1] as 'phone' | 'email' | undefined;
    if (!alive.has(a.personId)) continue;
    if (!kind) other++;
    else {
      const c = contacts.get(a.personId) ?? { phone: [], email: [] };
      c[kind].push(String(a.value ?? ''));
      contacts.set(a.personId, c);
    }
  }

  const people: SheetData['people'] = order.map((id, i) => {
    const p = state.persons[id] as TreeState['persons'][string];
    const { main, other: second, maiden } = picked.get(id) ?? {};
    const parents = g.parentsOf(id, ['birth']).filter((x) => alive.has(x.personId));
    const father = parents.find((x) => state.persons[x.personId]?.sex === 'male') ?? parents.find((x) => state.persons[x.personId]?.sex !== 'female');
    const mother = parents.find((x) => x !== father);
    const adoptive = g.parentsOf(id, ['adoptive', 'dattak']).filter((x) => alive.has(x.personId));
    const mine = events.get(id) ?? [];
    const birth = mine.find((e) => e.type === 'birth');
    const death = mine.find((e) => e.type === 'death');
    const home = mine.filter((e) => e.type === 'residence' && e.placeId !== undefined).at(-1);
    other += mine.length - [birth, death, home].filter(Boolean).length + (death?.placeId !== undefined ? 1 : 0);
    const own = notes.filter((n) => n.personId === id);
    // A note only some may see would be there for everyone after an import.
    const open = own.filter((n) => n.audience === undefined || n.audience === 'members');
    other += own.length - open.length;
    const unnamed = p.placeholder === true || !main;
    const c = contacts.get(id);
    return {
      row: i + 2,
      cells: compact<PeopleColumn>({
        no: String(i + 1),
        given: unnamed ? UNKNOWN_NAME : given(main) || UNKNOWN_NAME,
        middle: middle(main),
        surname: surname(main),
        sex: p.sex === 'unknown' ? SEX_NOT_KNOWN : p.sex === 'male' ? 'Male' : p.sex === 'female' ? 'Female' : 'Other',
        father: father ? ref(father.personId) : '',
        mother: mother ? ref(mother.personId) : '',
        spouse: partners(id).map((s) => ref(s.personId)).join('; '),
        living: p.living === 'living' ? YES : p.living === 'deceased' ? NO : '',
        born: dateText(birth?.date),
        died: dateText(death?.date),
        livesIn: placeName(home?.placeId),
        bornIn: placeName(birth?.placeId),
        maidenGiven: maiden && given(maiden) !== given(main) ? given(maiden) : '',
        maidenMiddle: middle(maiden),
        maidenSurname: surname(maiden),
        nickname: part(main, (t) => t === 'nickname'),
        phone: c?.phone.join('; ') ?? '',
        email: c?.email.join('; ') ?? '',
        note: open.map((n) => n.body).join('\n'),
        otherGiven: given(second),
        otherMiddle: middle(second),
        otherSurname: surname(second),
        adoptive: adoptive.map((x) => ref(x.personId)).join('; '),
        full: '',
      }),
    };
  });

  const couples: SheetData['couples'] = [];
  const unions = live(state.unions).filter((u) => u.partners.every((x) => alive.has(x)));
  // By the first partner's row, their marriages in order: the import takes the order from the rows.
  unions.sort((a, b) => {
    const [x, y] = [a, b].map((u) => Math.min(...u.partners.map((p) => no.get(p) as number))) as [number, number];
    const at = order[x - 1] as Id;
    return x - y || (a.order?.[at] ?? 99) - (b.order?.[at] ?? 99);
  });
  for (const u of unions) {
    const mine = events.get(u.id) ?? [];
    const wedding = mine.find((e) => e.type === 'marriage');
    other += mine.length - (wedding ? 1 : 0) + (u.end ? 1 : 0);
    const [a, b] = [...u.partners].sort((x, y) => (no.get(x) as number) - (no.get(y) as number)) as [Id, Id];
    const status = u.status === 'current' ? (KIND[u.kind] ?? STATUS.current) : STATUS[u.status];
    couples.push({ row: couples.length + 2, cells: compact<CoupleColumn>({ a: ref(a), b: ref(b), on: dateText(wedding?.date ?? u.start), place: placeName(wedding?.placeId), status: status ?? '' }) });
  }

  const links: SheetData['links'] = [];
  for (const n of notes.filter((x) => x.personId === undefined)) {
    if (n.audience !== undefined && n.audience !== 'members' && n.audience !== 'admins') {
      other++;
      continue;
    }
    const m = LINK_AT_END.exec(n.body.trim());
    links.push({ row: links.length + 2, cells: compact<LinkColumn>({ text: m ? (m[1] ?? '').trim() : n.body, link: m?.[2] ?? '', who: WHO_WORDS[n.audience === 'admins' ? 1 : 0] }) });
  }

  other += live(state.ties).length + live(state.termOverrides).length;
  other += live(state.parentLinks).filter((l) => l.kind !== 'birth' && l.kind !== 'adoptive' && l.kind !== 'dattak').length;
  return { data: { people, couples, links, warnings: [] }, people: persons.filter((p) => !p.placeholder).length, leftOut: { photos: live(state.media).length, other } };
}
