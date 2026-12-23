/**
 * Op builders for the editing flows. Each returns one body (a batch where several records
 * change), so "add father" (person + name + link) is applied or refused as a whole.
 * Authorship fields name the signed-in user (core's authorize refuses anything else);
 * opId, actor and HLC are added by SyncClient.submit.
 */
import type {
  Claim,
  Id,
  LifeEvent,
  LivingStatus,
  Name,
  NameKind,
  NamePart,
  OpBody,
  ParentLink,
  Person,
  Role,
  Sex,
  TreeState,
  Union,
  UserId,
} from '@ft/core';
import { detectScript } from '@ft/names';
import { toFamilyDate, eventOf, type DateInput } from './dates';

export interface PersonInput {
  given: string;
  surname: string;
  /** The same name in another script (e.g. Devanagari), stored as a second Name with variantOf. */
  otherGiven?: string;
  otherSurname?: string;
  sex: Sex;
  living: LivingStatus;
  birth?: DateInput;
  death?: DateInput;
  /** The name record given, middle, surname and nickname belong to (default: the main one). */
  nameId?: Id;
  /** Middle name as recorded ('' for none; the tree may show the father's or husband's name). Left out: not edited. */
  middle?: string;
  /** Left out: not edited. */
  nickname?: string;
  /** Birth, married and other names besides that record: changed ones and new ones (no nameId). */
  others?: OtherNameInput[];
  /** Name records to delete. */
  removedNames?: Id[];
  /**
   * A woman's name before marriage, kept as her birth name while the main one becomes her
   * married name. Left out or null: not edited (null: it cannot be, the main name is it).
   */
  maiden?: MaidenInput | null;
}

export interface MaidenInput {
  nameId?: Id;
  /** Left empty with a surname given: her first name stayed the same. */
  given: string;
  middle: string;
  surname: string;
}

export interface OtherNameInput {
  nameId?: Id;
  kind: NameKind;
  given: string;
  middle: string;
  surname: string;
  nickname: string;
}

export interface OpCtx {
  state: TreeState;
  userId: UserId;
  now: number;
  newId?: () => string;
}

export type SiblingAge = 'elder' | 'younger' | 'unknown';

const genId = (ctx: OpCtx): string => (ctx.newId ?? (() => crypto.randomUUID()))();

const clean = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

const batch = (ops: OpBody[]): OpBody => ({ type: 'batch', ops });

const isActive = (r: { deletedAt?: number } | undefined): boolean => !!r && r.deletedAt === undefined;

/** Parts for a given name and surname (empty ones left out). */
export function nameParts(given: string | undefined, surname: string | undefined): NamePart[] {
  const parts: NamePart[] = [];
  const g = clean(given);
  const s = clean(surname);
  if (g) parts.push({ type: 'given', value: g });
  if (s) parts.push({ type: 'surname', value: s });
  return parts;
}

const MIDDLE_TYPES: readonly NamePart['type'][] = ['middle', 'father-name', 'husband-name', 'patronymic'];
const isMiddle = (p: NamePart): boolean => MIDDLE_TYPES.includes(p.type);
const valueOf = (parts: readonly NamePart[], pick: (p: NamePart) => boolean): string => clean(parts.filter(pick).map((p) => p.value).join(' '));

/** What a typed middle name is: the father's name, for a wife's married name her husband's. */
function middleTypeOf(kind: NameKind, sex: Sex): NamePart['type'] {
  return kind === 'birth' || sex === 'male' ? 'father-name' : kind === 'married' ? 'husband-name' : 'middle';
}

