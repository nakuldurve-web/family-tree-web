/**
 * Runtime validation for records and op bodies arriving from clients.
 * Records are checked against a closed shape: unknown fields are rejected so
 * that nothing the privacy projection does not know about can be stored.
 */
import { ATTRIBUTE_GROUPS, FIELD_GROUPS, RECORD_LIMITS, SOURCE_HASH_PATTERN } from '../model';
import type {
  AttributeGroup,
  Audience,
  EntityKind,
  EventType,
  FieldGroup,
  MediaKind,
  NameKind,
  NamePartType,
  ObserveBy,
  ParentLinkKind,
  Role,
  Sensitivity,
  Sex,
  TieKind,
  UnionKind,
  UnionStatus,
  LivingStatus,
  ClaimStatus,
  SuggestionStatus,
} from '../model';
import { hasOwn } from './collections';

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export const isStr = (v: unknown): v is string => typeof v === 'string';
export const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const isNonNegNum = (v: unknown): v is number => isNum(v) && v >= 0;
export const isInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v);
/** A positive safe integer (ranks, orders, counts). */
export const isPosInt = (v: unknown): v is number => isInt(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER;
/** A non-negative safe integer (byte sizes). */
export const isNonNegInt = (v: unknown): v is number => isInt(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
/** Epoch milliseconds: an integer a Date can hold, not before 1970 (the wire's Millis). */
export const isMillis = (v: unknown): v is number => isInt(v) && v >= 0 && v <= RECORD_LIMITS.millis;

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
/**
 * A usable record key: 1 to 64 characters of [A-Za-z0-9_-] (the wire's id rule; UUIDs qualify),
 * and never the prototype-polluting "__proto__".
 */
export function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= RECORD_LIMITS.id && ID_PATTERN.test(v) && v !== '__proto__';
}
/** Free text within the wire's MAX_STRING. */
export const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= RECORD_LIMITS.text;
/** A display name within the wire's MAX_NAME. */
export const isDisplayName = (v: unknown): v is string => typeof v === 'string' && v.length <= RECORD_LIMITS.displayName;
/** A machine token within the wire's MAX_TOKEN. */
export const isToken = (v: unknown): v is string => typeof v === 'string' && v.length <= RECORD_LIMITS.token;
/** A loosely typed user reference (createdBy, uploadedBy, decidedBy …): any string up to the id length. */
export const isUserRef = (v: unknown): v is string => typeof v === 'string' && v.length <= RECORD_LIMITS.id;
export function isIdArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isId);
}
export function isUniqueIdArray(v: unknown): v is string[] {
  return isIdArray(v) && new Set(v).size === v.length;
}
export function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}

export function oneOf<T extends string>(values: readonly T[]): (v: unknown) => v is T {
  return (v: unknown): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);
}

export const SEXES: readonly Sex[] = ['female', 'male', 'other', 'unknown'];
export const LIVING: readonly LivingStatus[] = ['living', 'deceased', 'unknown'];
export const NAME_PART_TYPES: readonly NamePartType[] = [
  'given', 'surname', 'father-name', 'husband-name', 'patronymic', 'nasab', 'kunya', 'laqab', 'middle',
  'nickname', 'day-name', 'praise-name', 'generation', 'honorific', 'title', 'suffix', 'other',
];
export const NAME_KINDS: readonly NameKind[] = ['birth', 'married', 'alias', 'religious', 'nickname'];
export const PARENT_LINK_KINDS: readonly ParentLinkKind[] = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'];
export const UNION_KINDS: readonly UnionKind[] = ['marriage', 'partnership', 'engagement', 'unknown'];
export const UNION_STATUSES: readonly UnionStatus[] = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'];
export const TIE_KINDS: readonly TieKind[] = ['godparent', 'co-parent', 'kafala', 'milk', 'guardian', 'sworn', 'other'];
export const EVENT_TYPES: readonly EventType[] = [
  'birth', 'death', 'burial', 'cremation', 'marriage', 'divorce', 'naming', 'thread-ceremony', 'graduation',
  'migration', 'residence', 'occupation', 'custom',
];
export const OBSERVE_BY: readonly ObserveBy[] = ['gregorian', 'hindu', 'east-asian-lunar', 'hijri', 'hebrew'];
export const SENSITIVITIES: readonly Sensitivity[] = ['normal', 'special'];
export const MEDIA_KINDS: readonly MediaKind[] = ['photo', 'document', 'audio', 'video'];
export const ROLES: readonly Role[] = ['owner', 'admin', 'editor', 'contributor', 'viewer'];
export const CLAIM_STATUSES: readonly ClaimStatus[] = ['pending', 'approved', 'rejected', 'revoked'];
export const SUGGESTION_STATUSES: readonly SuggestionStatus[] = ['pending', 'approved', 'rejected', 'withdrawn'];
const CALENDARS = [
  'gregorian', 'hindu-amanta', 'hindu-purnimanta', 'hijri', 'hebrew', 'chinese-lunar', 'korean-lunar',
  'vietnamese-lunar', 'bikram-sambat', 'bangla',
] as const;
const QUALIFIERS = ['exact', 'about', 'before', 'after', 'calculated', 'estimated'] as const;
const DATE_PART_KEYS = ['calendar', 'year', 'month', 'day', 'masa', 'adhik', 'paksha', 'tithi', 'leapMonth'];

