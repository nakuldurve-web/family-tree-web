/* PUBLIC API CONTRACT — implementations replace the stubs; keep these signatures. */
import type { EventType, FieldGroup, Id, PrivacyDefaults, TreeState, UserId } from '@ft/core';
import type { CalendarContext, GregorianDay, Occurrence } from '@ft/dates';
import type { CulturePack, FieldDef, ResolvedVariant } from './types';
export * from './types';

const todo = (name: string): never => { throw new Error(`@ft/packs: ${name} not implemented`); };

/** Parse and validate unknown JSON as a CulturePack (zod). Throws an Error listing every problem. */
export function validatePack(_input: unknown): CulturePack { return todo('validatePack'); }
/** Semantic checks beyond the schema: patterns parse, every variant has a term or fallback words, field keys unique, defaultVariant exists… Returns problems. */
export function checkPack(_pack: CulturePack): string[] { return todo('checkPack'); }
export function registerPack(_pack: CulturePack): void { todo('registerPack'); }
export function getPack(_id: string): CulturePack | undefined { return todo('getPack'); }
export function listPacks(): CulturePack[] { return todo('listPacks'); }
/** Resolve "<pack>/<variant>" (or "<pack>" for its default variant). Throws if unknown. */
export function resolveVariant(_fullId: string): ResolvedVariant { return todo('resolveVariant'); }
/** Attribute key for a pack field, e.g. "india.gotra". */
export function fieldKey(_pack: CulturePack, _field: FieldDef): string { return todo('fieldKey'); }
/** Fields offered in a region (ISO country; EEA members also match "EEA"). */
export function fieldsFor(_pack: CulturePack, _region?: string): FieldDef[] { return todo('fieldsFor'); }
/** Look up the FieldDef for an attribute key across packs. */
export function fieldForKey(_packs: CulturePack[], _key: string): { pack: CulturePack; field: FieldDef } | undefined { return todo('fieldForKey'); }
/** Core defaults overlaid with each pack's privacy overrides (narrowest audience wins on conflict). */
export function mergePrivacyDefaults(_base: PrivacyDefaults, _packs: CulturePack[]): PrivacyDefaults { return todo('mergePrivacyDefaults'); }

export interface ReminderItem {
  reminderId: string;
  personId?: Id;
  eventId?: Id;
  eventType?: EventType;
  occurrence: Occurrence;
  /** Days from `from` to the occurrence. */
  inDays: number;
}
export interface UpcomingOptions {
  from: GregorianDay;
  days: number;
  ctx: CalendarContext;
  packs: CulturePack[];
  /** Reminder ids switched on (defaults to each pack's defaultOn reminders). */
  enabled?: string[];
  /** Only events the viewer may see (respect privacy) when set. */
  viewer?: UserId;
  /** Only events of people who are deceased / living, when needed by the reminder. Default: rules decide (death reminders only for deceased). */
}
/** Upcoming reminders across the tree in [from, from+days], sorted by date. */
export function upcomingReminders(_state: TreeState, _opts: UpcomingOptions): ReminderItem[] { return todo('upcomingReminders'); }
/** The privacy group of an attribute key given the packs (contact.* → contact, special fields → special). */
export function groupForAttribute(_packs: CulturePack[], _key: string, _sensitivity: 'normal' | 'special'): FieldGroup { return todo('groupForAttribute'); }
