/**
 * Pack fields as person attributes, regional availability, and the privacy
 * group an attribute key falls into.
 */
import type { FieldGroup } from '@ft/core';
import type { CulturePack, FieldDef } from './types';

/**
 * European Economic Area: the EU-27 plus Iceland, Liechtenstein and Norway
 * (ISO 3166-1 alpha-2). "EL" is the EU's own code for Greece and is accepted
 * as an alias of "GR".
 */
export const EEA_COUNTRIES: ReadonlySet<string> = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO',
]);
const COUNTRY_ALIASES: Readonly<Record<string, string>> = { EL: 'GR' };

const normRegion = (region: string): string => {
  const up = region.trim().toUpperCase();
  return COUNTRY_ALIASES[up] ?? up;
};

/** Whether a region code is an EEA country (or the "EEA" group itself). Case-insensitive. */
export function isEEA(region: string): boolean {
  const r = normRegion(region);
  return r === 'EEA' || EEA_COUNTRIES.has(r);
}

/** Attribute key for a pack field, e.g. "india.gotra". */
export function fieldKey(pack: CulturePack, field: FieldDef): string {
  return `${pack.id}.${field.key}`;
}

/** Whether `field` may be offered in `region` (undefined region: no restriction). */
export function fieldAllowedIn(field: FieldDef, region?: string): boolean {
  if (region === undefined || region.trim() === '' || !field.disabledIn || field.disabledIn.length === 0) return true;
  const r = normRegion(region);
  const eea = isEEA(r);
  return !field.disabledIn.some((d) => {
    const nd = normRegion(d);
    return nd === r || (eea && nd === 'EEA');
  });
}

/** Fields offered in a region (ISO country; EEA members also match "EEA"). Pure: returns a new array. */
export function fieldsFor(pack: CulturePack, region?: string): FieldDef[] {
  return pack.fields.filter((f) => fieldAllowedIn(f, region));
}

/** Look up the FieldDef for an attribute key across packs (first pack wins). */
export function fieldForKey(packs: CulturePack[], key: string): { pack: CulturePack; field: FieldDef } | undefined {
  if (typeof key !== 'string') return undefined;
  for (const pack of packs) {
    const prefix = `${pack.id}.`;
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const field = pack.fields.find((f) => f.key === rest);
    if (field) return { pack, field };
  }
  return undefined;
}

/**
 * The privacy group of an attribute: "contact.*" keys are contact details;
 * special-category values, and values of fields the pack defines as special,
 * are 'special' whatever the field's group says; then the pack field's own
 * group, else plain 'attributes'.
 */
export function groupForAttribute(packs: CulturePack[], key: string, sensitivity: 'normal' | 'special'): FieldGroup {
  if (typeof key === 'string' && key.startsWith('contact.')) return 'contact';
  // Anything but an explicit 'normal' is treated as special, as core's privacy projection does.
  if (sensitivity !== 'normal') return 'special';
  const field = fieldForKey(packs, key)?.field;
  // A special field stored with the wrong sensitivity (or a pack that misfiles it) must not become less private.
  if (field?.sensitivity !== undefined && field.sensitivity !== 'normal') return 'special';
  return field?.group ?? 'attributes';
}