export function isAudience(v: unknown): v is Audience {
  if (v === 'members' || v === 'editors' || v === 'admins' || v === 'self') return true;
  return isObj(v) && Object.keys(v).length === 1 && hasOwn(v, 'only') && isIdArray(v.only);
}

export function isFieldGroup(v: unknown): v is FieldGroup {
  return typeof v === 'string' && (FIELD_GROUPS as readonly string[]).includes(v);
}

/** A field group an attribute may be filed under (see ATTRIBUTE_GROUPS). */
export function isAttributeGroup(v: unknown): v is AttributeGroup {
  return typeof v === 'string' && (ATTRIBUTE_GROUPS as readonly string[]).includes(v);
}

export function isPrivacyOverride(v: unknown): boolean {
  return isObj(v) && Object.entries(v).every(([k, a]) => isFieldGroup(k) && (a === undefined || isAudience(a)));
}

function isAudienceTable(v: unknown): boolean {
  return (
    isObj(v) &&
    Object.keys(v).every(isFieldGroup) &&
    FIELD_GROUPS.every((g) => hasOwn(v, g) && isAudience(v[g]))
  );
}

export function isPrivacyDefaults(v: unknown): boolean {
  return (
    isObj(v) &&
    Object.keys(v).length === 3 &&
    isAudienceTable(v.livingAdult) &&
    isAudienceTable(v.minor) &&
    isAudienceTable(v.deceased)
  );
}

export function isDateParts(v: unknown): boolean {
  if (!isObj(v) || !oneOf(CALENDARS)(v.calendar)) return false;
  for (const [k, x] of Object.entries(v)) {
    if (!DATE_PART_KEYS.includes(k)) return false;
    if (k === 'calendar') continue;
    if (x !== undefined && !isNum(x) && !isStr(x) && !isBool(x)) return false;
  }
  return true;
}

function isApprox(v: unknown): boolean {
  if (!isObj(v) || !isInt(v.year)) return false;
  for (const k of Object.keys(v)) if (!['year', 'month', 'day'].includes(k)) return false;
  if (v.month !== undefined && !(isInt(v.month) && v.month >= 1 && v.month <= 12)) return false;
  if (v.day !== undefined && !(isInt(v.day) && v.day >= 1 && v.day <= 31)) return false;
  return true;
}

export function isFamilyDate(v: unknown): boolean {
  if (!isObj(v)) return false;
  for (const k of Object.keys(v)) if (!['parts', 'qualifier', 'rangeEnd', 'original', 'approx'].includes(k)) return false;
  return (
    isDateParts(v.parts) &&
    (v.qualifier === undefined || oneOf(QUALIFIERS)(v.qualifier)) &&
    (v.rangeEnd === undefined || isDateParts(v.rangeEnd)) &&
    (v.original === undefined || isText(v.original)) &&
    (v.approx === undefined || isApprox(v.approx))
  );
}

