/**
 * Tree privacy defaults from core's defaults plus each enabled pack's
 * overrides. A pack can only make data more private, never less: an override
 * replaces the base only where the result admits nobody the base would not.
 */
import { FIELD_GROUPS, type Audience, type PrivacyDefaults } from '@ft/core';
import type { CulturePack } from './types';

const CATEGORIES = ['livingAdult', 'minor', 'deceased'] as const satisfies readonly (keyof PrivacyDefaults)[];

/**
 * Who an audience admits, by core's rules: the person's own claimants (and
 * their guardians' claimants) always see; 'self' admits only them (admins when
 * nobody has claimed the person); 'admins', 'editors' and 'members' add those
 * roles, each wider than the last; `{ only }` adds the claimants of the listed
 * people. So 'self' is the narrowest audience and 'members' the widest, but
 * `{ only }` is not comparable with 'editors' or 'admins': a listed person's
 * claimant need not be an admin, and an admin need not be listed.
 */
const ROLE_WIDTH = { members: 0, editors: 1, admins: 2 } as const;

/** `a` admits nobody `b` does not, in every tree. */
function within(a: Audience, b: Audience): boolean {
  if (a === 'self' || b === 'members') return true;
  if (typeof a === 'object') return typeof b === 'object' && a.only.every((id) => b.only.includes(id));
  if (typeof b === 'object' || b === 'self') return false;
  return ROLE_WIDTH[a] >= ROLE_WIDTH[b];
}

const copyAudience = (a: Audience): Audience => (typeof a === 'object' ? { only: [...a.only] } : a);

/**
 * The widest audience within both `a` and `b` when one can be written down:
 * the narrower of two comparable audiences, or the intersection of two
 * `{ only }` lists ('self' when it is empty). undefined when `{ only }` meets
 * 'editors' or 'admins', whose common part no audience expresses.
 */
function meet(a: Audience, b: Audience): Audience | undefined {
  if (typeof a === 'object' && typeof b === 'object') {
    const keep = new Set(b.only);
    const both = [...new Set(a.only)].filter((id) => keep.has(id));
    return both.length === 0 ? 'self' : { only: both };
  }
  if (within(a, b)) return copyAudience(a);
  if (within(b, a)) return copyAudience(b);
  return undefined;
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Registered packs are not necessarily validated, so overrides are checked before use. */
function isAudience(v: unknown): v is Audience {
  if (v === 'members' || v === 'editors' || v === 'admins' || v === 'self') return true;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const only: unknown = (v as { only?: unknown }).only;
  return Object.keys(v).length === 1 && Array.isArray(only) && only.every((id) => typeof id === 'string' && id !== '');
}

/**
 * The narrower of two audiences; never wider than `a`. Order, widest first:
 * members, editors, admins, self; `{ only }` is narrower than members and
 * wider than self, and two `{ only }` lists narrow to their intersection
 * ('self' when it is empty). `{ only }` and 'editors' or 'admins' are not
 * comparable (a listed claimant need not be an admin): then `a` is kept, so
 * narrowerAudience(base, override) can never widen the base.
 */
export function narrowerAudience(a: Audience, b: Audience): Audience {
  return meet(a, b) ?? copyAudience(a);
}

/**
 * Narrows one base audience with the overrides of every pack, independent of
 * pack order. An override that is not comparable with the base is ignored
 * (the base stays). The others narrow it together; when two of them are not
 * comparable with each other (admins and `{ only }`, both narrower than a
 * members base), no audience is within both but 'self', which is used.
 */
function narrowBase(base: Audience, overrides: readonly Audience[]): Audience {
  let out = copyAudience(base);
  for (const o of overrides) {
    if (meet(base, o) === undefined) continue;
    out = meet(out, o) ?? 'self';
  }
  return out;
}

/**
 * Core defaults overlaid with each pack's privacy overrides, cell by cell
 * (category × field group). The result is never wider than `base`: overrides
 * narrow it, and an override not comparable with the base cell (a `{ only }`
 * list against an 'admins' or 'editors' default, or the reverse) is ignored.
 * A base cell that is missing or not an audience is 'self', as core's privacy
 * projection reads it (settings written before a field group existed), so no
 * pack can open it; a missing category table is left missing (all 'self').
 * Pure, and the same for any order of `packs`.
 */
export function mergePrivacyDefaults(base: PrivacyDefaults, packs: CulturePack[]): PrivacyDefaults {
  const out = structuredClone(base);
  for (const cat of CATEGORIES) {
    const table: unknown = out[cat];
    if (typeof table !== 'object' || table === null) continue;
    // Only known groups: an unknown key would make the result fail core's settings validation,
    // and "__proto__" would re-point the table's prototype.
    for (const group of FIELD_GROUPS) {
      const overrides: Audience[] = [];
      for (const pack of packs) {
        const table: unknown = pack.privacyDefaults?.[cat];
        if (typeof table !== 'object' || table === null || !hasOwn(table, group)) continue;
        const audience: unknown = (table as Record<string, unknown>)[group];
        if (isAudience(audience)) overrides.push(audience);
      }
      if (overrides.length === 0) continue;
      const current: unknown = hasOwn(out[cat], group) ? out[cat][group] : undefined;
      out[cat][group] = narrowBase(isAudience(current) ? current : 'self', overrides);
    }
  }
  return out;
}