/** `parts` with the edited fields changed; everything else (honorifics, suffixes …) keeps its place. */
function editedParts(parts: NamePart[], edit: { given: string; surname: string; middle?: string; nickname?: string }, middleType: NamePart['type']): NamePart[] {
  const now = {
    given: valueOf(parts, (p) => p.type === 'given'),
    middle: valueOf(parts, isMiddle),
    surname: valueOf(parts, (p) => p.type === 'surname'),
    nickname: valueOf(parts, (p) => p.type === 'nickname'),
  };
  const next = { given: clean(edit.given), middle: clean(edit.middle ?? now.middle), surname: clean(edit.surname), nickname: clean(edit.nickname ?? now.nickname) };
  if (next.given === now.given && next.middle === now.middle && next.surname === now.surname && next.nickname === now.nickname) return parts;
  const one = (type: NamePart['type'], value: string): NamePart[] => (value ? [{ type, value }] : []);
  const before = (p: NamePart) => p.type === 'honorific' || p.type === 'title';
  const edited = (p: NamePart) => p.type === 'given' || p.type === 'surname' || p.type === 'nickname' || isMiddle(p);
  return [
    ...parts.filter(before),
    ...one('given', next.given),
    ...(next.middle === now.middle ? parts.filter(isMiddle) : one(parts.find(isMiddle)?.type ?? middleType, next.middle)),
    ...one('surname', next.surname),
    ...parts.filter((p) => !before(p) && !edited(p)),
    ...one('nickname', next.nickname),
  ];
}

const scriptOf = (parts: NamePart[]): string => detectScript(parts.map((p) => p.value).join(' '));

// ───────────── reading the state ─────────────