export function isGeoLocation(v: unknown): boolean {
  if (!isObj(v)) return false;
  for (const k of Object.keys(v)) if (!['lat', 'lng', 'tz', 'elevation', 'label'].includes(k)) return false;
  return (
    isNum(v.lat) && v.lat >= -90 && v.lat <= 90 &&
    isNum(v.lng) && v.lng >= -180 && v.lng <= 180 &&
    isStr(v.tz) && v.tz.length <= RECORD_LIMITS.id &&
    (v.elevation === undefined || isNum(v.elevation)) &&
    (v.label === undefined || isText(v.label))
  );
}

// ───────────── closed record shapes ─────────────

export interface FieldSpec {
  check: (v: unknown) => boolean;
  optional?: boolean;
}
export type Shape = Readonly<Record<string, FieldSpec>>;

const req = (check: (v: unknown) => boolean): FieldSpec => ({ check });
const opt = (check: (v: unknown) => boolean): FieldSpec => ({ check, optional: true });

/** Returns a message describing the first problem, or null when `v` matches `shape`. */
export function shapeError(v: unknown, shape: Shape, what: string): string | null {
  if (!isObj(v)) return `${what} must be an object`;
  for (const k of Object.keys(v)) if (!hasOwn(shape, k)) return `${what}: unknown field "${k}"`;
  for (const [k, spec] of Object.entries(shape)) {
    const x = v[k];
    if (x === undefined) {
      if (!spec.optional) return `${what}: missing field "${k}"`;
      continue;
    }
    if (!spec.check(x)) return `${what}: invalid value for "${k}"`;
  }
  return null;
}

const isNamePart = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length === 2 && oneOf(NAME_PART_TYPES)(v.type) && isText(v.value);
const isPartners = (v: unknown): boolean => Array.isArray(v) && v.length === 2 && v.every(isId);
const isOrder = (v: unknown): boolean => isObj(v) && Object.entries(v).every(([k, n]) => isId(k) && isPosInt(n));
const isScope = (v: unknown): boolean =>
  v === 'family' || (isObj(v) && Object.keys(v).length === 1 && isId(v.userId));
const isConsent = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length === 2 && isId(v.grantedBy) && isMillis(v.at);
const isAttrValue = (v: unknown): boolean => v === null || isText(v) || isNum(v) || isBool(v);
const isTextRecord = (v: unknown): boolean => isObj(v) && Object.values(v).every(isText);
const isNonEmptyToken = (v: unknown): boolean => isToken(v) && v.length > 0;
const isStorageKey = (v: unknown): boolean => isStr(v) && v.length <= RECORD_LIMITS.storageKey;
const isMediaThumb = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length === 3 && isStorageKey(v.storageKey) && isToken(v.mime) && isNonNegInt(v.bytes);
const isSourceHash = (v: unknown): boolean => isStr(v) && SOURCE_HASH_PATTERN.test(v);

