/**
 * Display names: pick a name record, add parts computed from relationships,
 * order the parts by the culture's display pattern.
 *
 * Store facts, compute labels: a Marathi woman's middle name (father's given
 * name before marriage, husband's after) is never typed in twice; it is
 * derived from her parent links and unions every time the name is shown.
 */
import {
  createGraph,
  type Id,
  type Name,
  type NameKind,
  type NamePart,
  type ParentLink,
  type ParentLinkKind,
  type Person,
  type Sex,
  type TreeGraph,
  type TreeState,
  type Union,
  type UnionStatus,
} from '@ft/core';
import { cleanValue, orderParts } from './format';
import { canonicalScript, isIndicScript } from './scripts';
import { devanagariName } from './deva-names';
import { canTransliterate, transliterate } from './transliterate';
import type { ComputedPartRule, NameContext, NameRules, ResolvedName } from './types';

export interface ResolveOptions {
  context?: NameContext;
  script?: string;
  kind?: NameKind;
  /** A prebuilt graph of `state` (createGraph) to reuse across many calls. */
  graph?: TreeGraph;
  /** Text when there is nothing to show (placeholder, no visible name). Default "". */
  fallbackText?: string;
}

export interface ComputedPartsOptions {
  /**
   * Kind of the name record the parts are for. For a 'birth' record of a
   * person who also has a 'married' record, the birth record is the maiden
   * name, so rules are evaluated as if unmarried (Asha's birth name stays
   * "Asha Vinayak Joshi" after she marries).
   */
  kind?: NameKind;
  graph?: TreeGraph;
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function personOf(state: TreeState, id: Id): Person | undefined {
  return state.persons && hasOwn(state.persons, id) ? state.persons[id] : undefined;
}

const byId = (a: { id: Id }, b: { id: Id }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const isActiveName = (n: Name | undefined): n is Name =>
  n !== undefined && n !== null && n.deletedAt === undefined && Array.isArray(n.parts) && typeof n.personId === 'string';

/** Non-deleted name records of a person, by id. */
export function activeNames(state: TreeState, personId: Id): Name[] {
  return Object.values(state.names ?? {})
    .filter((n) => isActiveName(n) && n.personId === personId)
    .sort(byId);
}

/** A union of a person, with the other partner. */
export interface PartnerUnion {
  union: Union;
  partner: Person;
}

/** The relationships computed parts read. Deleted links, unions and persons are ignored (core's graph rules). */
export interface Relations {
  /** Active parents linked to `id` by a link of `kind`, in core's graph order. */
  parents(id: Id, kind: ParentLinkKind): Person[];
  /**
   * Active unions of `id` of any status, engagements excluded, in core's
   * graph order: union order for `id`, then start date, then id.
   */
  unions(id: Id): PartnerUnion[];
}

const isPerson = (p: Person | undefined): p is Person => p !== undefined;

function graphRelations(graph: () => TreeGraph): Relations {
  return {
    parents(id, kind) {
      const g = graph();
      return g
        .parentsOf(id, [kind])
        .map((x) => g.person(x.personId))
        .filter(isPerson);
    },
    unions(id) {
      const g = graph();
      const out: PartnerUnion[] = [];
      // A union counts as a marriage for naming unless it is only an engagement.
      for (const s of g.spousesOf(id)) {
        if (s.union.kind === 'engagement') continue;
        const partner = g.person(s.personId);
        if (partner) out.push({ union: s.union, partner });
      }
      return out;
    },
  };
}

/** Group a collection's records (with their keys) by the ids `keysOf` gives, in one pass. */
function groupBy<T>(coll: Record<Id, T> | undefined, keysOf: (rec: T) => readonly Id[]): Map<Id, Array<[string, T]>> {
  const out = new Map<Id, Array<[string, T]>>();
  for (const key of Object.keys(coll ?? {})) {
    const rec = coll![key];
    if (rec === undefined || rec === null) continue;
    for (const id of keysOf(rec)) {
      const list = out.get(id);
      if (list) list.push([key, rec]);
      else out.set(id, [[key, rec]]);
    }
  }
  return out;
}

/**
 * Relations without a graph of the whole tree, whose construction sorts every
 * link and parses every birth date (about 8 ms at 5,000 people). Links are
 * grouped by child and unions by partner in one pass each, on first use; for
 * each query the few records that touch the person are copied into a small
 * state and core's graph runs on that, so validity and order stay exactly core's.
 */
function indexedRelations(state: TreeState): Relations {
  let linksByChild: Map<Id, Array<[string, ParentLink]>> | undefined;
  let unionsByPartner: Map<Id, Array<[string, Union]>> | undefined;
  const local = (ids: readonly Id[], parentLinks: Record<Id, ParentLink>, unions: Record<Id, Union>): TreeGraph => {
    const persons = Object.create(null) as Record<Id, Person>;
    for (const pid of ids) {
      const p = personOf(state, pid);
      if (p) persons[pid] = p;
    }
    return createGraph({ ...state, persons, parentLinks, unions, events: {} });
  };
  return {
    parents(id, kind) {
      linksByChild ??= groupBy(state.parentLinks, (l) => (typeof l.childId === 'string' ? [l.childId] : []));
      const entries = linksByChild.get(id)?.filter(([, l]) => l.kind === kind);
      if (!entries?.length) return [];
      const links = Object.create(null) as Record<Id, ParentLink>;
      for (const [key, l] of entries) links[key] = l;
      return graphRelations(() => local([id, ...entries.map(([, l]) => l.parentId)], links, {})).parents(id, kind);
    },
    unions(id) {
      unionsByPartner ??= groupBy(state.unions, (u) => (Array.isArray(u.partners) ? u.partners.filter((x): x is Id => typeof x === 'string') : []));
      const entries = unionsByPartner.get(id);
      if (!entries) return [];
      const unions = Object.create(null) as Record<Id, Union>;
      for (const [key, u] of entries) unions[key] = u;
      return graphRelations(() => local([id, ...entries.flatMap(([, u]) => u.partners)], {}, unions)).unions(id);
    },
  };
}

/**
 * Lookups shared by many calls on one state: relationships and active names
 * by person, each indexed in one pass on first use.
 */
export interface Lookup {
  state: TreeState;
  relations: Relations;
  namesOf(personId: Id): readonly Name[];
}

/**
 * Relationships come from `graph` when given; for a batch (`batch`, many
 * people) from a graph of the whole tree built once; otherwise from
 * indexedRelations, which is cheaper when only a few people are involved.
 */
export function createLookup(state: TreeState, graph?: TreeGraph, batch = false): Lookup {
  let byPerson: Map<Id, Name[]> | undefined;
  let g = graph;
  return {
    state,
    relations: g !== undefined || batch ? graphRelations(() => (g ??= createGraph(state))) : indexedRelations(state),
    namesOf(personId) {
      if (!byPerson) {
        byPerson = new Map();
        for (const n of Object.values(state.names ?? {})) {
          if (!isActiveName(n)) continue;
          const list = byPerson.get(n.personId);
          if (list) list.push(n);
          else byPerson.set(n.personId, [n]);
        }
        for (const list of byPerson.values()) list.sort(byId);
      }
      return byPerson.get(personId) ?? [];
    },
  };
}

/** A record's well-formed parts (state is validated by core, but names may come from imports). */
function partsOf(n: Name): NamePart[] {
  return n.parts.filter((p): p is NamePart => typeof p === 'object' && p !== null && typeof p.type === 'string');
}

function hasPart(n: Name): boolean {
  return partsOf(n).some((p) => cleanValue(p.value) !== '');
}

/** Primary first, then id. */
const primaryFirst = (a: Name, b: Name): number => Number(b.primary === true) - Number(a.primary === true) || byId(a, b);

function scriptRank(scripts: readonly string[], s: string): number {
  const i = scripts.indexOf(canonicalScript(s));
  return i < 0 ? scripts.length : i;
}

/**
 * Record to display: requested kind, else rules.preferKind order (or the
 * list rules.preferKindBySex has for the person's sex), else
 * 'birth', else any kind; within that kind the requested script, else (when
 * a script was requested) the record that transliterates best into it, else
 * rules.scripts order, else the primary record, else any.
 */
function pickRecord(names: readonly Name[], rules: NameRules, sex: Sex, kind: NameKind | undefined, script: string | undefined): Name | undefined {
  const usable = names.filter(hasPart);
  if (usable.length === 0) return undefined;
  let pool = usable;
  const prefer = rules.preferKindBySex?.[sex] ?? rules.preferKind;
  const kinds = [kind, ...(Array.isArray(prefer) ? prefer : []), 'birth' as const];
  for (const k of kinds) {
    if (k === undefined) continue;
    const m = usable.filter((n) => n.kind === k);
    if (m.length) {
      pool = m;
      break;
    }
  }
  const ruleScripts = (Array.isArray(rules.scripts) ? rules.scripts : []).map(canonicalScript);
  if (script !== undefined) {
    const exact = pool.filter((n) => canonicalScript(n.script) === script);
    if (exact.length) return [...exact].sort(primaryFirst)[0];
    // Indic → Indic is letter for letter; Latin → Indic is a guess, so prefer Indic sources.
    const sourceRank = (n: Name): number => (isIndicScript(script) && canonicalScript(n.script) === 'Latn' ? 1 : 0);
    const convertible = pool
      .filter((n) => canTransliterate(n.script, script))
      .sort((a, b) => sourceRank(a) - sourceRank(b) || scriptRank(ruleScripts, a.script) - scriptRank(ruleScripts, b.script) || primaryFirst(a, b));
    if (convertible.length) return convertible[0];
  }
  for (const s of ruleScripts) {
    const m = pool.filter((n) => canonicalScript(n.script) === s);
    if (m.length) return [...m].sort(primaryFirst)[0];
  }
  return [...pool].sort(primaryFirst)[0];
}

/** A name part in another script: Latin into Devanagari as names are spelt there, the rest letter by letter. */
const convertName = (value: string, from: string, to: string): string =>
  canonicalScript(from) === 'Latn' && canonicalScript(to) === 'Deva' ? devanagariName(value) : transliterate(value, from, to);

/** The script to show `record` in, and its parts converted to that script. */
function inScript(record: Name, rules: NameRules, requested: string | undefined): { script: string; parts: NamePart[] } {
  const from = canonicalScript(record.script);
  const acceptable = requested !== undefined ? [requested] : (Array.isArray(rules.scripts) ? rules.scripts : []).map(canonicalScript);
  const parts = partsOf(record).map((p) => ({ type: p.type, value: cleanValue(p.value) }));
  if (acceptable.includes(from)) return { script: from, parts };
  const target = acceptable.find((t) => canTransliterate(from, t));
  if (target === undefined) return { script: from, parts };
  return { script: target, parts: parts.map((p) => ({ type: p.type, value: convertName(p.value, from, target) })) };
}

// ───────────────────────────── Computed parts ─────────────────────────────

/**
 * A placeholder stands in for someone unknown and resolves to no name, so it
 * is never the source of a computed part (even if an import gave it "Unknown").
 */
const isRealPerson = (p: Person | undefined): p is Person => p !== undefined && p.placeholder !== true;

const DEFAULT_LINK_KINDS: readonly ParentLinkKind[] = ['birth'];
const DEFAULT_STATUSES: readonly UnionStatus[] = ['current'];
const LATEST_HUSBAND_STATUSES: readonly UnionStatus[] = ['current', 'widowed'];

/** A non-empty list from rule data (packs come from JSON), else `fallback`. */
function listOr<T>(v: readonly T[] | undefined, fallback: readonly T[]): readonly T[] {
  return Array.isArray(v) && v.length > 0 ? v : fallback;
}

/** Union statuses that count as a marriage for `rule` (its `when`, and the unions 'latest-husband' reads). */
const statusesOf = (rule: ComputedPartRule): readonly UnionStatus[] =>
  listOr(rule.statuses, rule.from === 'latest-husband' ? LATEST_HUSBAND_STATUSES : DEFAULT_STATUSES);

/**
 * The parents a rule reads: those of the first kind in `kinds` for which the
 * person has any parent link. A kind with only some parents recorded (or an
 * unknown placeholder parent) is still the one used, so adoptive and birth
 * parents are never mixed.
 */
function parentsByPreference(rel: Relations, id: Id, kinds: readonly ParentLinkKind[]): Person[] {
  for (const kind of kinds) {
    const ps = rel.parents(id, kind);
    if (ps.length > 0) return ps;
  }
  return [];
}

/** The father: a male parent, else the parent who is not the mother (of exactly two). */
function fatherOf(rel: Relations, id: Id, kinds: readonly ParentLinkKind[]): Person | undefined {
  const ps = parentsByPreference(rel, id, kinds);
  const male = ps.find((p) => p.sex === 'male');
  if (male) return male;
  if (ps.length === 2 && ps.some((p) => p.sex === 'female')) return ps.find((p) => p.sex !== 'female');
  return undefined;
}

/** The mother: a female parent, else the parent who is not the father (of exactly two). */
function motherOf(rel: Relations, id: Id, kinds: readonly ParentLinkKind[]): Person | undefined {
  const ps = parentsByPreference(rel, id, kinds);
  const female = ps.find((p) => p.sex === 'female');
  if (female) return female;
  if (ps.length === 2 && ps.some((p) => p.sex === 'male')) return ps.find((p) => p.sex !== 'male');
  return undefined;
}

/**
 * The husband a husband rule reads, from `unions` (core's order, engagements
 * excluded). Only a partner known to be male is a husband.
 * - 'current-husband': the first male partner in a current union.
 * - 'latest-husband': the partner of the last union whose status is in
 *   `statuses`, if male. A later union with someone else (a placeholder, a
 *   partner of unknown sex) is not skipped over in favour of an earlier husband.
 * Unknown sex of the person: a rule with `sex` unset takes the male partner;
 * a rule restricted to a sex was already skipped (no union kind tells which
 * partner is the wife).
 */
function husbandOf(unions: readonly PartnerUnion[], rule: ComputedPartRule): Person | undefined {
  if (rule.from === 'current-husband') {
    return unions.find((u) => u.union.status === 'current' && u.partner.sex === 'male' && isRealPerson(u.partner))?.partner;
  }
  const statuses = statusesOf(rule);
  const latest = unions.filter((u) => statuses.includes(u.union.status)).at(-1);
  return latest && latest.partner.sex === 'male' ? latest.partner : undefined;
}

/**
 * The value of `part` in a source person's name, in `script`: their primary
 * record in that script, else another record in it (birth first), else a
 * record in another script, transliterated (Indic sources before Latin).
 */
function sourceValue(lk: Lookup, sourceId: Id, part: ComputedPartRule['sourcePart'], script: string, rules: NameRules): string {
  const names = lk.namesOf(sourceId);
  const valueIn = (n: Name): string => cleanValue(partsOf(n).find((p) => p.type === part && cleanValue(p.value) !== '')?.value);
  const kindRank = (n: Name): number => (n.kind === 'birth' ? 0 : 1);
  const same = names
    .filter((n) => canonicalScript(n.script) === script)
    .sort((a, b) => Number(b.primary === true) - Number(a.primary === true) || kindRank(a) - kindRank(b) || byId(a, b));
  for (const n of same) {
    const v = valueIn(n);
    if (v) return v;
  }
  const ruleScripts = (Array.isArray(rules.scripts) ? rules.scripts : []).map(canonicalScript);
  const latinLast = (n: Name): number => (isIndicScript(script) && canonicalScript(n.script) === 'Latn' ? 1 : 0);
  const others = names
    .filter((n) => canTransliterate(n.script, script))
    .sort(
      (a, b) =>
        latinLast(a) - latinLast(b) ||
        Number(b.primary === true) - Number(a.primary === true) ||
        scriptRank(ruleScripts, a.script) - scriptRank(ruleScripts, b.script) ||
        kindRank(a) - kindRank(b) ||
        byId(a, b),
    );
  for (const n of others) {
    const v = valueIn(n);
    if (v) return convertName(v, n.script, script);
  }
  return '';
}

const sexKey = (sex: Person['sex'] | undefined): 'female' | 'male' | 'any' => (sex === 'female' || sex === 'male' ? sex : 'any');

function prefixFor(rule: ComputedPartRule, sex: Person['sex'] | undefined): string {
  const p = rule.prefix;
  if (!p) return '';
  return p[sexKey(sex)] ?? p.any ?? '';
}

/** Paternal-line chains longer than this are cut (guards corrupt, cyclic data). */
const MAX_LINE_DEPTH = 32;

/**
 * Parts derived from relationships per `rules.computed`, in rule order. The
 * first applicable rule for a part type wins. Values come from the source
 * person's name in `script` (default: the first of rules.scripts).
 *
 * - 'birth-father' / 'birth-mother': the parent of that sex (or the other
 *   parent when only the mother / father is known by sex), among the parents
 *   of the first of `linkKinds` (default ['birth']) the person has;
 * - 'current-husband': a male partner in a union with status 'current';
 * - 'latest-husband': the male partner of the most recent union (union
 *   order, then start date) whose status is in `statuses` (default current
 *   and widowed);
 * - 'paternal-line': father, father's father, … up to `depth` (default 1),
 *   one part per generation, each prefixed by the sex of the child at that
 *   step ("binti Ahmad", "bin Ali"); `linkKinds` applies at each generation.
 * Engagements are not marriages. 'when': married = a union whose status is
 * in the rule's `statuses` (default: current), unmarried = none; the birth
 * record of a person who has a married record is evaluated as unmarried.
 * A person of unknown sex never matches a rule restricted by `sex`.
 */
export function computedParts(
  state: TreeState,
  personId: Id,
  rules: NameRules,
  script?: string,
  opts: ComputedPartsOptions = {},
): NamePart[] {
  return computedPartsWith(createLookup(state, opts.graph), personId, rules, script, opts.kind);
}

/** computedParts over shared lookups (for batch callers such as the search index). */
export function computedPartsWith(lk: Lookup, personId: Id, rules: NameRules, script: string | undefined, kind: NameKind | undefined): NamePart[] {
  const rulesList = Array.isArray(rules.computed) ? rules.computed : [];
  if (rulesList.length === 0) return [];
  const person = personOf(lk.state, personId);
  if (!person || person.placeholder === true) return [];
  const rel = lk.relations;
  const target = canonicalScript(script ?? rules.scripts?.[0] ?? 'Latn');
  const maiden = kind === 'birth' && lk.namesOf(personId).some((n) => n.kind === 'married' && hasPart(n));
  let unionList: readonly PartnerUnion[] | undefined;
  // A maiden name is evaluated as if no union existed.
  const unions = (): readonly PartnerUnion[] => (unionList ??= maiden ? [] : rel.unions(personId));

  const out: NamePart[] = [];
  const filled = new Set<string>();
  for (const rule of rulesList) {
    if (!rule || filled.has(rule.part)) continue;
    if (rule.sex !== undefined && person.sex !== rule.sex) continue;
    if (rule.when === 'married' || rule.when === 'unmarried') {
      const statuses = statusesOf(rule);
      const married = unions().some((u) => statuses.includes(u.union.status));
      if (married !== (rule.when === 'married')) continue;
    }
    const kinds = listOr(rule.linkKinds, DEFAULT_LINK_KINDS);
    const parts: NamePart[] = [];
    if (rule.from === 'paternal-line') {
      const depth = Math.min(MAX_LINE_DEPTH, Math.max(1, Math.floor(rule.depth ?? 1)));
      const seen = new Set<Id>([personId]);
      let child: Person = person;
      for (let level = 0; level < depth; level++) {
        const father = fatherOf(rel, child.id, kinds);
        // An unknown (placeholder) father ends the chain: skipping him would
        // name his father as the child's father.
        if (!isRealPerson(father) || seen.has(father.id)) break;
        seen.add(father.id);
        const v = sourceValue(lk, father.id, rule.sourcePart, target, rules);
        if (!v) break;
        parts.push({ type: rule.part, value: prefixFor(rule, child.sex) + v });
        child = father;
      }
    } else {
      let source: Person | undefined;
      if (rule.from === 'birth-father') source = fatherOf(rel, personId, kinds);
      else if (rule.from === 'birth-mother') source = motherOf(rel, personId, kinds);
      else if (rule.from === 'current-husband' || rule.from === 'latest-husband') source = husbandOf(unions(), rule);
      if (isRealPerson(source)) {
        const v = sourceValue(lk, source.id, rule.sourcePart, target, rules);
        if (v) parts.push({ type: rule.part, value: prefixFor(rule, person.sex) + v });
      }
    }
    if (parts.length) {
      out.push(...parts);
      filled.add(rule.part);
    }
  }
  return out;
}

// ───────────────────────────── Resolve ─────────────────────────────

/**
 * resolveName for many people of one state (lists, tree views): indexes the
 * names and builds the tree graph once.
 */
export function createNameResolver(state: TreeState, rules: NameRules): (personId: Id, opts?: Omit<ResolveOptions, 'graph'>) => ResolvedName {
  const lk = createLookup(state, undefined, true);
  return (personId, opts = {}) => resolveWith(lk, personId, rules, opts);
}

let graphemes: Intl.Segmenter | undefined;

/** First user-perceived character (कृ, not क), falling back to the first code point where Intl.Segmenter is missing. */
function firstGrapheme(s: string): string {
  if (typeof Intl.Segmenter === 'function') {
    // Grapheme clusters do not depend on the locale; one segmenter serves every call.
    graphemes ??= new Intl.Segmenter('und', { granularity: 'grapheme' });
    for (const { segment } of graphemes.segment(s)) return segment;
    return '';
  }
  const cp = s.codePointAt(0);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

/**
 * Display name for a person: the chosen record's stored parts merged with
 * computed parts (a stored part of a type always wins over a computed one,
 * since imported data may already contain the middle name), ordered by
 * `rules.display[context]` and joined with `rules.separator` (default " ").
 *
 * - Record choice: see pickRecord; a record in another script is
 *   transliterated into the requested script when possible (or, with no
 *   requested script, into the first of rules.scripts it can reach).
 * - Context 'initials': the first letter (grapheme) of each displayed part, joined without separator.
 * - If the display pattern shows nothing although the record has parts (e.g.
 *   an imported name typed only as 'other'), all parts are shown in stored order.
 * - Placeholder persons, unknown persons and persons without a visible name
 *   (e.g. removed by the privacy projection): nameId null, text "" (or `fallbackText`).
 *
 * Cost: one pass over `state.names`, plus one over the parent links and the
 * unions when computed rules need them (about 3 ms at 5,000 people). For
 * lists and tree views use createNameResolver, which makes those passes once.
 */
export function resolveName(state: TreeState, personId: Id, rules: NameRules, opts: ResolveOptions = {}): ResolvedName {
  return resolveWith(createLookup(state, opts.graph), personId, rules, opts);
}

function resolveWith(lk: Lookup, personId: Id, rules: NameRules, opts: ResolveOptions): ResolvedName {
  const state = lk.state;
  const context: NameContext = opts.context ?? 'full';
  const requested = opts.script !== undefined ? canonicalScript(opts.script) : undefined;
  const fallback = opts.fallbackText ?? '';
  const defaultScript = requested ?? canonicalScript(rules.scripts?.[0] ?? 'Latn');
  const nothing: ResolvedName = { nameId: null, script: defaultScript, parts: [], text: fallback };

  const person = personOf(state, personId);
  if (!person || person.placeholder === true) return nothing;
  const record = pickRecord(lk.namesOf(personId), rules, person.sex, opts.kind, requested);
  if (!record) return nothing;

  const { script, parts: stored } = inScript(record, rules, requested);
  const computed = computedPartsWith(lk, personId, rules, script, record.kind);
  const storedTypes = new Set(stored.filter((p) => p.value !== '').map((p) => p.type));
  const merged = [...stored.filter((p) => p.value !== ''), ...computed.filter((p) => !storedTypes.has(p.type))];

  const display = rules.display ?? ({} as NameRules['display']);
  const order = display[context] ?? display.full ?? [];
  let shown = orderParts(merged, order);
  if (shown.length === 0) shown = stored.filter((p) => p.value !== '');
  const values = shown.map((p) => cleanValue(p.value));
  const text =
    context === 'initials'
      ? values.map((v) => firstGrapheme(v).toUpperCase()).join('')
      : values.join(rules.separator ?? ' ');
  return { nameId: record.id, script, parts: shown.map((p) => ({ type: p.type, value: p.value })), text: text || fallback };
}
