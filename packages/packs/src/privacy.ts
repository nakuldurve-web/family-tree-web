/**
 * Tree privacy defaults from core's defaults plus each enabled pack's
 * overrides. When sources disagree the narrowest audience wins, so enabling a
 * pack can only make data more private, never less.
 */
import { FIELD_GROUPS, type Audience, type PrivacyDefaults } from '@ft/core';
import type { CulturePack } from './types';

const CATEGORIES = ['livingAdult', 'minor', 'deceased'] as const satisfies readonly (keyof PrivacyDefaults)[];

/**
 * Width order, widest first: members < editors < admins < { only } < self.
 * `{ only }` sits between admins and self: it always includes the 'self' set
 * and never implies admins.
 */
function narrowness(a: Audience): number {
  if (typeof a === 'object') return 3;
  switch (a) {
    case 'members':
      return 0;
    case 'editors':
      return 1;
    case 'admins':
      return 2;
    case 'self':
      return 4;
  }
}

const copyAudience = (a: Audience): Audience => (typeof a === 'object' ? { only: [...a.only] } : a);

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Registered packs are not necessarily validated, so overrides are checked before use. */
function isAudience(v: unknown): v is Audience {
  if (v === 'members' || v === 'editors' || v === 'admins' || v === 'self') return true;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const only: unknown = (v as { only?: unknown }).only;
  return Object.keys(v).length === 1 && Array.isArray(only) && only.every((id) => typeof id === 'string' && id !== '');
}

/** The narrower of two audiences. Two `{ only }` lists narrow to their intersection ('self' when empty). */
export function narrowerAudience(a: Audience, b: Audience): Audience {
  if (typeof a === 'object' && typeof b === 'object') {
    const keep = new Set(b.only);
    const both = [...new Set(a.only)].filter((id) => keep.has(id));
    return both.length === 0 ? 'self' : { only: both };
  }
  return narrowness(b) > narrowness(a) ? copyAudience(b) : copyAudience(a);
}

/** Core defaults overlaid with each pack's privacy overrides (narrowest audience wins). Pure. */
export function mergePrivacyDefaults(base: PrivacyDefaults, packs: CulturePack[]): PrivacyDefaults {
  const out = structuredClone(base);
  for (const pack of packs) {
    const overrides = pack.privacyDefaults;
    if (!overrides) continue;
    for (const cat of CATEGORIES) {
      const table: unknown = overrides[cat];
      if (typeof table !== 'object' || table === null) continue;
      // Only known groups: an unknown key would make the result fail core's settings validation,
      // and "__proto__" would re-point the table's prototype.
      for (const group of FIELD_GROUPS) {
        if (!hasOwn(table, group)) continue;
        const audience: unknown = (table as Record<string, unknown>)[group];
        if (!isAudience(audience)) continue;
        const current: Audience | undefined = out[cat][group];
        out[cat][group] = current === undefined ? copyAudience(audience) : narrowerAudience(current, audience);
      }
    }
  }
  return out;
}