export const ENTITY_SHAPES: Readonly<Record<EntityKind, Shape>> = {
  person: {
    id: req(isId),
    sex: req(oneOf(SEXES)),
    living: req(oneOf(LIVING)),
    placeholder: opt(isBool),
    claimedBy: opt(isId),
    managedBy: opt(isUniqueIdArray),
    privacy: opt(isPrivacyOverride),
    createdBy: req(isUserRef),
    createdAt: req(isMillis),
    deletedAt: opt(isMillis),
  },
  name: {
    id: req(isId),
    personId: req(isId),
    kind: req(oneOf(NAME_KINDS)),
    script: req(isNonEmptyToken),
    parts: req((v) => Array.isArray(v) && v.every(isNamePart)),
    primary: req(isBool),
    variantOf: opt(isId),
    deletedAt: opt(isMillis),
  },
  parentLink: {
    id: req(isId),
    childId: req(isId),
    parentId: req(isId),
    kind: req(oneOf(PARENT_LINK_KINDS)),
    unionId: opt(isId),
    siblingRank: opt(isPosInt),
    deletedAt: opt(isMillis),
  },
  union: {
    id: req(isId),
    partners: req(isPartners),
    kind: req(oneOf(UNION_KINDS)),
    status: req(oneOf(UNION_STATUSES)),
    start: opt(isFamilyDate),
    end: opt(isFamilyDate),
    order: opt(isOrder),
    deletedAt: opt(isMillis),
  },
  tie: {
    id: req(isId),
    fromId: req(isId),
    toId: req(isId),
    kind: req(oneOf(TIE_KINDS)),
    occasion: opt(isText),
    label: opt(isText),
    deletedAt: opt(isMillis),
  },
  event: {
    id: req(isId),
    personId: opt(isId),
    unionId: opt(isId),
    type: req(oneOf(EVENT_TYPES)),
    customType: opt(isText),
    date: opt(isFamilyDate),
    placeId: opt(isId),
    description: opt(isText),
    observeBy: opt(oneOf(OBSERVE_BY)),
    observedParts: opt(isDateParts),
    deletedAt: opt(isMillis),
  },
  attribute: {
    id: req(isId),
    personId: req(isId),
    key: req(isNonEmptyToken),
    value: { check: isAttrValue, optional: false },
    sensitivity: req(oneOf(SENSITIVITIES)),
    group: opt(isAttributeGroup),
    consent: opt(isConsent),
    deletedAt: opt(isMillis),
  },
  place: {
    id: req(isId),
    name: req(isText),
    names: opt(isTextRecord),
    location: opt(isGeoLocation),
    deletedAt: opt(isMillis),
  },
  media: {
    id: req(isId),
    kind: req(oneOf(MEDIA_KINDS)),
    storageKey: req(isStorageKey),
    mime: req(isToken),
    bytes: req(isNonNegInt),
    personIds: req(isUniqueIdArray),
    caption: opt(isText),
    audience: opt(isAudience),
    thumb: opt(isMediaThumb),
    profileFor: opt(isUniqueIdArray),
    sourceHash: opt(isSourceHash),
    uploadedBy: req(isUserRef),
    createdAt: req(isMillis),
    deletedAt: opt(isMillis),
  },
  note: {
    id: req(isId),
    personId: opt(isId),
    body: req(isText),
    authorUserId: req(isUserRef),
    audience: opt(isAudience),
    createdAt: req(isMillis),
    deletedAt: opt(isMillis),
  },
  termOverride: {
    id: req(isId),
    scope: req(isScope),
    personId: opt(isId),
    path: req(isToken),
    variant: req(isToken),
    term: req(isText),
    deletedAt: opt(isMillis),
  },
};

export const MEMBER_SHAPE: Shape = {
  userId: req(isId),
  role: req(oneOf(ROLES)),
  personId: opt(isId),
  displayName: opt(isDisplayName),
  joinedAt: req(isMillis),
  removedAt: opt(isMillis),
};

export const CLAIM_SHAPE: Shape = {
  id: req(isId),
  personId: req(isId),
  userId: req(isId),
  status: req(oneOf(CLAIM_STATUSES)),
  inviteCode: opt(isUserRef),
  requestedAt: req(isMillis),
  decidedBy: opt(isUserRef),
  decidedAt: opt(isMillis),
};

export const SUGGESTION_SHAPE: Shape = {
  id: req(isId),
  authorUserId: req(isId),
  ops: req(Array.isArray),
  hiddenOps: opt(isPosInt),
  status: req(oneOf(SUGGESTION_STATUSES)),
  comment: opt(isText),
  createdAt: req(isMillis),
  decidedBy: opt(isUserRef),
  decidedAt: opt(isMillis),
};

export const SETTINGS_SHAPE: Shape = {
  name: req(isDisplayName),
  packs: req((v) => Array.isArray(v) && v.every(isToken)),
  defaultVariant: req(isToken),
  referenceLocation: opt(isGeoLocation),
  privacy: req(isPrivacyDefaults),
  founderIds: opt(isUniqueIdArray),
  minorAge: req((v) => isNum(v) && v >= 0 && v <= 150),
  createdAt: req(isMillis),
};

export const OPTIONAL_SETTINGS_KEYS = ['referenceLocation', 'founderIds'] as const;

// ───────────── op body structure ─────────────

const OP_TYPES = [
  'entity.put', 'entity.patch', 'entity.delete', 'entity.restore', 'entity.forget', 'siblings.reorder', 'person.merge',
  'person.unmerge', 'settings.patch', 'member.put', 'member.patch', 'member.remove', 'claim.request',
  'claim.decide', 'suggestion.create', 'suggestion.decide', 'governance.restore', 'batch',
] as const;