/** Active birth links of a child whose parent is active. */
export function birthLinksOf(state: TreeState, childId: Id): ParentLink[] {
  return Object.values(state.parentLinks)
    .filter((l) => isActive(l) && l.childId === childId && l.kind === 'birth' && isActive(state.persons[l.parentId]))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Active unions of a person with an active partner. */
export function unionsOf(state: TreeState, personId: Id): Array<{ union: Union; partnerId: Id }> {
  const out: Array<{ union: Union; partnerId: Id }> = [];
  for (const u of Object.values(state.unions)) {
    if (!isActive(u) || !u.partners.includes(personId)) continue;
    const partnerId = u.partners[0] === personId ? u.partners[1] : u.partners[0];
    if (isActive(state.persons[partnerId])) out.push({ union: u, partnerId });
  }
  return out.sort((a, b) => (a.union.id < b.union.id ? -1 : 1));
}

function unionBetween(state: TreeState, a: Id, b: Id): Union | undefined {
  return unionsOf(state, a).find((x) => x.partnerId === b && x.union.kind !== 'engagement')?.union;
}

/** The person's main name record: a primary one that is not a variant, else any (lowest id). */
export function primaryNameOf(state: TreeState, personId: Id): Name | undefined {
  const names = Object.values(state.names)
    .filter((n) => isActive(n) && n.personId === personId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return names.find((n) => n.primary && n.variantOf === undefined) ?? names.find((n) => n.variantOf === undefined) ?? names[0];
}

export function variantNameOf(state: TreeState, personId: Id, primaryId: Id): Name | undefined {
  return Object.values(state.names)
    .filter((n) => isActive(n) && n.personId === personId && n.variantOf === primaryId)
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

/** The person's names a form edits separately from `mainId`: not that record's other-script copy. */
function otherNamesOf(state: TreeState, personId: Id, mainId: Id | undefined): Name[] {
  return Object.values(state.names)
    .filter((n) => isActive(n) && n.personId === personId && n.id !== mainId && n.variantOf === undefined)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Form values for an existing person. `shownNameId` is the name the tree shows (a married
 * name, say): the form must open on that one, or correcting it would change nothing on screen.
 */
export function personInputOf(state: TreeState, personId: Id, shownNameId?: Id | null): PersonInput {
  const p = state.persons[personId];
  const shown = shownNameId ? state.names[shownNameId] : undefined;
  const original = shown?.variantOf !== undefined ? state.names[shown.variantOf] : shown;
  const primary = original && isActive(original) && original.personId === personId ? original : primaryNameOf(state, personId);
  const variant = primary ? variantNameOf(state, personId, primary.id) : undefined;
  const part = (n: Name | undefined, t: NamePart['type']): string => n?.parts.find((x) => x.type === t)?.value ?? '';
  const birth = eventOf(state, personId, 'birth');
  const death = eventOf(state, personId, 'death');
  const others = otherNamesOf(state, personId, primary?.id);
  // Her name before marriage has its own fields, unless the form opens on that very name.
  const maiden = p?.sex === 'female' && primary?.kind !== 'birth' ? others.find((n) => n.kind === 'birth') : undefined;
  const noMaiden = p?.sex !== 'female' || (primary?.kind === 'birth' && others.some((n) => n.kind === 'married'));
  return {
    maiden: noMaiden ? null : { ...(maiden ? { nameId: maiden.id } : {}), given: part(maiden, 'given'), middle: valueOf(maiden?.parts ?? [], isMiddle), surname: part(maiden, 'surname') },
    given: part(primary, 'given'),
    surname: part(primary, 'surname'),
    ...(primary ? { nameId: primary.id } : {}),
    middle: valueOf(primary?.parts ?? [], isMiddle),
    nickname: valueOf(primary?.parts ?? [], (x) => x.type === 'nickname'),
    others: others.filter((n) => n !== maiden).map((n) => ({
      nameId: n.id,
      kind: n.kind,
      given: part(n, 'given'),
      middle: valueOf(n.parts, isMiddle),
      surname: part(n, 'surname'),
      nickname: valueOf(n.parts, (x) => x.type === 'nickname'),
    })),
    otherGiven: part(variant, 'given'),
    otherSurname: part(variant, 'surname'),
    sex: p?.sex ?? 'unknown',
    living: p?.living ?? 'unknown',
    birth: birth?.date ? dateInputOf(birth) : {},
    death: death?.date ? dateInputOf(death) : {},
  };
}

function dateInputOf(e: LifeEvent): DateInput {
  const d = e.date;
  if (!d || d.parts.calendar !== 'gregorian') return d?.approx ? { year: d.approx.year, about: true } : {};
  const p = d.parts;
  return {
    ...(p.year !== undefined ? { year: p.year } : {}),
    ...(p.month !== undefined ? { month: p.month } : {}),
    ...(p.day !== undefined ? { day: p.day } : {}),
    ...(d.qualifier === 'about' ? { about: true } : {}),
  };
}

// ───────────── building records ─────────────

function personRecord(ctx: OpCtx, id: Id, input: Pick<PersonInput, 'sex' | 'living'>, placeholder = false): Person {
  return {
    id,
    sex: input.sex,
    living: input.living,
    ...(placeholder ? { placeholder: true } : {}),
    createdBy: ctx.userId,
    createdAt: ctx.now,
  };
}

/** The parts of a name before marriage: her own first name when only the rest was given. Empty when nothing was. */
function maidenParts(m: MaidenInput, given: string, was: NamePart[] = []): NamePart[] {
  if (!clean(m.given) && !clean(m.middle) && !clean(m.surname)) return [];
  return editedParts(was, { given: clean(m.given) || given, middle: m.middle, surname: m.surname }, 'father-name');
}

const sameParts = (a: NamePart[], b: NamePart[]): boolean => JSON.stringify(a.map((p) => p.value)) === JSON.stringify(b.map((p) => p.value));

/** Name and event records of a person being created (or filled in from a placeholder). */
function detailBodies(ctx: OpCtx, personId: Id, input: PersonInput): OpBody[] {
  const ops: OpBody[] = [];
  const typed = editedParts([], input, middleTypeOf('birth', input.sex));
  const before = input.maiden && input.sex === 'female' ? maidenParts(input.maiden, clean(input.given)) : [];
  const married = before.length > 0 && typed.length > 0 && !sameParts(before, typed);
  const kind: NameKind = married ? 'married' : 'birth';
  const parts = married ? editedParts([], input, middleTypeOf(kind, input.sex)) : typed;
  if (parts.length) {
    const nameId = genId(ctx);
    const script = scriptOf(parts);
    if (married) {
      const s = scriptOf(before);
      ops.push({ type: 'entity.put', entity: 'name', value: { id: genId(ctx), personId, kind: 'birth', script: s, parts: before, primary: s !== script } });
    }
    ops.push({ type: 'entity.put', entity: 'name', value: { id: nameId, personId, kind, script, parts, primary: true } });
    const other = nameParts(input.otherGiven, input.otherSurname);
    if (other.length) {
      const otherScript = scriptOf(other);
      ops.push({
        type: 'entity.put',
        entity: 'name',
        value: { id: genId(ctx), personId, kind, script: otherScript, parts: other, primary: otherScript !== script && !(married && scriptOf(before) === otherScript), variantOf: nameId },
      });
    }
  }
  const birth = toFamilyDate(input.birth);
  if (birth) ops.push({ type: 'entity.put', entity: 'event', value: { id: genId(ctx), personId, type: 'birth', date: birth } });
  const death = input.living === 'deceased' ? toFamilyDate(input.death) : null;
  if (death) ops.push({ type: 'entity.put', entity: 'event', value: { id: genId(ctx), personId, type: 'death', date: death } });
  return ops;
}

/** A new person with their names and dates. */
export function newPersonBodies(ctx: OpCtx, input: PersonInput, personId: Id = genId(ctx)): { personId: Id; ops: OpBody[] } {
  return { personId, ops: [{ type: 'entity.put', entity: 'person', value: personRecord(ctx, personId, input) }, ...detailBodies(ctx, personId, input)] };
}

/** Claiming a node as oneself: a request, approved at once by an owner or admin (core lets them decide claims). */
export function claimBodies(ctx: OpCtx, personId: Id, role: Role): OpBody[] {
  const claim: Claim = { id: genId(ctx), personId, userId: ctx.userId, status: 'pending', requestedAt: ctx.now };
  const ops: OpBody[] = [{ type: 'claim.request', claim }];
  if (role === 'owner' || role === 'admin') ops.push({ type: 'claim.decide', id: claim.id, status: 'approved' });
  return ops;
}

/** "Start with yourself": a new person who is the signed-in user. */
export function addSelfOp(ctx: OpCtx, input: PersonInput, role: Role): { personId: Id; op: OpBody } {
  const { personId, ops } = newPersonBodies(ctx, input);
  return { personId, op: batch([...ops, ...claimBodies(ctx, personId, role)]) };
}

export function claimOp(ctx: OpCtx, personId: Id, role: Role): OpBody {
  return batch(claimBodies(ctx, personId, role));
}

function placeholderFits(p: Person, sex: Sex): boolean {
  return p.placeholder === true && (p.sex === 'unknown' || p.sex === sex || sex === 'unknown' || sex === 'other');
}

/** Turns a placeholder into a real person (keeps its links). */
function fillPlaceholderBodies(ctx: OpCtx, p: Person, input: PersonInput): OpBody[] {
  return [{ type: 'entity.patch', entity: 'person', id: p.id, patch: { sex: input.sex, living: input.living }, unset: ['placeholder'] }, ...detailBodies(ctx, p.id, input)];
}

export class BuildError extends Error {}

/**
 * Adds a birth parent. A placeholder parent of a fitting sex is filled in instead (siblings
 * added earlier share it). When the child already has one parent, the two become a couple
 * (an existing union is reused) and both links name that union.
 */
export function addParentOp(ctx: OpCtx, childId: Id, input: PersonInput): { personId: Id; op: OpBody } {
  const { state } = ctx;
  const links = birthLinksOf(state, childId);
  const ph = links.map((l) => state.persons[l.parentId]).find((p): p is Person => !!p && placeholderFits(p, input.sex));
  if (ph) return { personId: ph.id, op: batch(fillPlaceholderBodies(ctx, ph, input)) };
  if (links.length >= 2) throw new BuildError('This person already has two parents.');
  const { personId, ops } = newPersonBodies(ctx, input);
  const link: ParentLink = { id: genId(ctx), childId, parentId: personId, kind: 'birth' };
  const other = links[0];
  if (other) {
    const existing = other.unionId !== undefined ? state.unions[other.unionId] : undefined;
    if (!existing || !isActive(existing)) {
      const unionId = genId(ctx);
      ops.push({ type: 'entity.put', entity: 'union', value: { id: unionId, partners: [other.parentId, personId], kind: 'marriage', status: 'current' } });
      ops.push({ type: 'entity.patch', entity: 'parentLink', id: other.id, patch: { unionId } });
      link.unionId = unionId;
    }
  }
  ops.push({ type: 'entity.put', entity: 'parentLink', value: link });
  return { personId, op: batch(ops) };
}

/**
 * Adds a child of `parentId`, optionally with a second parent (a partner of `parentId`;
 * their union is reused, or created).
 */
export function addChildOp(ctx: OpCtx, parentId: Id, input: PersonInput, otherParentId: Id | null = null): { personId: Id; op: OpBody } {
  const { state } = ctx;
  const { personId, ops } = newPersonBodies(ctx, input);
  let unionId: Id | undefined;
  if (otherParentId) {
    unionId = unionBetween(state, parentId, otherParentId)?.id;
    if (!unionId) {
      unionId = genId(ctx);
      ops.push({ type: 'entity.put', entity: 'union', value: { id: unionId, partners: [parentId, otherParentId], kind: 'marriage', status: 'current' } });
    }
  }
  ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: genId(ctx), childId: personId, parentId, kind: 'birth', ...(unionId ? { unionId } : {}) } });
  if (otherParentId) ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: genId(ctx), childId: personId, parentId: otherParentId, kind: 'birth', ...(unionId ? { unionId } : {}) } });
  return { personId, op: batch(ops) };
}

