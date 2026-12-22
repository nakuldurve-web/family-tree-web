/**
 * Strict schemas for the core record types (packages/core/src/model.ts).
 *
 * Every object rejects unknown keys: the privacy projection whitelists known
 * fields, and a field it does not know about must never be stored. The schemas
 * are structural (types, enums, bounds); invariants that need the rest of the
 * tree (dangling references, cycles, one primary name per script …) are checked
 * by @ft/core when an op is applied.
 *
 * Entity schemas stay plain ZodObjects (no refinements) so that ops can derive
 * their patch schemas with `.omit().partial()`.
 */
import { z } from 'zod';
import { FamilyDateSchema, DatePartsSchema, GeoLocationSchema } from './dates';
import { MAX_STORAGE_KEY } from './limits';
import {
  DisplayNameSchema,
  FiniteSchema,
  FreeTextSchema,
  IdSchema,
  InviteCodeSchema,
  MillisSchema,
  PositiveIntSchema,
  ScriptCodeSchema,
  TokenSchema,
  UserIdSchema,
  UserRefSchema,
  uniqueArray,
} from './primitives';

// ───────────── enums (tuples mirror the core unions; tests check they stay equal) ─────────────

export const SEX_VALUES = ['female', 'male', 'other', 'unknown'] as const;
export const SexSchema = z.enum(SEX_VALUES);

export const LIVING_STATUS_VALUES = ['living', 'deceased', 'unknown'] as const;
export const LivingStatusSchema = z.enum(LIVING_STATUS_VALUES);

export const NAME_PART_TYPES = [
  'given',
  'surname',
  'father-name',
  'husband-name',
  'patronymic',
  'nasab',
  'kunya',
  'laqab',
  'middle',
  'nickname',
  'day-name',
  'praise-name',
  'generation',
  'honorific',
  'title',
  'suffix',
  'other',
] as const;
export const NamePartTypeSchema = z.enum(NAME_PART_TYPES);

export const NAME_KINDS = ['birth', 'married', 'alias', 'religious', 'nickname'] as const;
export const NameKindSchema = z.enum(NAME_KINDS);

export const PARENT_LINK_KINDS = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'] as const;
export const ParentLinkKindSchema = z.enum(PARENT_LINK_KINDS);

export const UNION_KINDS = ['marriage', 'partnership', 'engagement', 'unknown'] as const;
export const UnionKindSchema = z.enum(UNION_KINDS);

export const UNION_STATUSES = ['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown'] as const;
export const UnionStatusSchema = z.enum(UNION_STATUSES);

export const TIE_KINDS = ['godparent', 'co-parent', 'kafala', 'milk', 'guardian', 'sworn', 'other'] as const;
export const TieKindSchema = z.enum(TIE_KINDS);

export const EVENT_TYPES = [
  'birth',
  'death',
  'burial',
  'cremation',
  'marriage',
  'divorce',
  'naming',
  'thread-ceremony',
  'graduation',
  'migration',
  'residence',
  'occupation',
  'custom',
] as const;
export const EventTypeSchema = z.enum(EVENT_TYPES);

export const OBSERVE_BY_VALUES = ['gregorian', 'hindu', 'east-asian-lunar', 'hijri', 'hebrew'] as const;
export const ObserveBySchema = z.enum(OBSERVE_BY_VALUES);

export const SENSITIVITY_VALUES = ['normal', 'special'] as const;
export const SensitivitySchema = z.enum(SENSITIVITY_VALUES);

export const MEDIA_KINDS = ['photo', 'document', 'audio', 'video'] as const;
export const MediaKindSchema = z.enum(MEDIA_KINDS);

export const ROLES = ['owner', 'admin', 'editor', 'contributor', 'viewer'] as const;
export const RoleSchema = z.enum(ROLES);

export const CLAIM_STATUSES = ['pending', 'approved', 'rejected', 'revoked'] as const;
export const ClaimStatusSchema = z.enum(CLAIM_STATUSES);

export const SUGGESTION_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const SuggestionStatusSchema = z.enum(SUGGESTION_STATUSES);

