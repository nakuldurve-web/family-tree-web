import type { Audience, EventType, FieldGroup, ObserveBy, ParentLinkKind, PrivacyDefaults, TieKind } from '@ft/core';
import type { CalendarId, FixedObservanceId, TithiObservance } from '@ft/dates';
import type { KinshipRuleSet } from '@ft/kinship';
import type { NameRules } from '@ft/names';

/** Localised text keyed by BCP 47 locale, e.g. { "en": "Gotra", "mr-IN": "गोत्र" }. "en" is required. */
export type LocalText = { en: string } & Record<string, string>;

export interface PackVariant {
  /** Short id unique within the pack, e.g. "mr", "hi", "en-IN". Full id is "<pack>/<variant>". */
  id: string;
  label: LocalText;
  /** BCP 47 locale for UI strings and formatting, e.g. "mr-IN". */
  locale: string;
  /** Calendar for anniversaries/tithis, e.g. "hindu-amanta". */
  calendar: CalendarId;
  /** Primary script for names, e.g. "Deva". */
  script: string;
  /** Text direction of the script. */
  direction: 'ltr' | 'rtl';
  /** Name rules for this variant (falls back to pack-level `names`). */
  names?: NameRules;
}

export interface FieldOption {
  value: string;
  label: LocalText;
}

/** A pack-defined person field. Stored as Attribute with key "<pack>.<key>". */
export interface FieldDef {
  /** Key without pack prefix, e.g. "gotra". */
  key: string;
  label: LocalText;
  help?: LocalText;
  type: 'text' | 'select' | 'place' | 'boolean';
  options?: FieldOption[];
  sensitivity: 'normal' | 'special';
  /**
   * Privacy group the field belongs to ("special" for special-category data). attributeFor
   * stores it as `Attribute.group`, which core enforces on top of the key and sensitivity.
   * Never "media" or "relationships" (core rejects them on attributes; checkPack reports them).
   */
  group: FieldGroup;
  /** Inherited down the father's line, the mother's line, or not at all. */
  inherit: 'patrilineal' | 'matrilineal' | 'none';
  /** For inherited fields: does a person keep their birth value after marriage? (true = yes) */
  keepOnMarriage: boolean;
  /** Regions (ISO 3166-1 alpha-2, or "EEA") where this field must not be offered. */
  disabledIn?: string[];
}

/** A reminder the pack offers. */
export interface ReminderDef {
  id: string;
  label: LocalText;
  /** Event-based reminders repeat an event's date; fixed ones are calendar observances. */
  source: { kind: 'event'; eventType: EventType; observeBy: ObserveBy } | { kind: 'fixed'; observance: FixedObservanceId };
  /** For tithi-based reminders, which moment of the day decides the tithi. */
  tithiObservance?: TithiObservance;
  /** Whether new members get this reminder switched on. */
  defaultOn: boolean;
  /** Days before the date to send the reminder. */
  leadDays: number[];
}

export interface CulturePack {
  /** Stable id, e.g. "india". */
  id: string;
  /** Semver of the pack data. */
  version: string;
  name: LocalText;
  description?: LocalText;
  variants: PackVariant[];
  /** Default variant id. */
  defaultVariant: string;
  kinship: KinshipRuleSet;
  /** Pack-level name rules (variants may override). */
  names: NameRules;
  fields: FieldDef[];
  calendars: CalendarId[];
  reminders: ReminderDef[];
  /** Overrides on top of the core privacy defaults. */
  privacyDefaults?: Partial<{ [K in keyof PrivacyDefaults]: Partial<Record<FieldGroup, Audience>> }>;
  /** Parent-link kinds this pack exposes in the UI. */
  linkKinds: ParentLinkKind[];
  /** Tie kinds this pack exposes in the UI. */
  tieKinds: TieKind[];
}

/** A pack together with one chosen variant, with variant-level overrides applied. */
export interface ResolvedVariant {
  pack: CulturePack;
  variant: PackVariant;
  /** "<pack>/<variant>" */
  fullId: string;
  names: NameRules;
}
