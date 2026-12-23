/**
 * "Tidy up": the gaps an import (above all the old family website's spreadsheet) leaves in a
 * tree, found in the tree as it is now (not in an import's warnings), so the list also works
 * for a tree imported long ago, and the ops that fill them in.
 *
 * Sections:
 * - sex: people whose sex is unknown. Context is their parents, spouses and children; the
 *   only hint is a spouse of known sex, shown as a label and never applied by itself. Nothing
 *   is guessed from names.
 * - names: names whose parts hold brackets ("Kamala Joshi (Kulkarni)"), a one-word nickname
 *   (where the old site's single bracketed word went, often a maiden or married surname), a
 *   middle name of several words (a long name split by guesswork), or an alternative name
 *   whose surname differs from the main one (a birth or married name stored as "alias").
 *   Each comes with a proposed split into birth / married names that the user can edit.
 * - marriages: couples whose union is still 'current' (the old site recorded no status).
 * - living: people whose living status is unknown, or 'living' with a death date or a birth
 *   more than a century ago; oldest generations first.
 * - birth: people with no birth date; youngest generations first (those are the easiest to
 *   know), brothers and sisters together. Nobody whose dates the tree's settings hide from the viewer
 *   is listed. (An admin's override on one person is not in an editor's copy, by design, so
 *   there a hidden date does look missing; owners and admins see every date.)
 * - places: person notes that are just a town ("Pune"), to become a residence ("Lives in")
 *   event at a place (an existing place of that name is reused), the note deleted, in one op.
 *
 * Pure: the caller passes the (projected) state; ids and time come from the OpCtx.
 * Which actions a user may take is decided by core's authorize on the op itself (`canApply`).
 */
import { authorize, createVisibility, type Id, type LifeEvent, type NameKind, type NamePart, type NamePartType, type OpBody, type Role, type TreeState, type UnionStatus, type UserId } from '@ft/core';
import type { GregorianDay } from '@ft/dates';
import { detectScript, splitFullName } from '@ft/names';
import { eventOf, toFamilyDate, yearOf, type DateInput } from './dates';
import { BuildError, eventChange, primaryNameOf, type OpCtx } from './ops';
import { canEditOthers } from './roles';

export type TidySection = 'sex' | 'names' | 'marriages' | 'living' | 'birth' | 'places';
export const TIDY_SECTIONS: readonly TidySection[] = ['sex', 'names', 'marriages', 'living', 'birth', 'places'];

/** Owners, admins and editors tidy up (they edit anyone directly; core still decides each op). */
export const canTidy = (role: Role | null): boolean => canEditOthers(role);

/** Whether core lets `userId` apply `body` directly (not as a suggestion) in this state. */
export function canApply(state: TreeState, userId: UserId, body: OpBody, today?: GregorianDay): boolean {
  return authorize(state, userId, body, today).kind === 'allow';
}

// ───────────── items ─────────────

export interface SexItem {
  section: 'sex';
  key: string;
  personId: Id;
  parents: Id[];
  spouses: Id[];
  children: Id[];
  /** Every spouse of known sex has this sex (a label only: "spouse is male"). */
  spouseSex?: 'male' | 'female';
}

/** One name of a proposal. `nameId` names an existing record to change; without it the name is new. */
export interface ProposedName {
  nameId?: Id;
  kind: NameKind;
  given: string;
  middle: string;
  /** Part type of `middle` (father's or husband's given name in Marathi naming, or a plain middle name). */
  middleType: NamePartType;
  surname: string;
  nickname: string;
}

export type NameReason = 'brackets' | 'nickname' | 'mis-split' | 'alias-kind';

export interface NameProposal {
  /** 'split': birth and married names; 'nickname': keep the word as a nickname; 'kinds': set the kinds; 'one': keep one name. */
  id: 'split' | 'nickname' | 'kinds' | 'one';
  names: ProposedName[];
}

export interface NameItem {
  section: 'names';
  key: string;
  personId: Id;
  nameId: Id;
  reason: NameReason;
  /** The name as written now. */
  text: string;
  /** First is the default. */
  proposals: NameProposal[];
}

export interface MarriageItem {
  section: 'marriages';
  key: string;
  unionId: Id;
  partners: [Id, Id];
  /** Partners already marked deceased. */
  deceased: Id[];
}

export interface LivingItem {
  section: 'living';
  key: string;
  personId: Id;
  living: 'living' | 'unknown';
  reason: 'unknown' | 'old' | 'death-date';
  birthYear?: number;
  deathYear?: number;
  /** Generations above in the tree (a married-in spouse counts as their partner's generation). */
  generation: number;
  descendants: number;
}

export interface BirthItem {
  section: 'birth';
  key: string;
  personId: Id;
  parents: Id[];
  spouses: Id[];
}

export interface PlaceItem {
  section: 'places';
  key: string;
  noteId: Id;
  personId: Id;
  /** The place name, as it will be stored. */
  place: string;
  /** A place of that name the tree already has. */
  placeId?: Id;
  /** The person already has a residence event there: only the note goes. */
  already: boolean;
}

export type TidyItem = SexItem | NameItem | MarriageItem | LivingItem | BirthItem | PlaceItem;