/**
 * Adds a spouse (a current marriage). `alsoParentOf` lists children of `personId` who have
 * no second parent yet; they get the spouse as their other parent, in the new union.
 */
export function addSpouseOp(ctx: OpCtx, personId: Id, input: PersonInput, alsoParentOf: Id[] = []): { personId: Id; op: OpBody } {
  const { state } = ctx;
  const { personId: spouseId, ops } = newPersonBodies(ctx, input);
  const unionId = genId(ctx);
  ops.push({ type: 'entity.put', entity: 'union', value: { id: unionId, partners: [personId, spouseId], kind: 'marriage', status: 'current' } });
  for (const childId of alsoParentOf) {
    const links = birthLinksOf(state, childId);
    const mine = links.find((l) => l.parentId === personId);
    if (!mine || links.length !== 1) continue;
    if (mine.unionId === undefined) ops.push({ type: 'entity.patch', entity: 'parentLink', id: mine.id, patch: { unionId } });
    ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: genId(ctx), childId, parentId: spouseId, kind: 'birth', ...(mine.unionId === undefined ? { unionId } : {}) } });
  }
  return { personId: spouseId, op: batch(ops) };
}

/** Children of `personId` with no second birth parent (candidates for a new spouse). */
export function singleParentChildren(state: TreeState, personId: Id): Id[] {
  return Object.values(state.parentLinks)
    .filter((l) => isActive(l) && l.kind === 'birth' && l.parentId === personId && isActive(state.persons[l.childId]))
    .map((l) => l.childId)
    .filter((c) => birthLinksOf(state, c).length === 1);
}

