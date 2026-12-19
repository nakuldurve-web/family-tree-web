/* PUBLIC API CONTRACT — culture packs as data: schema, semantic checks, registry, fields, privacy, reminders. */
export * from './types';

export {
  validatePack, formatIssuePath, formatIssues,
  CulturePackSchema, PackVariantSchema, FieldDefSchema, FieldOptionSchema, ReminderDefSchema, LocalTextSchema,
  NameRulesSchema, ComputedPartRuleSchema, KinshipRuleSetSchema,
} from './schema';
export { checkPack, loadPack, FIELD_KEY_RE } from './check';
export {
  registerPack, getPack, listPacks, resolveVariant, resolvePackVariant, unregisterPack, clearPacks, type RegisterPackOptions,
} from './registry';
export { comparePackVersions } from './version';
export {
  fieldKey, fieldsFor, fieldForKey, fieldAllowedIn, groupForAttribute, groupsForAttribute, attributeFor, isEEA, EEA_COUNTRIES,
  type AttributeForOptions,
} from './fields';
export { mergePrivacyDefaults, narrowerAudience } from './privacy';
export { upcomingReminders, type ReminderItem, type UpcomingOptions } from './reminders';
export { OBSERVE_BY_CALENDARS, FIXED_OBSERVANCE_CALENDARS } from './enums';