export interface TidyList {
  sex: SexItem[];
  names: NameItem[];
  marriages: MarriageItem[];
  living: LivingItem[];
  birth: BirthItem[];
  places: PlaceItem[];
}

// ───────────── reading the state ─────────────

const active = <T extends { deletedAt?: number }>(r: T | undefined): r is T => !!r && r.deletedAt === undefined;
const clean = (s: string | undefined): string => (s ?? '').replace(/\s+/gu, ' ').trim();
const fold = (s: string): string => clean(s).replace(/\./g, '').toLowerCase();
const words = (s: string): string[] => clean(s).split(' ').filter(Boolean);

interface Index {
  state: TreeState;
  parents: Map<Id, Id[]>;
  children: Map<Id, Id[]>;
  spouses: Map<Id, Id[]>;
  real: (id: Id) => boolean;
}

function indexOf(state: TreeState): Index {
  const ok = (id: Id) => active(state.persons[id]);
  const push = (m: Map<Id, Id[]>, k: Id, v: Id) => {
    const l = m.get(k);
    if (!l) m.set(k, [v]);
    else if (!l.includes(v)) l.push(v);
  };
  const parents = new Map<Id, Id[]>();
  const children = new Map<Id, Id[]>();
  const spouses = new Map<Id, Id[]>();
  for (const l of Object.values(state.parentLinks)) {
    if (!active(l) || !ok(l.childId) || !ok(l.parentId)) continue;
    push(parents, l.childId, l.parentId);
    push(children, l.parentId, l.childId);
  }
  for (const u of Object.values(state.unions)) {
    if (!active(u) || u.kind === 'engagement' || !ok(u.partners[0]) || !ok(u.partners[1])) continue;
    push(spouses, u.partners[0], u.partners[1]);
    push(spouses, u.partners[1], u.partners[0]);
  }
  for (const m of [parents, children, spouses]) for (const l of m.values()) l.sort();
  return { state, parents, children, spouses, real: (id) => ok(id) && !state.persons[id]?.placeholder };
}