/** Sibling order for one parent with `newId` placed next to `subjectId` (ranked children keep their order). */
function orderWith(state: TreeState, parentId: Id, subjectId: Id, newId: Id, age: 'elder' | 'younger'): Id[] {
  const ranked = Object.values(state.parentLinks)
    .filter((l) => isActive(l) && l.parentId === parentId && l.siblingRank !== undefined && isActive(state.persons[l.childId]))
    .sort((a, b) => (a.siblingRank as number) - (b.siblingRank as number) || (a.childId < b.childId ? -1 : 1))
    .map((l) => l.childId);
  const order = ranked.includes(subjectId) ? ranked.filter((c) => c !== newId) : [...ranked.filter((c) => c !== newId), subjectId];
  const at = order.indexOf(subjectId);
  order.splice(age === 'elder' ? at : at + 1, 0, newId);
  return order;
}

/**
 * Puts brothers and sisters in the order of the imported file (the importOrder route): one
 * batch of siblings.reorder, null when they are all in that order already. Children added
 * since then keep the place their birth date gives them.
 */
export function importOrderOp(state: TreeState, groups: ReadonlyArray<{ parentId: Id; childIds: Id[] }>): OpBody | null {
  const ops: OpBody[] = [];
  for (const { parentId, childIds } of groups) {
    const rank = new Map<Id, number | undefined>();
    for (const l of Object.values(state.parentLinks)) if (isActive(l) && l.parentId === parentId && isActive(state.persons[l.childId])) rank.set(l.childId, l.siblingRank);
    const order = childIds.filter((c) => rank.has(c));
    const ranks = order.map((c) => rank.get(c));
    if (order.length < 2 || ranks.every((r, i) => r !== undefined && (i === 0 || r > (ranks[i - 1] as number)))) continue;
    ops.push({ type: 'siblings.reorder', parentId, childIds: order });
  }
  return ops.length ? batch(ops) : null;
}