export const FIELD_GROUP_VALUES = [
  'names',
  'dates',
  'places',
  'contact',
  'attributes',
  'special',
  'media',
  'notes',
  'relationships',
] as const;
export const FieldGroupSchema = z.enum(FIELD_GROUP_VALUES);

/**
 * Field groups an Attribute.group may name (core's ATTRIBUTE_GROUPS): every field group
 * except 'media' and 'relationships', which describe files and links, never a field value.
 */
export const ATTRIBUTE_GROUP_VALUES = ['names', 'dates', 'places', 'contact', 'attributes', 'special', 'notes'] as const;
export const AttributeGroupSchema = z.enum(ATTRIBUTE_GROUP_VALUES);

export const ENTITY_KINDS = [
  'person',
  'name',
  'parentLink',
  'union',
  'tie',
  'event',
  'attribute',
  'place',
  'media',
  'note',
  'termOverride',
] as const;
export const EntityKindSchema = z.enum(ENTITY_KINDS);

// ───────────── privacy ─────────────

export const AudienceSchema = z.union([
  z.enum(['members', 'editors', 'admins', 'self']),
  z.object({ only: z.array(IdSchema) }).strict(),
]);

/** A complete visibility table: every field group must be present. */
export const AudienceTableSchema = z
  .object({
    names: AudienceSchema,
    dates: AudienceSchema,
    places: AudienceSchema,
    contact: AudienceSchema,
    attributes: AudienceSchema,
    special: AudienceSchema,
    media: AudienceSchema,
    notes: AudienceSchema,
    relationships: AudienceSchema,
  })
  .strict();

export const PrivacyDefaultsSchema = z
  .object({
    livingAdult: AudienceTableSchema,
    minor: AudienceTableSchema,
    deceased: AudienceTableSchema,
  })
  .strict();

/** Per-person overrides: any subset of field groups (unknown groups are rejected by the key schema). */
export const PrivacyOverrideSchema = z.record(FieldGroupSchema, AudienceSchema);

// ───────────── entities ─────────────