/** Generations above each person (longest chain of parents in the tree), aligned across couples. */
function generations(ix: Index): (id: Id) => number {
  const depth = new Map<Id, number>();
  const visiting = new Set<Id>();
  const up = (id: Id): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let d = 0;
    for (const p of ix.parents.get(id) ?? []) d = Math.max(d, up(p) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  return (id) => Math.max(up(id), ...(ix.spouses.get(id) ?? []).map(up));
}

function descendantCount(ix: Index, id: Id): number {
  const seen = new Set<Id>();
  const stack = [...(ix.children.get(id) ?? [])];
  while (stack.length) {
    const c = stack.pop() as Id;
    if (seen.has(c) || c === id) continue;
    seen.add(c);
    stack.push(...(ix.children.get(c) ?? []));
  }
  return seen.size;
}

function eventsByPerson(state: TreeState): Map<Id, LifeEvent[]> {
  const out = new Map<Id, LifeEvent[]>();
  for (const e of Object.values(state.events)) {
    if (!active(e) || e.personId === undefined) continue;
    const l = out.get(e.personId);
    if (l) l.push(e);
    else out.set(e.personId, [e]);
  }
  for (const l of out.values()) l.sort((a, b) => (a.id < b.id ? -1 : 1));
  return out;
}

// ───────────── place-like notes ─────────────

/** Longest note body taken for a place name. */
export const PLACE_NOTE_MAX = 40;

/**
 * A note body that is only a place: short (at most 4 words, 40 characters), letters (any
 * script), spaces, commas, hyphens and apostrophes only. No digits (phones, years, PIN codes),
 * no sentence punctuation, no web or email addresses, a single line.
 */
export function isPlaceLike(body: string): boolean {
  const s = (body ?? '').trim();
  if (s === '' || s.length > PLACE_NOTE_MAX || /[\r\n]/.test(s)) return false;
  if (!/^[\p{L}\p{M}][\p{L}\p{M} ,'’-]*$/u.test(s)) return false;
  const w = s.split(/[\s,]+/u).filter(Boolean);
  if (w.length === 0 || w.length > 4) return false;
  // "www" or "http" written without punctuation are still addresses, not places.
  return !w.some((x) => /^(https?|www)$/i.test(x));
}

/** The place name a place-like note becomes ("pune ," → "pune"; spaces collapsed). */
export function placeNameOf(body: string): string {
  return clean(body).replace(/^[\s,'’-]+|[\s,'’-]+$/gu, '');
}

const placeKey = (s: string): string => clean(s).toLocaleLowerCase();

/** An active place whose name matches (case- and whitespace-insensitive), lowest id first. */
export function findPlace(state: TreeState, name: string): Id | undefined {
  const k = placeKey(name);
  return Object.values(state.places)
    .filter((p) => active(p) && placeKey(p.name) === k)
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0]?.id;
}

// ───────────── names ─────────────

const BRACKET_PAIRS = /\(([^()]*)\)|\[([^[\]]*)\]|<([^<>]*)>|（([^（）]*)）/u;
const BRACKET_CHARS = /[()[\]<>（）]/u;
const OPENERS = /[([<（]/u;

export interface BracketSplit {
  /** The text outside brackets (spaces collapsed). */
  outside: string;
  /** Each bracketed text, trimmed, in order; empty brackets are left out. */
  inside: string[];
}

/**
 * Splits "Kamala Joshi (Kulkarni)" into outside "Kamala Joshi" and inside ["Kulkarni"].
 * Handles (…), […], <…> and full-width brackets, nested brackets, and an opening bracket that
 * is never closed (the rest of the text counts as inside); stray closing brackets are dropped.
 */
export function splitBrackets(text: string): BracketSplit {
  const inside: string[] = [];
  let rest = clean(text);
  for (let i = 0; i < 20; i++) {
    const m = BRACKET_PAIRS.exec(rest);
    if (!m) break;
    const inner = clean(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
    // Inner brackets are found first; text around them belongs to the outer group.
    if (inner && !BRACKET_CHARS.test(inner)) inside.push(inner);
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
  }
  const open = rest.search(OPENERS);
  if (open >= 0) {
    const tail = clean(rest.slice(open + 1).replace(new RegExp(BRACKET_CHARS.source, 'gu'), ' '));
    if (tail) inside.push(tail);
    rest = rest.slice(0, open);
  }
  return { outside: clean(rest.replace(new RegExp(BRACKET_CHARS.source, 'gu'), ' ')), inside };
}

const BIRTH_MARKERS = new Set(['née', 'nee', 'neé', 'born', 'maiden']);
const ALIAS_MARKERS = new Set(['urf', 'alias', 'aka']);

const MIDDLE_TYPES: ReadonlySet<NamePartType> = new Set(['middle', 'father-name', 'husband-name', 'patronymic']);
/** Parts a proposal edits; every other part (honorifics, titles, suffixes …) stays with the first name. */
const EDITED_TYPES: ReadonlySet<NamePartType> = new Set(['given', 'surname', 'nickname', ...MIDDLE_TYPES]);

export function middleTypeFor(kind: NameKind): NamePartType {
  return kind === 'birth' ? 'father-name' : kind === 'married' ? 'husband-name' : 'middle';
}

const part = (parts: NamePart[], type: NamePartType): string => clean(parts.filter((p) => p.type === type).map((p) => p.value).join(' '));
const middleOf = (parts: NamePart[]): { value: string; type?: NamePartType } => {
  const ms = parts.filter((p) => MIDDLE_TYPES.has(p.type));
  return { value: clean(ms.map((p) => p.value).join(' ')), ...(ms[0] ? { type: ms[0].type } : {}) };
};

function proposedOf(parts: NamePart[], kind: NameKind, nameId?: Id): ProposedName {
  const m = middleOf(parts);
  return {
    ...(nameId !== undefined ? { nameId } : {}),
    kind,
    given: part(parts, 'given'),
    middle: m.value,
    middleType: m.type ?? middleTypeFor(kind),
    surname: part(parts, 'surname'),
    nickname: part(parts, 'nickname'),
  };
}

const newName = (kind: NameKind, given: string, surname: string, middle = ''): ProposedName => ({
  kind,
  given: clean(given),
  middle: clean(middle),
  middleType: middleTypeFor(kind),
  surname: clean(surname),
  nickname: '',
});

/** "Kamala Vinayak Joshi (Dada)": the parts as one line, nickname in brackets. */
export function formatProposed(n: ProposedName): string {
  const main = [n.given, n.middle, n.surname].map(clean).filter(Boolean).join(' ');
  return n.nickname ? `${main} (${clean(n.nickname)})`.trim() : main;
}

interface NameCtx {
  ix: Index;
  /** Folded surnames of active names, with how many names use each. */
  surnames: Map<string, number>;
}

/** The main surname of each of the person's spouses or parents. */
function surnamesOf(ix: Index, ids: Id[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const n = primaryNameOf(ix.state, id);
    const s = n ? part(n.parts, 'surname') : '';
    if (s) out.push(fold(s));
  }
  return out;
}

function givensOf(ix: Index, ids: Id[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const n = primaryNameOf(ix.state, id);
    const g = n ? part(n.parts, 'given') : '';
    if (g) out.push(fold(g));
  }
  return out;
}

/**
 * Which of two names of a person is the married one: the husband's given name as middle name
 * (2) and his surname (1) count for married, a parent's surname against. On a tie, someone with
 * parents in the tree is listed under their birth name (a daughter of the family), anyone else
 * under their married name (married in). Returns 0 or 1.
 */
function marriedOneOf(ix: Index, personId: Id, a: ProposedName, b: ProposedName): 0 | 1 {
  const spouses = ix.spouses.get(personId) ?? [];
  const parents = ix.parents.get(personId) ?? [];
  const sp = surnamesOf(ix, spouses);
  const sg = givensOf(ix, spouses);
  const ps = surnamesOf(ix, parents);
  const score = (n: ProposedName): number =>
    (n.middle && sg.includes(fold(n.middle)) ? 2 : 0) + (n.surname && sp.includes(fold(n.surname)) ? 1 : 0) - (n.surname && ps.includes(fold(n.surname)) ? 1 : 0);
  const sa = score(a);
  const sb = score(b);
  if (sa !== sb) return sa > sb ? 0 : 1;
  return parents.length > 0 ? 1 : 0;
}

/**
 * Sets the kinds of a pair (married / birth) when the person has a spouse; otherwise the second
 * is an alias. A man keeps his name when he marries, so his second name is never a married one.
 */
function assignKinds(ix: Index, personId: Id, first: ProposedName, second: ProposedName): void {
  if ((ix.spouses.get(personId) ?? []).length === 0 || ix.state.persons[personId]?.sex === 'male') {
    second.kind = 'alias';
    second.middleType = middleTypeFor('alias');
    return;
  }
  const married = marriedOneOf(ix, personId, first, second);
  const set = (n: ProposedName, kind: NameKind) => {
    if (MIDDLE_TYPES.has(n.middleType) && (n.middleType === middleTypeFor(n.kind) || !n.middle)) n.middleType = middleTypeFor(kind);
    n.kind = kind;
  };
  set(first, married === 0 ? 'married' : 'birth');
  set(second, married === 0 ? 'birth' : 'married');
}

function nameText(parts: NamePart[]): string {
  return clean(parts.map((p) => (p.type === 'nickname' && !BRACKET_CHARS.test(p.value) ? `(${p.value})` : p.value)).join(' '));
}

function bracketItem(nc: NameCtx, nameId: Id): NameItem | null {
  const { ix } = nc;
  const rec = ix.state.names[nameId];
  if (!rec) return null;
  // The first name: every part without its bracketed text.
  const kept: NamePart[] = [];
  const groups: Array<{ text: string; from: NamePartType }> = [];
  for (const p of rec.parts) {
    if (!BRACKET_CHARS.test(p.value)) {
      kept.push(p);
      continue;
    }
    const sp = splitBrackets(p.value);
    if (sp.outside) kept.push({ type: p.type, value: sp.outside });
    for (const g of sp.inside) groups.push({ text: g, from: p.type });
  }
  let first = proposedOf(kept, rec.kind, rec.id);
  // A whole name typed into one field: split it as given / middle / surname.
  if (!first.surname && !first.middle && words(first.given).length >= 2) {
    for (const x of splitFullName(first.given, ['given', 'middle', 'surname'])) {
      if (x.type === 'given') first.given = x.value;
      else if (x.type === 'surname') first.surname = x.value;
      else first.middle = clean(`${first.middle} ${x.value}`);
    }
    first.middleType = middleTypeFor(rec.kind);
  }
  const others: Array<{ name: ProposedName; marker: 'birth' | 'alias' | null }> = [];
  const nicknames: string[] = first.nickname ? [first.nickname] : [];
  let surnameWord: string | undefined;
  for (const g of groups) {
    let w = words(g.text);
    const m = w[0]?.toLowerCase().replace(/\.$/, '') ?? '';
    const marker = BIRTH_MARKERS.has(m) ? 'birth' : ALIAS_MARKERS.has(m) ? 'alias' : null;
    if (marker && w.length > 1) w = w.slice(1);
    if (w.length === 1) {
      const word = w[0] as string;
      const isSurname = marker === 'birth' || (marker === null && (g.from === 'surname' || (g.from !== 'given' && (nc.surnames.get(fold(word)) ?? 0) > 0)));
      if (isSurname) {
        others.push({ name: newName(marker ?? 'alias', first.given, word), marker });
        surnameWord ??= word;
      } else nicknames.push(word);
      continue;
    }
    const alt = newName(marker ?? 'alias', '', '');
    for (const x of splitFullName(w.join(' '), ['given', 'middle', 'surname'])) {
      if (x.type === 'given') alt.given = x.value;
      else if (x.type === 'surname') alt.surname = x.value;
      else alt.middle = clean(`${alt.middle} ${x.value}`);
    }
    others.push({ name: alt, marker });
  }
  first = { ...first, nickname: clean(nicknames.join(' ')) };
  const lead = others[0];
  if (lead?.marker === null) assignKinds(ix, rec.personId, first, lead.name);
  else if (lead?.marker === 'birth' && first.kind === 'birth') {
    first.kind = 'married';
    if (first.middleType === 'father-name') first.middleType = 'husband-name';
  }
  const proposals: NameProposal[] = [{ id: others.length ? 'split' : 'one', names: [first, ...others.map((o) => o.name)] }];
  // A lone bracketed word may be a nickname after all.
  if (surnameWord !== undefined && others.length === 1) {
    proposals.push({ id: 'nickname', names: [{ ...proposedOf(kept, rec.kind, rec.id), nickname: clean([...nicknames, surnameWord].join(' ')) }] });
  }
  return { section: 'names', key: `name:${rec.id}`, personId: rec.personId, nameId: rec.id, reason: 'brackets', text: nameText(rec.parts), proposals };
}

function nicknameItem(nc: NameCtx, nameId: Id): NameItem | null {
  const { ix } = nc;
  const rec = ix.state.names[nameId];
  if (!rec) return null;
  const nick = part(rec.parts, 'nickname');
  if (words(nick).length !== 1) return null;
  const keep = proposedOf(rec.parts, rec.kind, rec.id);
  const first: ProposedName = { ...keep, nickname: '' };
  const other = newName('alias', first.given, nick);
  assignKinds(ix, rec.personId, first, other);
  const split: NameProposal = { id: 'split', names: [first, other] };
  const asNick: NameProposal = { id: 'nickname', names: [keep] };
  // Another name in the tree has it as a surname: most likely a surname here too.
  const surnameLike = (nc.surnames.get(fold(nick)) ?? 0) > 0;
  const man = ix.state.persons[rec.personId]?.sex === 'male';
  if (man && !surnameLike) return null; // "Anant Joshi (Dada)": nothing to ask.
  return {
    section: 'names',
    key: `name:${rec.id}`,
    personId: rec.personId,
    nameId: rec.id,
    reason: 'nickname',
    text: nameText(rec.parts),
    proposals: surnameLike && !man ? [split, asNick] : [asNick, split],
  };
}

function misSplitItem(nc: NameCtx, nameId: Id): NameItem | null {
  const { ix } = nc;
  const rec = ix.state.names[nameId];
  if (!rec) return null;
  const cur = proposedOf(rec.parts, rec.kind, rec.id);
  const mw = words(cur.middle);
  if (mw.length < 2 || !cur.given) return null;
  const first: ProposedName = { ...cur, middle: mw.slice(0, -1).join(' ') };
  const other = newName('alias', cur.given, mw[mw.length - 1] as string);
  if (!cur.surname) {
    first.surname = mw[mw.length - 1] as string;
    first.middle = mw.slice(0, -1).join(' ');
    return { section: 'names', key: `name:${rec.id}`, personId: rec.personId, nameId: rec.id, reason: 'mis-split', text: nameText(rec.parts), proposals: [{ id: 'one', names: [first] }] };
  }
  assignKinds(ix, rec.personId, first, other);
  return {
    section: 'names',
    key: `name:${rec.id}`,
    personId: rec.personId,
    nameId: rec.id,
    reason: 'mis-split',
    text: nameText(rec.parts),
    proposals: [
      { id: 'split', names: [first, other] },
      { id: 'one', names: [cur] },
    ],
  };
}

function aliasKindItem(nc: NameCtx, nameId: Id): NameItem | null {
  const { ix } = nc;
  const rec = ix.state.names[nameId];
  if (!rec || rec.kind !== 'alias' || rec.variantOf !== undefined || rec.primary) return null;
  if ((ix.spouses.get(rec.personId) ?? []).length === 0 || ix.state.persons[rec.personId]?.sex === 'male') return null;
  const main = primaryNameOf(ix.state, rec.personId);
  if (!main || main.id === rec.id || main.kind === 'alias') return null;
  const alt = proposedOf(rec.parts, rec.kind, rec.id);
  const first = proposedOf(main.parts, main.kind, main.id);
  if (!alt.surname || !first.surname || fold(alt.surname) === fold(first.surname)) return null;
  const a = { ...first };
  const b = { ...alt };
  assignKinds(ix, rec.personId, a, b);
  return { section: 'names', key: `name:${rec.id}`, personId: rec.personId, nameId: rec.id, reason: 'alias-kind', text: nameText(rec.parts), proposals: [{ id: 'kinds', names: [b, a] }] };
}

function nameItems(ix: Index): NameItem[] {
  const names = Object.values(ix.state.names).filter((n) => active(n) && ix.real(n.personId));
  const surnames = new Map<string, number>();
  for (const n of names) {
    const s = part(n.parts, 'surname');
    if (s) for (const w of splitBrackets(s).outside.split(' ').filter(Boolean)) surnames.set(fold(w), (surnames.get(fold(w)) ?? 0) + 1);
  }
  const nc: NameCtx = { ix, surnames };
  const out: NameItem[] = [];
  for (const n of names.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    let item: NameItem | null = null;
    if (n.parts.some((p) => BRACKET_CHARS.test(p.value))) item = bracketItem(nc, n.id);
    else if (n.parts.some((p) => MIDDLE_TYPES.has(p.type) && words(p.value).length >= 2)) item = misSplitItem(nc, n.id);
    else if (n.parts.some((p) => p.type === 'nickname')) item = nicknameItem(nc, n.id);
    else item = aliasKindItem(nc, n.id);
    if (item) out.push(item);
  }
  return out;
}

// ───────────── the list ─────────────

/** Today's date in UTC (the day core projects and authorizes with by default). */
export function todayUtc(now = new Date()): GregorianDay {
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
}

export interface FindOptions {
  /** The viewer: decides whose notes may move (the town must stay visible to the same people). */
  userId: UserId;
  today: GregorianDay;
}

/** Everything to tidy in `state` (the viewer's projection), each section in working order. */
export function findTidyItems(state: TreeState, opts: FindOptions): TidyList {
  const ix = indexOf(state);
  const gen = generations(ix);
  const events = eventsByPerson(state);
  const firstEvent = (id: Id, type: LifeEvent['type']) => events.get(id)?.find((e) => e.type === type);
  const people = Object.values(state.persons)
    .filter((p) => active(p) && !p.placeholder)
    .map((p) => p.id);
  const desc = new Map<Id, number>();
  const descOf = (id: Id): number => {
    let n = desc.get(id);
    if (n === undefined) desc.set(id, (n = descendantCount(ix, id)));
    return n;
  };
  const birthYear = (id: Id) => yearOf(firstEvent(id, 'birth')?.date);
  /** Oldest generations first, then most descendants, then earliest birth. */
  const byAge = (a: Id, b: Id): number =>
    gen(a) - gen(b) || descOf(b) - descOf(a) || (birthYear(a) ?? 9999) - (birthYear(b) ?? 9999) || (a < b ? -1 : a > b ? 1 : 0);

  // Sex
  const sex: SexItem[] = people
    .filter((id) => state.persons[id]?.sex === 'unknown')
    .sort(byAge)
    .map((id): SexItem => {
      const spouses = (ix.spouses.get(id) ?? []).filter(ix.real);
      const known = new Set(spouses.map((s) => state.persons[s]?.sex).filter((s): s is 'male' | 'female' => s === 'male' || s === 'female'));
      return {
        section: 'sex',
        key: `sex:${id}`,
        personId: id,
        parents: (ix.parents.get(id) ?? []).filter(ix.real),
        spouses,
        children: (ix.children.get(id) ?? []).filter(ix.real),
        ...(known.size === 1 ? { spouseSex: [...known][0] as 'male' | 'female' } : {}),
      };
    });

  // Marriages
  const marriages: MarriageItem[] = Object.values(state.unions)
    .filter((u) => active(u) && u.status === 'current' && u.kind !== 'engagement' && u.partners.every((p) => ix.real(p)))
    .map((u): MarriageItem => ({
      section: 'marriages',
      key: `union:${u.id}`,
      unionId: u.id,
      partners: [u.partners[0], u.partners[1]],
      deceased: u.partners.filter((p) => state.persons[p]?.living === 'deceased'),
    }))
    .sort((a, b) => byAge(a.partners.slice().sort(byAge)[0] as Id, b.partners.slice().sort(byAge)[0] as Id) || (a.unionId < b.unionId ? -1 : 1));

  // Living or deceased
  const centuryAgo = opts.today.year - 100;
  const living: LivingItem[] = [];
  for (const id of people) {
    const p = state.persons[id];
    if (!p || p.living === 'deceased' || p.claimedBy !== undefined) continue;
    const by = birthYear(id);
    const death = firstEvent(id, 'death');
    const reason: LivingItem['reason'] | null = death ? 'death-date' : p.living === 'unknown' ? 'unknown' : by !== undefined && by <= centuryAgo ? 'old' : null;
    if (!reason) continue;
    const dy = yearOf(death?.date);
    living.push({
      section: 'living',
      key: `living:${id}`,
      personId: id,
      living: p.living,
      reason,
      ...(by !== undefined ? { birthYear: by } : {}),
      ...(dy !== undefined ? { deathYear: dy } : {}),
      generation: gen(id),
      descendants: descOf(id),
    });
  }
  living.sort((a, b) => byAge(a.personId, b.personId));

  const vis = createVisibility(state, opts.userId, opts.today);

  // Birth dates (someone else's claimed person fills in their own)
  const birth: BirthItem[] = people
    .filter((id) => {
      const by = state.persons[id]?.claimedBy;
      return (by === undefined || by === opts.userId) && !events.get(id)?.some((e) => e.type === 'birth' && e.date) && vis.canSee(id, 'dates');
    })
    .map((id): BirthItem => ({
      section: 'birth',
      key: `birth:${id}`,
      personId: id,
      parents: (ix.parents.get(id) ?? []).filter(ix.real),
      spouses: (ix.spouses.get(id) ?? []).filter(ix.real),
    }));
  const family = (x: BirthItem) => x.parents.slice().sort()[0] ?? `~${x.personId}`;
  birth.sort((a, b) => gen(b.personId) - gen(a.personId) || (family(a) < family(b) ? -1 : family(a) > family(b) ? 1 : byAge(a.personId, b.personId)));

  // Lives in
  const same = (pid: Id) => JSON.stringify(vis.audienceFor(pid, 'notes')) === JSON.stringify(vis.audienceFor(pid, 'places'));
  const places: PlaceItem[] = [];
  for (const n of Object.values(state.notes).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (!active(n) || n.personId === undefined || !ix.real(n.personId) || n.audience !== undefined || !isPlaceLike(n.body)) continue;
    if (!same(n.personId)) continue;
    const place = placeNameOf(n.body);
    const placeId = findPlace(state, place);
    const already = placeId !== undefined && (events.get(n.personId) ?? []).some((e) => e.type === 'residence' && e.placeId === placeId);
    places.push({ section: 'places', key: `note:${n.id}`, noteId: n.id, personId: n.personId, place, ...(placeId ? { placeId } : {}), already });
  }

  return { sex, names: nameItems(ix), marriages, living, birth, places };
}

// ───────────── skipped and done (on this device) ─────────────

/**
 * Items the user skipped, or settled without a change (a marriage confirmed as current, a
 * nickname kept), per user and tree on this device. Nothing about them reaches the tree.
 */
export interface TidyMarks {
  skipped: string[];
  done: string[];
}

export const marksKey = (userId: UserId, treeId: string): string => `ft.tidy.${userId}.${treeId}`;

export function readMarks(storage: Pick<Storage, 'getItem'> | undefined, userId: UserId, treeId: string): TidyMarks {
  try {
    const raw = storage?.getItem(marksKey(userId, treeId));
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 20_000) : []);
      return { skipped: strs(o.skipped), done: strs(o.done) };
    }
  } catch {
    // Unreadable: start again.
  }
  return { skipped: [], done: [] };
}

export function writeMarks(storage: Pick<Storage, 'setItem'> | undefined, userId: UserId, treeId: string, marks: TidyMarks): void {
  try {
    storage?.setItem(marksKey(userId, treeId), JSON.stringify(marks));
  } catch {
    // Storage full or disabled: remembered for this visit only.
  }
}

/** Items still to look at: neither skipped nor settled. */
export function openItems<T extends { key: string }>(items: readonly T[], marks: TidyMarks): T[] {
  const hidden = new Set([...marks.skipped, ...marks.done]);
  return items.filter((x) => !hidden.has(x.key));
}

export type TidyCounts = Record<TidySection, number>;

/** Items left per section, in display order. */
export function tidyCounts(list: TidyList, marks: TidyMarks): TidyCounts {
  return Object.fromEntries(TIDY_SECTIONS.map((s) => [s, openItems<{ key: string }>(list[s], marks).length])) as TidyCounts;
}

export function tidyCount(list: TidyList, marks: TidyMarks): number {
  return Object.values(tidyCounts(list, marks)).reduce((n, c) => n + c, 0);
}

// ───────────── ops ─────────────

const genId = (ctx: OpCtx): string => (ctx.newId ?? (() => crypto.randomUUID()))();

export function sexOp(personId: Id, sex: 'male' | 'female'): OpBody {
  return { type: 'entity.patch', entity: 'person', id: personId, patch: { sex } };
}

/** Marriage statuses offered: still married, divorced, separated, or ended by a death ('widowed'). */
export const MARRIAGE_CHOICES: readonly UnionStatus[] = ['current', 'divorced', 'separated', 'widowed'];

export function unionStatusOp(unionId: Id, status: UnionStatus): OpBody {
  return { type: 'entity.patch', entity: 'union', id: unionId, patch: { status } };
}

export function livingOp(personId: Id): OpBody {
  return { type: 'entity.patch', entity: 'person', id: personId, patch: { living: 'living' } };
}

/**
 * Marks a person deceased, as the person form does: living 'deceased' plus, with a year, a
 * death event (an existing death event gets the year instead). A death event already there
 * is kept when no year is given.
 */
export function deceasedOp(ctx: OpCtx, personId: Id, deathYear?: number): OpBody {
  const p = ctx.state.persons[personId];
  if (!p) throw new BuildError('This person is no longer in the tree.');
  const ops: OpBody[] = [];
  if (p.living !== 'deceased') ops.push({ type: 'entity.patch', entity: 'person', id: personId, patch: { living: 'deceased' } });
  const date = deathYear !== undefined ? toFamilyDate({ year: deathYear }) : null;
  if (deathYear !== undefined && !date) throw new BuildError('That year is not valid.');
  if (date) {
    const existing = Object.values(ctx.state.events)
      .filter((e) => active(e) && e.personId === personId && e.type === 'death')
      .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    if (!existing) ops.push({ type: 'entity.put', entity: 'event', value: { id: genId(ctx), personId, type: 'death', date } });
    else if (JSON.stringify(existing.date) !== JSON.stringify(date)) ops.push({ type: 'entity.patch', entity: 'event', id: existing.id, patch: { date } });
  }
  if (ops.length === 0) throw new BuildError('Nothing to change.');
  return ops.length === 1 ? (ops[0] as OpBody) : { type: 'batch', ops };
}

/** Why a birth date cannot be right, or null. */
export type BirthProblem = 'empty' | 'year' | 'future' | 'after-death';

export function birthProblem(state: TreeState, personId: Id, input: DateInput, today: GregorianDay): BirthProblem | null {
  if (input.year === undefined) return 'empty';
  const date = toFamilyDate(input);
  if (!date) return 'year';
  // Compared only as far as both dates go: "2026" is not after "March 2026".
  const after = (x: Partial<GregorianDay>, y: Partial<GregorianDay>): boolean => {
    for (const k of ['year', 'month', 'day'] as const) {
      const p = x[k];
      const q = y[k];
      if (p === undefined || q === undefined) return false;
      if (p !== q) return p > q;
    }
    return false;
  };
  if (after(input, today)) return 'future';
  const death = eventOf(state, personId, 'death')?.date;
  if (death?.approx && after(input, death.approx)) return 'after-death';
  return null;
}

/** Records a birth date (on the birth event the person has, else on a new one). */
export function birthOp(ctx: OpCtx, personId: Id, input: DateInput): OpBody {
  if (!active(ctx.state.persons[personId])) throw new BuildError('This person is no longer in the tree.');
  if (!toFamilyDate(input)) throw new BuildError('That date is not valid.');
  const op = eventChange(ctx, personId, 'birth', input)[0];
  if (!op) throw new BuildError('Nothing to change.');
  return op;
}

/**
 * "Move to Lives in": the place (reused, or created with the note's text), a residence event
 * for the person there (unless they already have one), and the note deleted, as one batch, so
 * one undo brings the note back and takes the rest away. `created` carries places this batch
 * already created (for "move all"), by folded name.
 */
function livesInBodies(ctx: OpCtx, item: PlaceItem, created: Map<string, Id>): OpBody[] {
  const note = ctx.state.notes[item.noteId];
  if (!active(note)) throw new BuildError('This note is no longer in the tree.');
  const ops: OpBody[] = [];
  const k = placeKey(item.place);
  let placeId = findPlace(ctx.state, item.place) ?? created.get(k);
  if (!placeId) {
    placeId = genId(ctx);
    created.set(k, placeId);
    ops.push({ type: 'entity.put', entity: 'place', value: { id: placeId, name: item.place } });
  }
  const has = Object.values(ctx.state.events).some((e) => active(e) && e.personId === item.personId && e.type === 'residence' && e.placeId === placeId);
  if (!has) ops.push({ type: 'entity.put', entity: 'event', value: { id: genId(ctx), personId: item.personId, type: 'residence', placeId } });
  ops.push({ type: 'entity.delete', entity: 'note', id: item.noteId });
  return ops;
}

export function livesInOp(ctx: OpCtx, item: PlaceItem): OpBody {
  return { type: 'batch', ops: livesInBodies(ctx, item, new Map()) };
}

/** Items per batch when several are applied at once (each a few records; far below the message size limit). */
export const BULK_CHUNK = 50;

/** "Move all": one batch per BULK_CHUNK notes (each undoable as a whole). */
export function livesInAllOps(ctx: OpCtx, items: readonly PlaceItem[]): OpBody[] {
  const created = new Map<string, Id>();
  const out: OpBody[] = [];
  for (let i = 0; i < items.length; i += BULK_CHUNK) {
    const ops = items.slice(i, i + BULK_CHUNK).flatMap((it) => livesInBodies(ctx, it, created));
    if (ops.length) out.push({ type: 'batch', ops });
  }
  return out;
}

/** Name parts of a proposed name; `extras` (honorifics, titles …) of the first name are kept in place. */
export function partsOf(n: ProposedName, extras: NamePart[] = []): NamePart[] {
  const before = extras.filter((p) => p.type === 'honorific' || p.type === 'title');
  const after = extras.filter((p) => p.type !== 'honorific' && p.type !== 'title');
  const out: NamePart[] = [...before];
  const add = (type: NamePartType, v: string) => {
    const c = clean(v);
    if (c) out.push({ type, value: c });
  };
  add('given', n.given);
  add(MIDDLE_TYPES.has(n.middleType) ? n.middleType : 'middle', n.middle);
  add('surname', n.surname);
  out.push(...after);
  add('nickname', n.nickname);
  return out;
}

const hasName = (n: ProposedName): boolean => clean(n.given) !== '' || clean(n.surname) !== '';

/**
 * The changes that turn a name item into `names` (a proposal, possibly edited): existing
 * records are patched where they differ, new ones added (not primary unless the person has no
 * primary name in that script). Null when nothing changes.
 */
export function nameFixOp(ctx: OpCtx, item: NameItem, names: readonly ProposedName[]): OpBody | null {
  const { state } = ctx;
  const rec = state.names[item.nameId];
  if (!active(rec)) throw new BuildError('This name is no longer in the tree.');
  const first = names[0];
  if (!first || !hasName(first)) throw new BuildError('The first name needs a given name or a surname.');
  const ops: OpBody[] = [];
  const primaries = new Set(
    Object.values(state.names)
      .filter((n) => active(n) && n.personId === item.personId && n.primary)
      .map((n) => n.script),
  );
  for (const [i, n] of names.entries()) {
    const existing = n.nameId !== undefined ? state.names[n.nameId] : i === 0 ? rec : undefined;
    if (existing) {
      if (!active(existing) || existing.personId !== item.personId) throw new BuildError('This name is no longer in the tree.');
      if (!hasName(n)) throw new BuildError('Every name needs a given name or a surname.');
      const extras = existing.parts.filter((p) => !EDITED_TYPES.has(p.type));
      const parts = partsOf(n, extras);
      const patch: { parts?: NamePart[]; kind?: NameKind } = {};
      if (JSON.stringify(parts) !== JSON.stringify(existing.parts)) patch.parts = parts;
      if (n.kind !== existing.kind) patch.kind = n.kind;
      if (Object.keys(patch).length) ops.push({ type: 'entity.patch', entity: 'name', id: existing.id, patch });
      continue;
    }
    if (!hasName(n)) continue;
    const parts = partsOf(n);
    const script = detectScript(parts.map((p) => p.value).join(' '));
    const primary = !primaries.has(script);
    if (primary) primaries.add(script);
    ops.push({ type: 'entity.put', entity: 'name', value: { id: genId(ctx), personId: item.personId, kind: n.kind, script, parts, primary } });
  }
  if (ops.length === 0) return null;
  return ops.length === 1 ? (ops[0] as OpBody) : { type: 'batch', ops };
}