/**
 * Adds a brother or sister: a child of the same birth parents. Without recorded parents,
 * two placeholder parents (an unknown father and mother, as a couple) are created so the
 * two share them; "Add father/mother" later fills a placeholder in. With `age` elder or
 * younger, sibling ranks are set for each shared parent (kinship terms such as दादा/ताई
 * depend on it when birth dates do not decide).
 */
export function addSiblingOp(ctx: OpCtx, personId: Id, input: PersonInput, age: SiblingAge = 'unknown'): { personId: Id; op: OpBody } {
  const { state } = ctx;
  const { personId: sibId, ops } = newPersonBodies(ctx, input);
  let links = birthLinksOf(state, personId);
  const parentIds: Array<{ parentId: Id; unionId?: Id }> = [];
  if (links.length === 0) {
    const fatherId = genId(ctx);
    const motherId = genId(ctx);
    const unionId = genId(ctx);
    ops.push({ type: 'entity.put', entity: 'person', value: personRecord(ctx, fatherId, { sex: 'male', living: 'unknown' }, true) });
    ops.push({ type: 'entity.put', entity: 'person', value: personRecord(ctx, motherId, { sex: 'female', living: 'unknown' }, true) });
    ops.push({ type: 'entity.put', entity: 'union', value: { id: unionId, partners: [fatherId, motherId], kind: 'marriage', status: 'current' } });
    for (const parentId of [fatherId, motherId]) {
      ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: genId(ctx), childId: personId, parentId, kind: 'birth', unionId } });
      parentIds.push({ parentId, unionId });
    }
    links = [];
  } else {
    for (const l of links) parentIds.push({ parentId: l.parentId, ...(l.unionId !== undefined ? { unionId: l.unionId } : {}) });
  }
  for (const p of parentIds) {
    ops.push({ type: 'entity.put', entity: 'parentLink', value: { id: genId(ctx), childId: sibId, parentId: p.parentId, kind: 'birth', ...(p.unionId ? { unionId: p.unionId } : {}) } });
  }
  if (age !== 'unknown') {
    for (const p of parentIds) {
      // New placeholder parents are not in `state` yet; their only children are the two siblings.
      const childIds = links.length === 0 ? (age === 'elder' ? [sibId, personId] : [personId, sibId]) : orderWith(state, p.parentId, personId, sibId, age);
      ops.push({ type: 'siblings.reorder', parentId: p.parentId, childIds });
    }
  }
  return { personId: sibId, op: batch(ops) };
}