export const PersonSchema = z
  .object({
    id: IdSchema,
    sex: SexSchema,
    living: LivingStatusSchema,
    placeholder: z.boolean().optional(),
    claimedBy: UserIdSchema.optional(),
    managedBy: uniqueArray(IdSchema).optional(),
    privacy: PrivacyOverrideSchema.optional(),
    createdBy: UserRefSchema,
    createdAt: MillisSchema,
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const NamePartSchema = z
  .object({
    type: NamePartTypeSchema,
    value: FreeTextSchema,
  })
  .strict();

export const NameSchema = z
  .object({
    id: IdSchema,
    personId: IdSchema,
    kind: NameKindSchema,
    script: ScriptCodeSchema,
    parts: z.array(NamePartSchema),
    primary: z.boolean(),
    variantOf: IdSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const ParentLinkSchema = z
  .object({
    id: IdSchema,
    childId: IdSchema,
    parentId: IdSchema,
    kind: ParentLinkKindSchema,
    unionId: IdSchema.optional(),
    siblingRank: PositiveIntSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const UnionSchema = z
  .object({
    id: IdSchema,
    partners: z.tuple([IdSchema, IdSchema]),
    kind: UnionKindSchema,
    status: UnionStatusSchema,
    start: FamilyDateSchema.optional(),
    end: FamilyDateSchema.optional(),
    order: z.record(IdSchema, PositiveIntSchema).optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const TieSchema = z
  .object({
    id: IdSchema,
    fromId: IdSchema,
    toId: IdSchema,
    kind: TieKindSchema,
    occasion: FreeTextSchema.optional(),
    label: FreeTextSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const LifeEventSchema = z
  .object({
    id: IdSchema,
    personId: IdSchema.optional(),
    unionId: IdSchema.optional(),
    type: EventTypeSchema,
    customType: FreeTextSchema.optional(),
    date: FamilyDateSchema.optional(),
    placeId: IdSchema.optional(),
    description: FreeTextSchema.optional(),
    observeBy: ObserveBySchema.optional(),
    observedParts: DatePartsSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const AttributeValueSchema = z.union([FreeTextSchema, FiniteSchema, z.boolean(), z.null()]);

export const ConsentSchema = z
  .object({
    grantedBy: UserIdSchema,
    at: MillisSchema,
  })
  .strict();

export const AttributeSchema = z
  .object({
    id: IdSchema,
    personId: IdSchema,
    /** Namespaced key: "<pack>.<field>", "contact.<kind>" or "custom.<slug>". */
    key: TokenSchema.min(1),
    value: AttributeValueSchema,
    sensitivity: SensitivitySchema,
    /**
     * Privacy field group of the value (from the pack's FieldDef.group). It only narrows
     * visibility: core shows the attribute when this group and the groups implied by the
     * key and sensitivity are all visible to the viewer.
     */
    group: AttributeGroupSchema.optional(),
    consent: ConsentSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const PlaceSchema = z
  .object({
    id: IdSchema,
    name: FreeTextSchema,
    /** The place name in other scripts, keyed by ISO 15924 code. */
    names: z.record(ScriptCodeSchema, FreeTextSchema).optional(),
    location: GeoLocationSchema.optional(),
    deletedAt: MillisSchema.optional(),
  })
  .strict();

/** A syntactically valid MIME type ("type/subtype", lower or mixed case, no parameters). */
export const MimeTypeSchema = z
  .string()
  .max(127)
  .regex(/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/, 'must be a MIME type such as "image/jpeg"');

/** "sha256:" and 64 lower-case hex digits (core SOURCE_HASH_PATTERN; a test keeps them equal). */
export const SourceHashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const MediaThumbSchema = z
  .object({
    storageKey: z.string().min(1).max(MAX_STORAGE_KEY),
    mime: MimeTypeSchema,
    bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

/**
 * Stored media keep any well-formed MIME type (legacy imports may carry types
 * outside today's upload allow-list); new uploads are checked against
 * MEDIA_MIME_TYPES by the upload-url request schema.
 */
export const MediaItemSchema = z
  .object({
    id: IdSchema,
    kind: MediaKindSchema,
    /** Object key in private storage. Never a public URL. */
    storageKey: z.string().min(1).max(MAX_STORAGE_KEY),
    mime: MimeTypeSchema,
    bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    personIds: uniqueArray(IdSchema),
    caption: FreeTextSchema.optional(),
    audience: AudienceSchema.optional(),
    /** A small copy of the file (MediaThumb): shown exactly with the item. */
    thumb: MediaThumbSchema.optional(),
    /** People this item is the profile photo of (each also in personIds; core checks it). */
    profileFor: uniqueArray(IdSchema).optional(),
    /** "sha256:<hex>" of the URL the file was copied from (never the URL itself). */
    sourceHash: SourceHashSchema.optional(),
    uploadedBy: UserRefSchema,
    createdAt: MillisSchema,
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const NoteSchema = z
  .object({
    id: IdSchema,
    personId: IdSchema.optional(),
    body: FreeTextSchema,
    authorUserId: UserRefSchema,
    audience: AudienceSchema.optional(),
    createdAt: MillisSchema,
    deletedAt: MillisSchema.optional(),
  })
  .strict();

export const TermOverrideScopeSchema = z.union([z.literal('family'), z.object({ userId: UserIdSchema }).strict()]);

export const TermOverrideSchema = z
  .object({
    id: IdSchema,
    scope: TermOverrideScopeSchema,
    /** Only this person, not everyone related in the same way (personal scope only; core checks). */
    personId: IdSchema.optional(),
    /** Kinship path key as produced by @ft/kinship, e.g. "F.eB.W". */
    path: TokenSchema,
    /** Pack variant, e.g. "india/mr". */
    variant: TokenSchema,
    term: FreeTextSchema,
    deletedAt: MillisSchema.optional(),
  })
  .strict();

// ───────────── membership & governance ─────────────

export const MemberSchema = z
  .object({
    userId: UserIdSchema,
    role: RoleSchema,
    personId: IdSchema.optional(),
    displayName: DisplayNameSchema.optional(),
    joinedAt: MillisSchema,
    removedAt: MillisSchema.optional(),
  })
  .strict();

export const ClaimSchema = z
  .object({
    id: IdSchema,
    personId: IdSchema,
    userId: UserIdSchema,
    status: ClaimStatusSchema,
    inviteCode: InviteCodeSchema.optional(),
    requestedAt: MillisSchema,
    decidedBy: UserRefSchema.optional(),
    decidedAt: MillisSchema.optional(),
  })
  .strict();

// ───────────── settings ─────────────

export const TreeSettingsSchema = z
  .object({
    name: DisplayNameSchema,
    /** Enabled culture packs, e.g. ["india"]. */
    packs: z.array(TokenSchema),
    /** Default "<pack>/<variant>", e.g. "india/mr" (empty when no pack is chosen yet). */
    defaultVariant: TokenSchema,
    referenceLocation: GeoLocationSchema.optional(),
    privacy: PrivacyDefaultsSchema,
    founderIds: uniqueArray(IdSchema).optional(),
    /** Age below which a living person is a minor; core accepts 0–150. */
    minorAge: z.number().min(0).max(150),
    createdAt: MillisSchema,
  })
  .strict();

/** The entity schemas edited through the generic entity.* ops, keyed by EntityKind. */
export const ENTITY_SCHEMAS = {
  person: PersonSchema,
  name: NameSchema,
  parentLink: ParentLinkSchema,
  union: UnionSchema,
  tie: TieSchema,
  event: LifeEventSchema,
  attribute: AttributeSchema,
  place: PlaceSchema,
  media: MediaItemSchema,
  note: NoteSchema,
  termOverride: TermOverrideSchema,
} as const;

/**
 * Keys an entity.patch may never touch: `id` always, `deletedAt` (use
 * entity.delete / entity.restore) and Person.claimedBy (set only by claims).
 */
export const LOCKED_PATCH_KEYS: { readonly [K in keyof typeof ENTITY_SCHEMAS]: readonly string[] } = {
  person: ['id', 'deletedAt', 'claimedBy'],
  name: ['id', 'deletedAt'],
  parentLink: ['id', 'deletedAt'],
  union: ['id', 'deletedAt'],
  tie: ['id', 'deletedAt'],
  event: ['id', 'deletedAt'],
  attribute: ['id', 'deletedAt'],
  place: ['id', 'deletedAt'],
  media: ['id', 'deletedAt'],
  note: ['id', 'deletedAt'],
  termOverride: ['id', 'deletedAt', 'personId'],
};

function optionalKeys(shape: z.ZodRawShape): string[] {
  return Object.entries(shape)
    .filter(([, s]) => s.isOptional())
    .map(([k]) => k);
}

function unsettable(kind: keyof typeof ENTITY_SCHEMAS): readonly string[] {
  return optionalKeys(ENTITY_SCHEMAS[kind].shape).filter((key) => !LOCKED_PATCH_KEYS[kind].includes(key));
}

/** Keys an entity.patch may list in `unset`: the optional keys that are not locked. */
export const UNSETTABLE_KEYS: { readonly [K in keyof typeof ENTITY_SCHEMAS]: readonly string[] } = {
  person: unsettable('person'),
  name: unsettable('name'),
  parentLink: unsettable('parentLink'),
  union: unsettable('union'),
  tie: unsettable('tie'),
  event: unsettable('event'),
  attribute: unsettable('attribute'),
  place: unsettable('place'),
  media: unsettable('media'),
  note: unsettable('note'),
  termOverride: unsettable('termOverride'),
};

/** TreeSettings keys a settings.patch may remove. */
export const OPTIONAL_SETTINGS_KEYS: readonly string[] = optionalKeys(TreeSettingsSchema.shape);

/** Member keys a member.patch may remove. */
export const MEMBER_UNSET_KEYS = ['personId', 'displayName', 'removedAt'] as const;
