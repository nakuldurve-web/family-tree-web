/**
 * Culture-pack glue: the India pack's variants, display names (@ft/names with the
 * variant's name rules) and kinship terms (@ft/kinship with the pack's rules).
 */
import { createGraph, type Id, type TreeState, type UserId } from '@ft/core';
import { computeKinship, overridesFromState, type KinshipResult } from '@ft/kinship';
import { computedParts, createNameResolver, createSearchIndex, resolveName, type NameRules } from '@ft/names';
import { resolvePackVariant } from '@ft/packs';
import { indiaPack } from '@ft/pack-india';
import { getLocale, t, type MessageKey } from '../i18n';
import { ownWords } from './terms';

export interface VariantChoice {
  /** "<pack>/<variant>" as trees store it. */
  id: string;
  /** The language's own name, for compact pickers. */
  short: string;
  /** Script names are shown in (undefined: the pack's own preference, Devanagari first). */
  script?: string;
}

/** The kinship languages a tree can use. */
export const VARIANTS: readonly VariantChoice[] = [
  { id: 'india/mr', short: 'मराठी' },
  { id: 'india/hi', short: 'हिंदी' },
  { id: 'india/en-IN', short: 'English', script: 'Latn' },
];

export const DEFAULT_VARIANT = 'india/en-IN';

/** A supported variant id: the tree's own if we know it, otherwise English (India). */
export function supportedVariant(v: string | null | undefined): string {
  return VARIANTS.some((x) => x.id === v) ? (v as string) : DEFAULT_VARIANT;
}

/** A kinship language's name in the UI language. */
export function variantLabel(v: string): string {
  return VARIANTS.some((x) => x.id === v) ? t(`lang.name.${v.slice(v.indexOf('/') + 1)}` as MessageKey) : v;
}

/** The kinship language that goes with the UI language, or null in English, where the tree's own applies. */
export const variantOfLocale = (): string | null => (getLocale() === 'mr' ? 'india/mr' : null);

/** The script names are shown in: Devanagari throughout a Marathi UI, else the variant's. */
const scriptFor = (v: string): { script?: string } => {
  const script = getLocale() === 'mr' ? 'Deva' : VARIANTS.find((x) => x.id === v)?.script;
  return script ? { script } : {};
};

const rulesCache = new Map<string, NameRules>();

export function nameRulesFor(variant: string): NameRules {
  const v = supportedVariant(variant);
  let r = rulesCache.get(v);
  if (!r) {
    r = resolvePackVariant(indiaPack, v).names;
    rulesCache.set(v, r);
  }
  return r;
}

export type Namer = (personId: Id) => string;

/**
 * Display names for one state and variant (built once per state; cheap per person).
 * Placeholders and people without a visible name give "".
 */
export function createNamer(state: TreeState, variant: string, context: 'full' | 'short' = 'full'): Namer {
  const v = supportedVariant(variant);
  const resolve = createNameResolver(state, nameRulesFor(v));
  const opts = { context, ...scriptFor(v) };
  return (personId) => resolve(personId, opts).text;
}

/**
 * A woman's whole name before marriage as her card shows it (first name, father's name, surname),
 * or "": nothing when the tree already shows her by that name.
 */
export function createBirthNamer(state: TreeState, variant: string): Namer {
  const v = supportedVariant(variant);
  const resolve = createNameResolver(state, nameRulesFor(v));
  // The father's name is what tells one family's Sudha Patil from another's, so it is there in
  // every language, not only where Marathi rules add it to the names people have now.
  const resolveBirth = createNameResolver(state, nameRulesFor('india/mr'));
  const opts = { context: 'full' as const, ...scriptFor(v) };
  const births = new Set<Id>();
  for (const n of Object.values(state.names)) if (n.kind === 'birth' && n.deletedAt === undefined && state.persons[n.personId]?.sex === 'female') births.add(n.personId);
  const kindOf = (nameId: Id | null) => (nameId ? state.names[nameId]?.kind : undefined);
  return (personId) => {
    if (!births.has(personId)) return '';
    const shown = kindOf(resolve(personId, opts).nameId);
    const before = resolveBirth(personId, { ...opts, kind: 'birth' });
    return !shown || shown === 'birth' || kindOf(before.nameId) !== 'birth' ? '' : before.text;
  };
}

/** The name record the tree shows for a person (null: none), so that a form edits that one. */
export function shownNameOf(state: TreeState, personId: Id, variant: string): Id | null {
  const v = supportedVariant(variant);
  return resolveName(state, personId, nameRulesFor(v), scriptFor(v)).nameId;
}

/** The middle name the tree fills in itself (the father's or husband's name), or "". */
export function computedMiddleOf(state: TreeState, personId: Id, variant: string, nameId: Id | null): string {
  const n = nameId ? state.names[nameId] : undefined;
  return computedParts(state, personId, nameRulesFor(variant), n?.script ?? 'Latn', n ? { kind: n.kind } : {})
    .map((p) => p.value)
    .join(' ');
}

export type Kinship = (targetId: Id) => KinshipResult | null;

/**
 * "What does the viewer call them?" for one state, viewer node and variant. Null for
 * everyone when the viewer has no node (nothing claimed yet).
 */
export function createKinship(state: TreeState, viewerPersonId: Id | null | undefined, variant: string, userId: UserId | null): Kinship {
  if (!viewerPersonId || !state.persons[viewerPersonId]) return () => null;
  const v = supportedVariant(variant);
  const graph = createGraph(state);
  const overrides = overridesFromState(state, userId, v);
  const cache = new Map<Id, KinshipResult>();
  return (targetId) => {
    let r = cache.get(targetId);
    if (!r) {
      r = computeKinship(state, viewerPersonId, targetId, indiaPack.kinship, v, { graph, overrides });
      cache.set(targetId, r);
    }
    return r.source === 'none' ? null : r;
  };
}

/** What to show under a name: the viewer's own word for that person, else the word for the relationship. */
export type Calls = (targetId: Id) => string;

export function createCalls(state: TreeState, viewerPersonId: Id | null | undefined, variant: string, userId: UserId): Calls {
  const kinship = createKinship(state, viewerPersonId, variant, userId);
  const own = ownWords(state, userId);
  return (id) => own.get(id)?.term ?? kinship(id)?.label ?? '';
}

/** Cross-script person search over the state (Latin finds Devanagari names and back). */
export function createSearch(state: TreeState, variant: string): (query: string, limit?: number) => Id[] {
  const index = createSearchIndex(state, { rules: nameRulesFor(variant) });
  return (query, limit) => (query.trim() === '' ? [] : index.search(query, limit));
}
