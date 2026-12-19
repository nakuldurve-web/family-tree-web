import type { EntityKind, TreeState } from '../model';

/** Every keyed collection of a TreeState (everything except settings). */
export type CollKey = Exclude<keyof TreeState, 'settings'>;
/** The record type stored in a collection. */
export type Rec<C extends CollKey> = TreeState[C][string];

export const ENTITY_KINDS: readonly EntityKind[] = [
  'person',
  'name',
  'parentLink',
  'union',
  'tie',
  'event',
  'attribute',
  'place',
  'media',
  'note',
  'termOverride',
];

export const ENTITY_COLLECTION = {
  person: 'persons',
  name: 'names',
  parentLink: 'parentLinks',
  union: 'unions',
  tie: 'ties',
  event: 'events',
  attribute: 'attributes',
  place: 'places',
  media: 'media',
  note: 'notes',
  termOverride: 'termOverrides',
} as const satisfies Record<EntityKind, CollKey>;

export type EntityColl = (typeof ENTITY_COLLECTION)[EntityKind];

export const COLLECTION_ENTITY: Partial<Record<CollKey, EntityKind>> = Object.fromEntries(
  ENTITY_KINDS.map((k) => [ENTITY_COLLECTION[k], k]),
) as Partial<Record<CollKey, EntityKind>>;

export const ALL_COLLECTIONS: readonly CollKey[] = [
  'persons',
  'names',
  'parentLinks',
  'unions',
  'ties',
  'events',
  'attributes',
  'places',
  'media',
  'notes',
  'termOverrides',
  'members',
  'claims',
  'suggestions',
];

export function isEntityKind(v: unknown): v is EntityKind {
  return typeof v === 'string' && (ENTITY_KINDS as readonly string[]).includes(v);
}

/** Own-property check; record keys are client-supplied, so never trust the prototype chain. */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function getOwn<T>(rec: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (rec === undefined || rec === null) return undefined;
  return hasOwn(rec, key) ? rec[key] : undefined;
}

/** Values of a record collection, tolerating a missing collection in corrupt input. */
export function valuesOf<T>(rec: Readonly<Record<string, T>> | undefined): T[] {
  return rec ? Object.values(rec) : [];
}

export function isActive(r: { deletedAt?: unknown } | null | undefined): boolean {
  return typeof r === 'object' && r !== null && r.deletedAt === undefined;
}

/** Shallow copy without keys whose value is `undefined` (they would not survive JSON anyway). */
export function stripUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

/**
 * Deep copy with JSON semantics for object properties: `undefined` values are dropped at every
 * level, so a stored record (and every inverse that carries it) survives a JSON round trip
 * unchanged. "__proto__" keys are skipped (bodies containing them are rejected anyway), and
 * anything nested deeper than `maxDepth` is kept as is (validation rejects such shapes).
 */
export function jsonClean<T>(v: T, maxDepth = 64): T {
  if (typeof v !== 'object' || v === null || maxDepth <= 0) return v;
  if (Array.isArray(v)) return v.map((x: unknown) => jsonClean(x, maxDepth - 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (x !== undefined && k !== '__proto__') out[k] = jsonClean(x, maxDepth - 1);
  return out as T;
}

export function omitKeys<T extends object>(obj: T, keys: readonly string[]): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (!keys.includes(k)) out[k] = v;
  return out as T;
}

export function unique<T>(xs: readonly T[]): T[] {
  return [...new Set(xs)];
}

/** String elements of a value that should be a string array (defensive for corrupt data). */
export function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
