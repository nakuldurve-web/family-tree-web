/**
 * Runtime validation for records and op bodies arriving from clients.
 * Records are checked against a closed shape: unknown fields are rejected so
 * that nothing the privacy projection does not know about can be stored.
 */
import { FIELD_GROUPS } from '../model';
import type {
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
export const isPosInt = (v: unknown): v is number => isInt(v) && v >= 1;
/** A usable record key: non-empty, bounded, and never a prototype-polluting name. */
export function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 256 && v !== '__proto__';
}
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
    (v.original === undefined || isStr(v.original)) &&
    (v.approx === undefined || isApprox(v.approx))
  );
}

export function isGeoLocation(v: unknown): boolean {
  if (!isObj(v)) return false;
  for (const k of Object.keys(v)) if (!['lat', 'lng', 'tz', 'elevation', 'label'].includes(k)) return false;
  return (
    isNum(v.lat) && v.lat >= -90 && v.lat <= 90 &&
    isNum(v.lng) && v.lng >= -180 && v.lng <= 180 &&
    isStr(v.tz) &&
    (v.elevation === undefined || isNum(v.elevation)) &&
    (v.label === undefined || isStr(v.label))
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
  isObj(v) && Object.keys(v).length === 2 && oneOf(NAME_PART_TYPES)(v.type) && isStr(v.value);
const isPartners = (v: unknown): boolean => Array.isArray(v) && v.length === 2 && v.every(isId);
const isOrder = (v: unknown): boolean => isObj(v) && Object.entries(v).every(([k, n]) => isId(k) && isPosInt(n));
const isScope = (v: unknown): boolean =>
  v === 'family' || (isObj(v) && Object.keys(v).length === 1 && isId(v.userId));
const isConsent = (v: unknown): boolean =>
  isObj(v) && Object.keys(v).length === 2 && isId(v.grantedBy) && isNum(v.at);
const isAttrValue = (v: unknown): boolean => v === null || isStr(v) || isNum(v) || isBool(v);
const isStrRecord = (v: unknown): boolean => isObj(v) && Object.values(v).every(isStr);
const isNonEmptyStr = (v: unknown): boolean => isStr(v) && v.length > 0;

export const ENTITY_SHAPES: Readonly<Record<EntityKind, Shape>> = {
  person: {
    id: req(isId),
    sex: req(oneOf(SEXES)),
    living: req(oneOf(LIVING)),
    placeholder: opt(isBool),
    claimedBy: opt(isId),
    managedBy: opt(isUniqueIdArray),
    privacy: opt(isPrivacyOverride),
    createdBy: req(isStr),
    createdAt: req(isNum),
    deletedAt: opt(isNum),
  },
  name: {
    id: req(isId),
    personId: req(isId),
    kind: req(oneOf(NAME_KINDS)),
    script: req(isNonEmptyStr),
    parts: req((v) => Array.isArray(v) && v.every(isNamePart)),
    primary: req(isBool),
    variantOf: opt(isId),
    deletedAt: opt(isNum),
  },
  parentLink: {
    id: req(isId),
    childId: req(isId),
    parentId: req(isId),
    kind: req(oneOf(PARENT_LINK_KINDS)),
    unionId: opt(isId),
    siblingRank: opt(isPosInt),
    deletedAt: opt(isNum),
  },
  union: {
    id: req(isId),
    partners: req(isPartners),
    kind: req(oneOf(UNION_KINDS)),
    status: req(oneOf(UNION_STATUSES)),
    start: opt(isFamilyDate),
    end: opt(isFamilyDate),
    order: opt(isOrder),
    deletedAt: opt(isNum),
  },
  tie: {
    id: req(isId),
    fromId: req(isId),
    toId: req(isId),
    kind: req(oneOf(TIE_KINDS)),
    occasion: opt(isStr),
    label: opt(isStr),
    deletedAt: opt(isNum),
  },
  event: {
    id: req(isId),
    personId: opt(isId),
    unionId: opt(isId),
    type: req(oneOf(EVENT_TYPES)),
    customType: opt(isStr),
    date: opt(isFamilyDate),
    placeId: opt(isId),
    description: opt(isStr),
    observeBy: opt(oneOf(OBSERVE_BY)),
    observedParts: opt(isDateParts),
    deletedAt: opt(isNum),
  },
  attribute: {
    id: req(isId),
    personId: req(isId),
    key: req(isNonEmptyStr),
    value: { check: isAttrValue, optional: false },
    sensitivity: req(oneOf(SENSITIVITIES)),
    consent: opt(isConsent),
    deletedAt: opt(isNum),
  },
  place: {
    id: req(isId),
    name: req(isStr),
    names: opt(isStrRecord),
    location: opt(isGeoLocation),
    deletedAt: opt(isNum),
  },
  media: {
    id: req(isId),
    kind: req(oneOf(MEDIA_KINDS)),
    storageKey: req(isStr),
    mime: req(isStr),
    bytes: req(isNonNegNum),
    personIds: req(isUniqueIdArray),
    caption: opt(isStr),
    audience: opt(isAudience),
    uploadedBy: req(isStr),
    createdAt: req(isNum),
    deletedAt: opt(isNum),
  },
  note: {
    id: req(isId),
    personId: opt(isId),
    body: req(isStr),
    authorUserId: req(isStr),
    audience: opt(isAudience),
    createdAt: req(isNum),
    deletedAt: opt(isNum),
  },
  termOverride: {
    id: req(isId),
    scope: req(isScope),
    path: req(isStr),
    variant: req(isStr),
    term: req(isStr),
    deletedAt: opt(isNum),
  },
};

export const MEMBER_SHAPE: Shape = {
  userId: req(isId),
  role: req(oneOf(ROLES)),
  personId: opt(isId),
  displayName: opt(isStr),
  joinedAt: req(isNum),
  removedAt: opt(isNum),
};

export const CLAIM_SHAPE: Shape = {
  id: req(isId),
  personId: req(isId),
  userId: req(isId),
  status: req(oneOf(CLAIM_STATUSES)),
  inviteCode: opt(isStr),
  requestedAt: req(isNum),
  decidedBy: opt(isStr),
  decidedAt: opt(isNum),
};

export const SUGGESTION_SHAPE: Shape = {
  id: req(isId),
  authorUserId: req(isId),
  ops: req(Array.isArray),
  status: req(oneOf(SUGGESTION_STATUSES)),
  comment: opt(isStr),
  createdAt: req(isNum),
  decidedBy: opt(isStr),
  decidedAt: opt(isNum),
};

export const SETTINGS_SHAPE: Shape = {
  name: req(isStr),
  packs: req(isStrArray),
  defaultVariant: req(isStr),
  referenceLocation: opt(isGeoLocation),
  privacy: req(isPrivacyDefaults),
  founderIds: opt(isUniqueIdArray),
  minorAge: req((v) => isNum(v) && v >= 0 && v <= 150),
  createdAt: req(isNum),
};

export const OPTIONAL_SETTINGS_KEYS = ['referenceLocation', 'founderIds'] as const;

// ───────────── op body structure ─────────────

const OP_TYPES = [
  'entity.put', 'entity.patch', 'entity.delete', 'entity.restore', 'siblings.reorder', 'person.merge',
  'person.unmerge', 'settings.patch', 'member.put', 'member.patch', 'member.remove', 'claim.request',
  'claim.decide', 'suggestion.create', 'suggestion.decide', 'governance.restore', 'batch',
] as const;

export const isOpType = oneOf(OP_TYPES);

/**
 * Structural check of an op body (field presence and primitive types, recursing into batches).
 * Record contents are validated when the body is applied.
 */
export function bodyShapeError(body: unknown, depth = 0): string | null {
  if (depth > 16) return 'op nesting too deep';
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
      return entityOk() && isId(body.id) && (body.at === undefined || isNum(body.at)) ? null : 'entity.delete needs entity and id';
    case 'entity.restore':
      return entityOk() && isId(body.id) ? null : 'entity.restore needs entity and id';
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
    case 'suggestion.create':
      return isObj(body.suggestion) ? null : 'suggestion.create needs suggestion';
    case 'suggestion.decide':
      return isId(body.id) && oneOf(['approved', 'rejected', 'withdrawn'] as const)(body.status) && (body.comment === undefined || isStr(body.comment))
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
