/**
 * Display names on the server: the name rules of a tree's default variant (from
 * its culture pack), used for invite previews and GEDCOM exports. A tree
 * without a known pack shows stored name parts in their stored order.
 */
import type { TreeSettings } from '@ft/core';
import type { NameRules } from '@ft/names';
import { indiaPack, INDIA_PACK_ID } from '@ft/pack-india';
import { resolvePackVariant, type CulturePack } from '@ft/packs';

const PACKS: ReadonlyMap<string, CulturePack> = new Map([[INDIA_PACK_ID, indiaPack]]);

/** No display order: resolveName then shows the stored parts as they are. */
const PLAIN_RULES: NameRules = { display: { full: [], short: [], formal: [], sort: [], initials: [] }, scripts: ['Latn'] };

/** The name rules of the tree's default variant, or plain rules. */
export function nameRulesFor(settings: Pick<TreeSettings, 'defaultVariant' | 'packs'>): NameRules {
  const variant = typeof settings.defaultVariant === 'string' ? settings.defaultVariant : '';
  const slash = variant.indexOf('/');
  const packId = slash > 0 ? variant.slice(0, slash) : (settings.packs?.[0] ?? '');
  const pack = PACKS.get(packId);
  if (!pack) return PLAIN_RULES;
  try {
    return resolvePackVariant(pack, slash > 0 ? variant : undefined).names;
  } catch {
    return PLAIN_RULES;
  }
}
