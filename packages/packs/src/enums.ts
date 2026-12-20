/**
 * Literal lists for the string unions a pack may use. Each list is checked at
 * compile time to contain every member of its union, so adding a value to a
 * shared type without updating the pack schema fails typecheck.
 */
import type { AttributeGroup, EventType, FieldGroup, NameKind, NamePartType, ObserveBy, ParentLinkKind, Sex, TieKind, UnionStatus } from '@ft/core';
import type { CalendarId, FixedObservanceId, HinduCalendarId, TithiObservance } from '@ft/dates';
import type { FallbackWordKey, KinshipConfidence, KinshipGender, KinshipReviewStatus, StepCode } from '@ft/kinship';
import type { NameContext } from '@ft/names';

/**
 * Returns `values` unchanged; the parameter type collapses to `never` (a type
 * error at the call site) when the tuple misses a member of `T`.
 */
const allOf =
  <T extends string>() =>
  <const A extends readonly [T, ...T[]]>(values: A & ([Exclude<T, A[number]>] extends [never] ? unknown : never)): A =>
    values;

export const SEXES = allOf<Sex>()(['female', 'male', 'other', 'unknown']);

export const NAME_PART_TYPES = allOf<NamePartType>()([
  'given', 'surname', 'father-name', 'husband-name', 'patronymic', 'nasab', 'kunya', 'laqab', 'middle',
  'nickname', 'day-name', 'praise-name', 'generation', 'honorific', 'title', 'suffix', 'other',
]);

export const NAME_KINDS = allOf<NameKind>()(['birth', 'married', 'alias', 'religious', 'nickname']);

export const NAME_CONTEXTS = allOf<NameContext>()(['full', 'short', 'formal', 'sort', 'initials']);

export const PARENT_LINK_KINDS = allOf<ParentLinkKind>()(['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown']);

export const UNION_STATUSES = allOf<UnionStatus>()(['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown']);

export const TIE_KINDS = allOf<TieKind>()(['godparent', 'co-parent', 'kafala', 'milk', 'guardian', 'sworn', 'other']);

export const EVENT_TYPES = allOf<EventType>()([
  'birth', 'death', 'burial', 'cremation', 'marriage', 'divorce', 'naming', 'thread-ceremony', 'graduation',
  'migration', 'residence', 'occupation', 'custom',
]);

export const OBSERVE_BY = allOf<ObserveBy>()(['gregorian', 'hindu', 'east-asian-lunar', 'hijri', 'hebrew']);

export const FIELD_GROUP_VALUES = allOf<FieldGroup>()([
  'names', 'dates', 'places', 'contact', 'attributes', 'special', 'media', 'notes', 'relationships',
]);

/** Field groups an attribute value may belong to (core's ATTRIBUTE_GROUPS): not 'media' or 'relationships'. */
export const ATTRIBUTE_GROUP_VALUES = allOf<AttributeGroup>()(['names', 'dates', 'places', 'contact', 'attributes', 'special', 'notes']);

export const CALENDAR_IDS = allOf<CalendarId>()([
  'gregorian', 'hindu-amanta', 'hindu-purnimanta', 'hijri', 'hebrew', 'chinese-lunar', 'korean-lunar',
  'vietnamese-lunar', 'bikram-sambat', 'bangla',
]);

export const HINDU_CALENDARS = allOf<HinduCalendarId>()(['hindu-amanta', 'hindu-purnimanta']);

export const FIXED_OBSERVANCES = allOf<FixedObservanceId>()([
  'pitru-paksha-start', 'sarva-pitri-amavasya', 'qingming', 'chuseok', 'dia-de-muertos',
]);

export const TITHI_OBSERVANCES = allOf<TithiObservance>()(['sunrise', 'aparahna']);

export const STEP_CODE_VALUES = allOf<StepCode>()(['F', 'M', 'P', 'S', 'D', 'C', 'B', 'Z', 'Sb', 'H', 'W', 'Sp']);

export const KINSHIP_REVIEW_STATUSES = allOf<KinshipReviewStatus>()(['draft', 'reviewed', 'disputed']);

export const KINSHIP_CONFIDENCES = allOf<KinshipConfidence>()(['low', 'medium', 'high']);

export const KINSHIP_GENDERS = allOf<KinshipGender>()(['m', 'f', 'n']);

/**
 * Keys of a fallback word table (kinship's FallbackWordKey): step codes, age-qualified sibling
 * words, and the words for a spouse step whose union is an engagement ("H~engaged": fiancé),
 * or a broken engagement ("H~engaged~former": ex-fiancé).
 */
export const FALLBACK_WORD_KEYS = allOf<FallbackWordKey>()([
  ...STEP_CODE_VALUES, 'eB', 'yB', 'eZ', 'yZ', 'eSb', 'ySb',
  'H~engaged', 'W~engaged', 'Sp~engaged', 'H~engaged~former', 'W~engaged~former', 'Sp~engaged~former',
]);

export function isHinduCalendarId(v: unknown): v is HinduCalendarId {
  return v === 'hindu-amanta' || v === 'hindu-purnimanta';
}

/**
 * Calendars that can carry a reminder observed by `observeBy`. A pack must
 * declare at least one of them for its reminders that use it.
 */
export const OBSERVE_BY_CALENDARS: Readonly<Record<ObserveBy, readonly CalendarId[]>> = {
  gregorian: ['gregorian'],
  hindu: HINDU_CALENDARS,
  'east-asian-lunar': ['chinese-lunar', 'korean-lunar', 'vietnamese-lunar'],
  hijri: ['hijri'],
  hebrew: ['hebrew'],
};

/**
 * Calendars a fixed observance belongs to (any one suffices).
 * Qingming is a solar term of the East Asian lunisolar calendars; Día de
 * Muertos is a fixed Gregorian date.
 */
export const FIXED_OBSERVANCE_CALENDARS: Readonly<Record<FixedObservanceId, readonly CalendarId[]>> = {
  'pitru-paksha-start': HINDU_CALENDARS,
  'sarva-pitri-amavasya': HINDU_CALENDARS,
  qingming: ['chinese-lunar', 'korean-lunar', 'vietnamese-lunar'],
  chuseok: ['korean-lunar'],
  'dia-de-muertos': ['gregorian'],
};
