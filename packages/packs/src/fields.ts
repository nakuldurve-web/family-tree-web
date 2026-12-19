/**
 * Pack fields as person attributes, regional availability, and the privacy
 * groups an attribute falls into.
 */
import { ATTRIBUTE_GROUPS, newId, type Attribute, type AttributeGroup, type AttributeValue, type FieldGroup, type Id } from '@ft/core';
import type { CulturePack, FieldDef, ResolvedVariant } from './types';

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

const isAttributeGroup = (v: unknown): v is AttributeGroup => typeof v === 'string' && (ATTRIBUTE_GROUPS as readonly string[]).includes(v);

/**
 * The `Attribute.group` a pack gives an attribute (what attributeFor stores):
 * "contact.*" keys are contact details; special-category values, and values of
 * fields the pack defines as special, are 'special' whatever the field's group
 * says; then the pack field's own group, else plain 'attributes'.
 *
 * Always a group core accepts on an attribute: a field filed under 'media' or
 * 'relationships' (core rejects those; checkPack reports them) gets 'special'.
 *
 * Core shows an attribute only when this group AND the groups its key and
 * sensitivity imply are all visible to the viewer: see groupsForAttribute for
 * the full list core enforces.
 */
export function groupForAttribute(packs: CulturePack[], key: string, sensitivity: 'normal' | 'special'): AttributeGroup {
  if (typeof key === 'string' && key.startsWith('contact.')) return 'contact';
  // Anything but an explicit 'normal' is treated as special, as core's privacy projection does.
  if (sensitivity !== 'normal') return 'special';
  const field = fieldForKey(packs, key)?.field;
  if (field === undefined) return 'attributes';
  // A special field stored with the wrong sensitivity (or a pack that misfiles it) must not become less private.
  if (field.sensitivity !== 'normal') return 'special';
  return isAttributeGroup(field.group) ? field.group : 'special';
}

/**
 * Every field group core's privacy projection requires the viewer to see before
 * it shows this attribute, in core's order: 'contact' for "contact.*" keys,
 * 'special' unless the sensitivity is exactly 'normal', 'attributes' when
 * neither applies, plus the stored `group`. null when the stored group is not
 * one core accepts: core then hides the attribute from everyone.
 *
 * This reads the attribute alone, as core does: an attribute stored without a
 * group is governed by its key and sensitivity only, whatever its pack field says.
 */
export function groupsForAttribute(attribute: Pick<Attribute, 'key' | 'sensitivity'> & { group?: unknown }): FieldGroup[] | null {
  const groups: FieldGroup[] = [];
  if (typeof attribute.key === 'string' && attribute.key.startsWith('contact.')) groups.push('contact');
  if (attribute.sensitivity !== 'normal') groups.push('special');
  if (groups.length === 0) groups.push('attributes');
  if (attribute.group !== undefined) {
    if (!isAttributeGroup(attribute.group)) return null;
    if (!groups.includes(attribute.group)) groups.push(attribute.group);
  }
  return groups;
}

export interface AttributeForOptions {
  /** Record id; default a fresh newId(). */
  id?: Id;
  /** Consent for a special-category value. */
  consent?: Attribute['consent'];
  /** When given, refuse a field that is not offered in this region (see fieldAllowedIn). */
  region?: string;
}

const isResolvedVariant = (v: CulturePack | ResolvedVariant): v is ResolvedVariant =>
  typeof (v as Partial<ResolvedVariant>).fullId === 'string' && typeof (v as Partial<ResolvedVariant>).pack === 'object';

/** Why `value` does not fit `field`, or null when it does. */
function valueProblem(field: FieldDef, value: AttributeValue): string | null {
  const isText = typeof value === 'string' && value.trim() !== '';
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'select': {
      const options = (field.options ?? []).map((o) => o.value);
      return typeof value === 'string' && options.includes(value) ? null : `must be one of ${options.join(', ') || '(no options)'}`;
    }
    case 'place':
      return isText ? null : 'must be a place id or name';
    case 'text':
    default:
      return isText ? null : 'must be non-blank text';
  }
}

/**
 * A new Attribute for a pack field, ready for an `entity.put`: key
 * "<pack>.<field>", sensitivity from the field, and group from
 * groupForAttribute, so core's privacy projection applies the field's group.
 *
 * `key` is the field key ("gotra") or the full attribute key ("india.gotra").
 * Throws when the pack has no such field, the value does not fit the field's
 * type (text and place: non-blank string; select: one of its option values;
 * boolean: true or false), or `opts.region` is given and the field is not
 * offered there.
 */
export function attributeFor(
  packOrVariant: CulturePack | ResolvedVariant,
  key: string,
  value: AttributeValue,
  personId: Id,
  opts: AttributeForOptions = {},
): Attribute {
  const pack = isResolvedVariant(packOrVariant) ? packOrVariant.pack : packOrVariant;
  const prefix = `${pack.id}.`;
  const bare = typeof key === 'string' && key.startsWith(prefix) ? key.slice(prefix.length) : key;
  const field = pack.fields.find((f) => f.key === bare);
  if (!field) throw new Error(`@ft/packs: pack "${pack.id}" has no field "${String(key)}"`);
  const fullKey = fieldKey(pack, field);
  const problem = valueProblem(field, value);
  if (problem !== null) throw new Error(`@ft/packs: "${fullKey}" ${problem}`);
  if (opts.region !== undefined && !fieldAllowedIn(field, opts.region)) {
    throw new Error(`@ft/packs: "${fullKey}" is not offered in ${opts.region}`);
  }
  const sensitivity = field.sensitivity === 'normal' ? 'normal' : 'special';
  const attribute: Attribute = {
    id: opts.id ?? newId(),
    personId,
    key: fullKey,
    value,
    sensitivity,
    group: groupForAttribute([pack], fullKey, sensitivity),
  };
  if (opts.consent !== undefined) attribute.consent = { ...opts.consent };
  return attribute;
}