/** The changes that turn an existing person into `input` (null when nothing changed). */
export function editPersonOp(ctx: OpCtx, personId: Id, input: PersonInput): OpBody | null {
  const { state } = ctx;
  const p = state.persons[personId];
  if (!p) throw new BuildError('This person is no longer in the tree.');
  const ops: OpBody[] = [];
  if (p.placeholder) return batch(fillPlaceholderBodies(ctx, p, input));
  if (p.sex !== input.sex || p.living !== input.living) {
    ops.push({ type: 'entity.patch', entity: 'person', id: personId, patch: { sex: input.sex, living: input.living } });
  }

  const named = input.nameId !== undefined ? state.names[input.nameId] : undefined;
  if (input.nameId !== undefined && (!isActive(named) || named?.personId !== personId)) throw new BuildError('This name was just changed by someone else. Close this and try again.');
  const primary = named ?? primaryNameOf(state, personId);
  const parts = primary ? nameParts(input.given, input.surname) : editedParts([], input, middleTypeOf('birth', input.sex));
  let primaryId = primary?.id;
  if (primary) {
    const next = editedParts(primary.parts, input, middleTypeOf(primary.kind, input.sex));
    if (JSON.stringify(next) !== JSON.stringify(primary.parts) && next.length > 0) {
      ops.push({ type: 'entity.patch', entity: 'name', id: primary.id, patch: { parts: next, script: scriptOf(next) } });
    }
  } else if (parts.length) {
    primaryId = genId(ctx);
    ops.push({ type: 'entity.put', entity: 'name', value: { id: primaryId, personId, kind: 'birth', script: scriptOf(parts), parts, primary: true } });
  }

  const other = nameParts(input.otherGiven, input.otherSurname);
  const variant = primary ? variantNameOf(state, personId, primary.id) : undefined;
  if (variant) {
    if (other.length === 0) ops.push({ type: 'entity.delete', entity: 'name', id: variant.id });
    else if (JSON.stringify(other) !== JSON.stringify(variant.parts)) {
      const s = scriptOf(other);
      ops.push({ type: 'entity.patch', entity: 'name', id: variant.id, patch: { parts: other, script: s, primary: s !== scriptOf(parts.length ? parts : primary?.parts ?? []) } });
    }
  } else if (other.length && primaryId) {
    const s = scriptOf(other);
    const mainScript = scriptOf(parts.length ? parts : primary?.parts ?? []);
    ops.push({ type: 'entity.put', entity: 'name', value: { id: genId(ctx), personId, kind: 'birth', script: s, parts: other, primary: s !== mainScript, variantOf: primaryId } });
  }

  ops.push(...otherNameBodies(ctx, personId, input, primary));
  ops.push(...maidenBodies(ctx, personId, input, primary));

  ops.push(...eventChange(ctx, personId, 'birth', input.birth));
  ops.push(...eventChange(ctx, personId, 'death', input.living === 'deceased' ? input.death : {}));
  return ops.length ? batch(ops) : null;
}

/** Changes to the person's names besides the one the form opened on. */
function otherNameBodies(ctx: OpCtx, personId: Id, input: PersonInput, main: Name | undefined): OpBody[] {
  const { state } = ctx;
  const ops: OpBody[] = [];
  const mine = (id: Id): Name | undefined => {
    const n = state.names[id];
    return n && isActive(n) && n.personId === personId ? n : undefined;
  };
  for (const id of input.removedNames ?? []) {
    const n = mine(id);
    if (!n || id === main?.id) continue;
    for (const v of Object.values(state.names)) if (isActive(v) && v.variantOf === id) ops.push({ type: 'entity.delete', entity: 'name', id: v.id });
    ops.push({ type: 'entity.delete', entity: 'name', id });
    // The name that stays takes over as the main one.
    if (n.primary && main && !main.primary && main.script === n.script) ops.push({ type: 'entity.patch', entity: 'name', id: main.id, patch: { primary: true } });
  }
  const scripts = new Set(Object.values(state.names).filter((n) => isActive(n) && n.personId === personId && n.primary).map((n) => n.script));
  if (main) scripts.add(main.script);
  for (const o of input.others ?? []) {
    if (o.nameId !== undefined) {
      const n = mine(o.nameId);
      if (!n || input.removedNames?.includes(o.nameId)) continue;
      const next = editedParts(n.parts, o, middleTypeOf(o.kind, input.sex));
      const patch: Partial<Name> = {};
      if (next.length > 0 && JSON.stringify(next) !== JSON.stringify(n.parts)) Object.assign(patch, { parts: next, script: scriptOf(next) });
      if (o.kind !== n.kind) patch.kind = o.kind;
      if (Object.keys(patch).length) ops.push({ type: 'entity.patch', entity: 'name', id: n.id, patch });
      continue;
    }
    const parts = editedParts([], o, middleTypeOf(o.kind, input.sex));
    if (parts.length === 0) continue;
    const script = scriptOf(parts);
    ops.push({ type: 'entity.put', entity: 'name', value: { id: genId(ctx), personId, kind: o.kind, script, parts, primary: !scripts.has(script) } });
    scripts.add(script);
  }
  return ops;
}