export const isOpType = oneOf(OP_TYPES);

/**
 * Structural check of an op body (field presence and primitive types, recursing into batches
 * and the ops of a suggestion.create). Record contents are validated when the body is applied.
 * `depth` is the body's nesting level below the top-level body: every batch.ops and
 * Suggestion.ops array adds one, and nothing may sit deeper than RECORD_LIMITS.opDepth.
 */
export function bodyShapeError(body: unknown, depth = 0): string | null {
  if (depth > RECORD_LIMITS.opDepth) return 'op nesting too deep';
  if (!isObj(body)) return 'op must be an object';
  if (!isOpType(body.type)) return `unknown op type "${typeof body.type === 'string' ? body.type : typeof body.type}"`;
  const entityOk = (): boolean => oneOf(['person', 'name', 'parentLink', 'union', 'tie', 'event', 'attribute', 'place', 'media', 'note', 'termOverride'] as const)(body.entity);
  switch (body.type) {
    case 'entity.put':
      return entityOk() && isObj(body.value) ? null : 'entity.put needs entity and value';
    case 'entity.patch':
      return entityOk() && isId(body.id) && isObj(body.patch) && (body.unset === undefined || isStrArray(body.unset))
        ? null
        : 'entity.patch needs entity, id and patch';
    case 'entity.delete':
      return entityOk() && isId(body.id) && (body.at === undefined || isMillis(body.at)) ? null : 'entity.delete needs entity and id';
    case 'entity.restore':
      return entityOk() && isId(body.id) ? null : 'entity.restore needs entity and id';
    case 'entity.forget':
      return entityOk() && isId(body.id) ? null : 'entity.forget needs entity and id';
    case 'siblings.reorder':
      return isId(body.parentId) && isIdArray(body.childIds) ? null : 'siblings.reorder needs parentId and childIds';
    case 'person.merge':
      return isId(body.keepId) && isId(body.mergeId) ? null : 'person.merge needs keepId and mergeId';
    case 'person.unmerge':
      return isId(body.keepId) && isId(body.mergeId) && isObj(body.restore) ? null : 'person.unmerge needs keepId, mergeId and restore';
    case 'settings.patch':
      return isObj(body.patch) && (body.unset === undefined || isStrArray(body.unset)) ? null : 'settings.patch needs patch';
    case 'member.put':
      return isObj(body.member) ? null : 'member.put needs member';
    case 'member.patch':
      return isId(body.userId) && isObj(body.patch) && (body.unset === undefined || isStrArray(body.unset)) ? null : 'member.patch needs userId and patch';
    case 'member.remove':
      return isId(body.userId) ? null : 'member.remove needs userId';
    case 'claim.request':
      return isObj(body.claim) ? null : 'claim.request needs claim';
    case 'claim.decide':
      return isId(body.id) && oneOf(['approved', 'rejected', 'revoked'] as const)(body.status) ? null : 'claim.decide needs id and status';
    case 'suggestion.create': {
      if (!isObj(body.suggestion)) return 'suggestion.create needs suggestion';
      const ops: unknown = body.suggestion.ops;
      if (Array.isArray(ops)) {
        for (const part of ops) {
          const e = bodyShapeError(part, depth + 1);
          if (e) return e;
        }
      }
      return null;
    }
    case 'suggestion.decide':
      return isId(body.id) && oneOf(['approved', 'rejected', 'withdrawn'] as const)(body.status) && (body.comment === undefined || isText(body.comment))
        ? null
        : 'suggestion.decide needs id and status';
    case 'governance.restore':
      for (const k of ['members', 'claims', 'suggestions', 'persons']) {
        const x = body[k];
        if (x !== undefined && !(Array.isArray(x) && x.every(isObj))) return `governance.restore: ${k} must be an array of records`;
      }
      return null;
    case 'batch': {
      if (!Array.isArray(body.ops)) return 'batch needs ops';
      for (const part of body.ops) {
        const e = bodyShapeError(part, depth + 1);
        if (e) return e;
      }
      return null;
    }
  }
}
