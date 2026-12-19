/**
 * The India culture pack. The pack is data (pack.json); this module only
 * validates it once at import time and exposes it as a frozen singleton, so a
 * broken edit to the JSON fails the first import (and every test) loudly.
 */
import { checkPack, comparePackVersions, registerPack, validatePack, type CulturePack } from '@ft/packs';
import packJson from './pack.json';

export const INDIA_PACK_ID = 'india';

/** Variant ids in the order the pack lists them. */
export const INDIA_VARIANTS = ['mr', 'hi', 'en-IN'] as const;
export type IndiaVariantId = (typeof INDIA_VARIANTS)[number];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Structural validation (zod), then the semantic checks; throws listing every problem. */
function load(input: unknown): CulturePack {
  const pack = validatePack(input);
  const problems = checkPack(pack);
  if (problems.length > 0) {
    throw new Error(`@ft/pack-india: pack.json has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return pack;
}

/**
 * The validated pack. validatePack returns fresh objects, so freezing them
 * never touches the imported JSON module; freezing stops one consumer of the
 * shared registry entry from changing terms for every other.
 */
export const indiaPack: CulturePack = deepFreeze(load(packJson));

/**
 * Semantic-version precedence (semver.org §11): a negative number when `a` is
 * older than `b`, positive when newer, 0 when equal; build metadata is
 * ignored. null when either is not a version. The registry orders packs with
 * the same function, so this is an alias kept for existing callers.
 */
export const compareVersions: (a: string, b: string) => number | null = comparePackVersions;

/**
 * Registers the bundled pack in @ft/packs' registry and returns the India
 * pack now in effect. The registry keeps the highest version registered, so a
 * corrected pack fetched by version is kept (and returned) rather than
 * replaced by the bundled one; an older or unversioned registration gives
 * way. Idempotent.
 */
export function registerIndiaPack(): CulturePack {
  return registerPack(indiaPack);
}