/** Sets, changes or removes a woman's name before marriage; the name she has now becomes her married one. */
function maidenBodies(ctx: OpCtx, personId: Id, input: PersonInput, main: Name | undefined): OpBody[] {
  const m = input.maiden;
  if (!m || input.sex !== 'female' || !main) return [];
  const { state } = ctx;
  const ops: OpBody[] = [];
  const old = m.nameId !== undefined ? state.names[m.nameId] : undefined;
  const existing = isActive(old) && old?.personId === personId ? old : undefined;
  if (m.nameId !== undefined && !existing) return [];
  const given = clean(input.given) || valueOf(main.parts, (p) => p.type === 'given');
  const parts = maidenParts(m, given, existing?.parts);
  if (existing) {
    if (parts.length === 0) {
      for (const v of Object.values(state.names)) if (isActive(v) && v.variantOf === existing.id) ops.push({ type: 'entity.delete', entity: 'name', id: v.id });
      ops.push({ type: 'entity.delete', entity: 'name', id: existing.id });
      // The name that stays takes over as the main one.
      if (existing.primary && !main.primary && existing.script === main.script) ops.push({ type: 'entity.patch', entity: 'name', id: main.id, patch: { primary: true } });
    } else if (JSON.stringify(parts) !== JSON.stringify(existing.parts)) {
      ops.push({ type: 'entity.patch', entity: 'name', id: existing.id, patch: { parts, script: scriptOf(parts) } });
    }
    return ops;
  }
  const now = editedParts(main.parts, input, middleTypeOf(main.kind, input.sex));
  if (parts.length === 0 || sameParts(parts, now)) return [];
  if (main.kind !== 'married') {
    // The middle name typed for the name she has now is her husband's, unless she kept her father's.
    const father = clean(m.middle);
    const turned = now.map((p): NamePart => (p.type === 'father-name' && p.value !== father ? { ...p, type: 'husband-name' } : p));
    ops.push({ type: 'entity.patch', entity: 'name', id: main.id, patch: { kind: 'married', ...(JSON.stringify(turned) !== JSON.stringify(now) ? { parts: turned } : {}) } });
    for (const v of Object.values(state.names)) if (isActive(v) && v.variantOf === main.id && v.kind !== 'married') ops.push({ type: 'entity.patch', entity: 'name', id: v.id, patch: { kind: 'married' } });
  }
  const script = scriptOf(parts);
  const taken = script === scriptOf(now) || Object.values(state.names).some((n) => isActive(n) && n.personId === personId && n.primary && n.script === script);
  ops.push({ type: 'entity.put', entity: 'name', value: { id: genId(ctx), personId, kind: 'birth', script, parts, primary: !taken } });
  return ops;
}

/** Ops that set (or, with no date, clear) a person's birth or death date, reusing the event they have. */
export function eventChange(ctx: OpCtx, personId: Id, type: 'birth' | 'death', input: DateInput | undefined): OpBody[] {
  const existing = eventOf(ctx.state, personId, type);
  const date = toFamilyDate(input);
  if (!existing) return date ? [{ type: 'entity.put', entity: 'event', value: { id: genId(ctx), personId, type, date } }] : [];
  if (!date) return existing.date ? [{ type: 'entity.delete', entity: 'event', id: existing.id }] : [];
  return JSON.stringify(existing.date) === JSON.stringify(date) ? [] : [{ type: 'entity.patch', entity: 'event', id: existing.id, patch: { date } }];
}

export function deletePersonOp(personId: Id): OpBody {
  return { type: 'entity.delete', entity: 'person', id: personId };
}

export function decideSuggestionOp(id: Id, status: 'approved' | 'rejected'): OpBody {
  return { type: 'suggestion.decide', id, status };
}

export function decideClaimOp(id: Id, status: 'approved' | 'rejected'): OpBody {
  return { type: 'claim.decide', id, status };
}
