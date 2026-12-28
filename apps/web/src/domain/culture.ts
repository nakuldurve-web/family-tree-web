/**
 * Culture-pack glue: the India pack's variants, display names (@ft/names with the
 * variant's name rules) and kinship terms (@ft/kinship with the pack's rules).
 */
import { createGraph, type Id, type Name, type TreeState, type UserId } from '@ft/core';
import { computeKinship, overridesFromState, type KinshipResult } from '@ft/kinship';
import { computedParts, createNameResolver, createSearchIndex, resolveName, type NameRules } from '@ft/names';
import { resolvePackVariant } from '@ft/packs';
import { indiaPack } from '@ft/pack-india';
import { ownWords } from './terms';

export interface VariantChoice {
  /** "<pack>/<variant>" as trees store it. */
  id: string;
  label: string;
  /** The language's own name, for compact pickers. */
  short: string;
  /** Script names are shown in (undefined: the pack's own preference, Devanagari first). */
  script?: string;
}

/** The kinship languages a tree can use. */
export const VARIANTS: readonly VariantChoice[] = [
  { id: 'india/mr', label: 'Marathi', short: 'मराठी' },
  { id: 'india/hi', label: 'Hindi', short: 'हिंदी' },
  { id: 'india/en-IN', label: 'English (India)', short: 'English', script: 'Latn' },
];

export const DEFAULT_VARIANT = 'india/en-IN';

/** A supported variant id: the tree's own if we know it, otherwise English (India). */
export function supportedVariant(v: string | null | undefined): string {
  return VARIANTS.some((x) => x.id === v) ? (v as string) : DEFAULT_VARIANT;
}

export function variantLabel(v: string): string {
  return VARIANTS.find((x) => x.id === v)?.label ?? v;
}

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
  const script = VARIANTS.find((x) => x.id === v)?.script;
  return (personId) => resolve(personId, { context, ...(script ? { script } : {}) }).text;
}

/**
 * A woman's name before marriage as her card shows it, or "": her surname then, with her first
 * name too when that changed. Nothing when the tree already shows her by that name.
 */
export function createBirthNamer(state: TreeState, variant: string): Namer {
  const v = supportedVariant(variant);
  const resolve = createNameResolver(state, nameRulesFor(v));
  const script = VARIANTS.find((x) => x.id === v)?.script;
  const births = new Map<Id, Name[]>();
  for (const n of Object.values(state.names)) {
    if (n.kind !== 'birth' || n.deletedAt !== undefined || state.persons[n.personId]?.sex !== 'female') continue;
    births.set(n.personId, [...(births.get(n.personId) ?? []), n]);
  }
  const part = (n: Name, type: Name['parts'][number]['type']) => n.parts.find((x) => x.type === type)?.value.trim() ?? '';
  return (personId) => {
    const all = births.get(personId);
    if (!all) return '';
    const shownId = resolve(personId, { context: 'full', ...(script ? { script } : {}) }).nameId;
    const shown = shownId ? state.names[shownId] : undefined;
    if (!shown || shown.kind === 'birth') return '';
    const n = all.find((x) => x.script === shown.script) ?? all.find((x) => x.variantOf === undefined) ?? all[0]!;
    const surname = part(n, 'surname');
    const given = part(n, 'given');
    if (!surname) return n.parts.map((x) => x.value.trim()).filter(Boolean).join(' ');
    return given && n.script === shown.script && given !== part(shown, 'given') ? `${given} ${surname}` : surname;
  };
}

/** The name record the tree shows for a person (null: none), so that a form edits that one. */
export function shownNameOf(state: TreeState, personId: Id, variant: string): Id | null {
  const v = supportedVariant(variant);
  const script = VARIANTS.find((x) => x.id === v)?.script;
  return resolveName(state, personId, nameRulesFor(v), script ? { script } : {}).nameId;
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
