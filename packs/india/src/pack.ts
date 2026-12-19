/**
 * The India culture pack. The pack is data (pack.json); this module only
 * validates it once at import time and exposes it as a frozen singleton, so a
 * broken edit to the JSON fails the first import (and every test) loudly.
 */
import { checkPack, getPack, registerPack, validatePack, type CulturePack } from '@ft/packs';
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

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Semantic-version precedence (semver.org §11): a negative number when `a` is
 * older than `b`, positive when newer, 0 when equal; build metadata is
 * ignored. null when either is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const ma = SEMVER.exec(a);
  const mb = SEMVER.exec(b);
  if (!ma || !mb) return null;
  // BigInt: semver puts no bound on numeric identifiers, and Number would round long ones together.
  const cmpInt = (x: string, y: string): number => {
    const d = BigInt(x) - BigInt(y);
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  };
  for (let i = 1; i <= 3; i++) {
    const d = cmpInt(ma[i] as string, mb[i] as string);
    if (d !== 0) return d;
  }
  const pa = ma[4];
  const pb = mb[4];
  // A pre-release ranks below its release: 1.0.0-rc.1 < 1.0.0.
  if (pa === undefined || pb === undefined) return pa === pb ? 0 : pa === undefined ? 1 : -1;
  const xa = pa.split('.');
  const xb = pb.split('.');
  for (let i = 0; i < Math.min(xa.length, xb.length); i++) {
    const ia = xa[i] as string;
    const ib = xb[i] as string;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    // Numeric identifiers compare as numbers and rank below alphanumeric ones.
    if (na && nb) return cmpInt(ia, ib);
    if (na !== nb) return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  return Math.sign(xa.length - xb.length);
}

/**
 * Registers the bundled pack in @ft/packs' registry and returns the India
 * pack now in effect. The registry keeps whichever version was registered
 * last, so a corrected pack fetched by version would be silently replaced by
 * the bundled one each time this runs; a newer registered version is kept
 * instead (and returned). Idempotent.
 */
export function registerIndiaPack(): CulturePack {
  const current = getPack(INDIA_PACK_ID);
  if (current !== undefined) {
    const order = typeof current.version === 'string' ? compareVersions(current.version, indiaPack.version) : null;
    if (order !== null && order >= 0) return current;
  }
  registerPack(indiaPack);
  return indiaPack;
}
