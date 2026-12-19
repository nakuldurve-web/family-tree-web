/**
 * Compile-time drift detection: z.infer of each schema must equal the matching
 * core / dates type. Exact equality (toEqualTypeOf) is required because mutual
 * assignability alone misses a schema that drops or adds an optional field
 * ({ a: string } and { a: string; b?: number } are assignable both ways).
 * These assertions are checked by `tsc` (pnpm typecheck); the runtime test
 * bodies are trivially true.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type {
  Attribute,
  AttributeGroup,
  AttributeValue,
  Audience,
  Claim,
  ClaimStatus,
  EntityKind,
  EventType,
  FieldGroup,
  LifeEvent,
  LivingStatus,
  MediaItem,
  MediaKind,
  Member,
  Name,
  NameKind,
  NamePart,
  NamePartType,
  Note,
  ObserveBy,
  Op,
  OpBody,
  OpErrorCode,
  OpType,
  ParentLink,
  ParentLinkKind,
  Person,
  Place,
  PrivacyDefaults,
  Role,
  SeqOp,
  Sensitivity,
  Sex,
  Suggestion,
  SuggestionStatus,
  TermOverride,
  Tie,
  TieKind,
  TreeSettings,
  TreeState,
  Union,
  UnionKind,
  UnionStatus,
} from '@ft/core';
import type {
  CalendarId,
  DateParts,
  DateQualifier,
  FamilyDate,
  GenericParts,
  GeoLocation,
  GregorianParts,
  HinduParts,
  LunarParts,
  Masa,
  Paksha,
} from '@ft/dates';
import type {
  ClientMessage,
  InferredOpBody,
  OpRejectCode,
  ParsedRouteRequest,
  RouteRequest,
  RouteResponse,
  ServerMessage,
} from '../src/index';
import {
  AttributeGroupSchema,
  AttributeSchema,
  AttributeValueSchema,
  ClientOpBodySchema,
  ClientOpSchema,
  EntityForgetSchema,
  AudienceSchema,
  BatchSchema,
  CalendarIdSchema,
  ClaimDecideSchema,
  ClaimRequestSchema,
  ClaimSchema,
  ClaimStatusSchema,
  DatePartsSchema,
  DateQualifierSchema,
  EntityDeleteSchema,
  EntityKindSchema,
  EntityPatchSchema,
  EntityPutSchema,
  EntityRestoreSchema,
  EventTypeSchema,
  FamilyDateSchema,
  FieldGroupSchema,
  GenericPartsSchema,
  GeoLocationSchema,
  GovernanceRestoreSchema,
  GregorianPartsSchema,
  HinduPartsSchema,
  LifeEventSchema,
  LivingStatusSchema,
  LunarPartsSchema,
  MasaSchema,
  MediaItemSchema,
  MediaKindSchema,
  MemberPatchSchema,
  MemberPutSchema,
  MemberRemoveSchema,
  MemberSchema,
  NameKindSchema,
  NamePartSchema,
  NamePartTypeSchema,
  NameSchema,
  NoteSchema,
  ObserveBySchema,
  OpBodySchema,
  OpSchema,
  PakshaSchema,
  ParentLinkKindSchema,
  ParentLinkSchema,
  PersonMergeSchema,
  PersonSchema,
  PersonUnmergeSchema,
  PlaceSchema,
  PrivacyDefaultsSchema,
  RoleSchema,
  SensitivitySchema,
  SeqOpSchema,
  SettingsPatchSchema,
  SexSchema,
  SiblingsReorderSchema,
  SuggestionCreateSchema,
  SuggestionDecideSchema,
  SuggestionSchema,
  SuggestionStatusSchema,
  TermOverrideSchema,
  TieKindSchema,
  TieSchema,
  TreeSettingsSchema,
  TreeStateSchema,
  UnionKindSchema,
  UnionSchema,
  UnionStatusSchema,
  OP_BODY_SCHEMAS,
} from '../src/index';

type Body<T extends OpType> = Extract<OpBody, { type: T }>;

describe('dates types', () => {
  it('equal the @ft/dates types exactly', () => {
    expectTypeOf<z.infer<typeof CalendarIdSchema>>().toEqualTypeOf<CalendarId>();
    expectTypeOf<z.infer<typeof DateQualifierSchema>>().toEqualTypeOf<DateQualifier>();
    expectTypeOf<z.infer<typeof MasaSchema>>().toEqualTypeOf<Masa>();
    expectTypeOf<z.infer<typeof PakshaSchema>>().toEqualTypeOf<Paksha>();

    expectTypeOf<z.infer<typeof GregorianPartsSchema>>().toEqualTypeOf<GregorianParts>();
    expectTypeOf<z.infer<typeof HinduPartsSchema>>().toEqualTypeOf<HinduParts>();
    expectTypeOf<z.infer<typeof LunarPartsSchema>>().toEqualTypeOf<LunarParts>();
    expectTypeOf<z.infer<typeof GenericPartsSchema>>().toEqualTypeOf<GenericParts>();
    expectTypeOf<z.infer<typeof DatePartsSchema>>().toEqualTypeOf<DateParts>();
    expectTypeOf<z.infer<typeof FamilyDateSchema>>().toEqualTypeOf<FamilyDate>();
    expectTypeOf<z.infer<typeof GeoLocationSchema>>().toEqualTypeOf<GeoLocation>();
  });
});

describe('enum types', () => {
  it('equal the core unions exactly', () => {
    expectTypeOf<z.infer<typeof SexSchema>>().toEqualTypeOf<Sex>();
    expectTypeOf<z.infer<typeof LivingStatusSchema>>().toEqualTypeOf<LivingStatus>();
    expectTypeOf<z.infer<typeof NamePartTypeSchema>>().toEqualTypeOf<NamePartType>();
    expectTypeOf<z.infer<typeof NameKindSchema>>().toEqualTypeOf<NameKind>();
    expectTypeOf<z.infer<typeof ParentLinkKindSchema>>().toEqualTypeOf<ParentLinkKind>();
    expectTypeOf<z.infer<typeof UnionKindSchema>>().toEqualTypeOf<UnionKind>();
    expectTypeOf<z.infer<typeof UnionStatusSchema>>().toEqualTypeOf<UnionStatus>();
    expectTypeOf<z.infer<typeof TieKindSchema>>().toEqualTypeOf<TieKind>();
    expectTypeOf<z.infer<typeof EventTypeSchema>>().toEqualTypeOf<EventType>();
    expectTypeOf<z.infer<typeof ObserveBySchema>>().toEqualTypeOf<ObserveBy>();
    expectTypeOf<z.infer<typeof SensitivitySchema>>().toEqualTypeOf<Sensitivity>();
    expectTypeOf<z.infer<typeof MediaKindSchema>>().toEqualTypeOf<MediaKind>();
    expectTypeOf<z.infer<typeof RoleSchema>>().toEqualTypeOf<Role>();
    expectTypeOf<z.infer<typeof ClaimStatusSchema>>().toEqualTypeOf<ClaimStatus>();
    expectTypeOf<z.infer<typeof SuggestionStatusSchema>>().toEqualTypeOf<SuggestionStatus>();
    expectTypeOf<z.infer<typeof FieldGroupSchema>>().toEqualTypeOf<FieldGroup>();
    expectTypeOf<z.infer<typeof AttributeGroupSchema>>().toEqualTypeOf<AttributeGroup>();
    expectTypeOf<z.infer<typeof EntityKindSchema>>().toEqualTypeOf<EntityKind>();
    expectTypeOf<keyof typeof OP_BODY_SCHEMAS>().toEqualTypeOf<OpType>();
    expectTypeOf<OpErrorCode>().toExtend<OpRejectCode>();
  });
});

describe('record types', () => {
  it('equal the @ft/core types exactly', () => {
    expectTypeOf<z.infer<typeof AudienceSchema>>().toEqualTypeOf<Audience>();
    expectTypeOf<z.infer<typeof PrivacyDefaultsSchema>>().toEqualTypeOf<PrivacyDefaults>();

    expectTypeOf<z.infer<typeof PersonSchema>>().toEqualTypeOf<Person>();
    expectTypeOf<z.infer<typeof NamePartSchema>>().toEqualTypeOf<NamePart>();
    expectTypeOf<z.infer<typeof NameSchema>>().toEqualTypeOf<Name>();
    expectTypeOf<z.infer<typeof ParentLinkSchema>>().toEqualTypeOf<ParentLink>();
    expectTypeOf<z.infer<typeof UnionSchema>>().toEqualTypeOf<Union>();
    expectTypeOf<z.infer<typeof TieSchema>>().toEqualTypeOf<Tie>();
    expectTypeOf<z.infer<typeof LifeEventSchema>>().toEqualTypeOf<LifeEvent>();
    expectTypeOf<z.infer<typeof AttributeValueSchema>>().toEqualTypeOf<AttributeValue>();
    expectTypeOf<z.infer<typeof AttributeSchema>>().toEqualTypeOf<Attribute>();
    expectTypeOf<z.infer<typeof PlaceSchema>>().toEqualTypeOf<Place>();
    expectTypeOf<z.infer<typeof MediaItemSchema>>().toEqualTypeOf<MediaItem>();
    expectTypeOf<z.infer<typeof NoteSchema>>().toEqualTypeOf<Note>();
    expectTypeOf<z.infer<typeof TermOverrideSchema>>().toEqualTypeOf<TermOverride>();
    expectTypeOf<z.infer<typeof MemberSchema>>().toEqualTypeOf<Member>();
    expectTypeOf<z.infer<typeof ClaimSchema>>().toEqualTypeOf<Claim>();
    expectTypeOf<z.infer<typeof SuggestionSchema>>().toEqualTypeOf<Suggestion>();
    expectTypeOf<z.infer<typeof TreeSettingsSchema>>().toEqualTypeOf<TreeSettings>();
    expectTypeOf<z.infer<typeof TreeStateSchema>>().toEqualTypeOf<TreeState>();
  });
});

describe('op types', () => {
  it('each op variant equals its core body exactly', () => {
    expectTypeOf<z.infer<typeof EntityPutSchema>>().toEqualTypeOf<Body<'entity.put'>>();
    expectTypeOf<z.infer<typeof EntityPatchSchema>>().toEqualTypeOf<Body<'entity.patch'>>();
    expectTypeOf<z.infer<typeof EntityDeleteSchema>>().toEqualTypeOf<Body<'entity.delete'>>();
    expectTypeOf<z.infer<typeof EntityRestoreSchema>>().toEqualTypeOf<Body<'entity.restore'>>();
    expectTypeOf<z.infer<typeof EntityForgetSchema>>().toEqualTypeOf<Body<'entity.forget'>>();
    expectTypeOf<z.infer<typeof SiblingsReorderSchema>>().toEqualTypeOf<Body<'siblings.reorder'>>();
    expectTypeOf<z.infer<typeof PersonMergeSchema>>().toEqualTypeOf<Body<'person.merge'>>();
    expectTypeOf<z.infer<typeof PersonUnmergeSchema>>().toEqualTypeOf<Body<'person.unmerge'>>();
    expectTypeOf<z.infer<typeof SettingsPatchSchema>>().toEqualTypeOf<Body<'settings.patch'>>();
    expectTypeOf<z.infer<typeof MemberPutSchema>>().toEqualTypeOf<Body<'member.put'>>();
    expectTypeOf<z.infer<typeof MemberPatchSchema>>().toEqualTypeOf<Body<'member.patch'>>();
    expectTypeOf<z.infer<typeof MemberRemoveSchema>>().toEqualTypeOf<Body<'member.remove'>>();
    expectTypeOf<z.infer<typeof ClaimRequestSchema>>().toEqualTypeOf<Body<'claim.request'>>();
    expectTypeOf<z.infer<typeof ClaimDecideSchema>>().toEqualTypeOf<Body<'claim.decide'>>();
    expectTypeOf<z.infer<typeof SuggestionCreateSchema>>().toEqualTypeOf<Body<'suggestion.create'>>();
    expectTypeOf<z.infer<typeof SuggestionDecideSchema>>().toEqualTypeOf<Body<'suggestion.decide'>>();
    expectTypeOf<z.infer<typeof GovernanceRestoreSchema>>().toEqualTypeOf<Body<'governance.restore'>>();
    expectTypeOf<z.infer<typeof BatchSchema>>().toEqualTypeOf<Body<'batch'>>();
  });

  it('the dispatched body, Op and SeqOp match core', () => {
    expectTypeOf<InferredOpBody>().toEqualTypeOf<OpBody>();
    expectTypeOf<z.infer<typeof OpBodySchema>>().toEqualTypeOf<OpBody>();
    expectTypeOf<z.infer<typeof OpSchema>>().toEqualTypeOf<Op>();
    // The client direction refuses some values, not some types: core's authorize is the authority on what a client may send.
    expectTypeOf<z.infer<typeof ClientOpBodySchema>>().toEqualTypeOf<OpBody>();
    expectTypeOf<z.infer<typeof ClientOpSchema>>().toEqualTypeOf<Op>();
    // expect-type cannot compare SeqOp's nested intersection exactly; mutual assignability plus
    // equal key sets catches the same drift (a missing or extra envelope field, optional or not).
    expectTypeOf<z.infer<typeof SeqOpSchema>>().toExtend<SeqOp>();
    expectTypeOf<SeqOp>().toExtend<z.infer<typeof SeqOpSchema>>();
    expectTypeOf<keyof z.infer<typeof SeqOpSchema>>().toEqualTypeOf<keyof SeqOp>();
    expectTypeOf<z.infer<typeof SeqOpSchema>>().toEqualTypeOf<OpBody & { opId: string; actor: string; hlc: string; seq: number }>();
  });
});

describe('message and route types', () => {
  it('carry core ops and state', () => {
    type ClientOps = Extract<ClientMessage, { t: 'ops' }>['ops'][number];
    type ServerOps = Extract<ServerMessage, { t: 'ops' }>['ops'][number];
    type Snapshot = Extract<ServerMessage, { t: 'snapshot' }>['state'];
    expectTypeOf<ClientOps>().toEqualTypeOf<Op>();
    expectTypeOf<ServerOps>().toExtend<SeqOp>();
    expectTypeOf<SeqOp>().toExtend<ServerOps>();
    expectTypeOf<keyof ServerOps>().toEqualTypeOf<keyof SeqOp>();
    expectTypeOf<Snapshot>().toEqualTypeOf<TreeState>();
    expectTypeOf<Extract<ServerMessage, { t: 'welcome' }>['role']>().toEqualTypeOf<Role>();
  });

  it('distinguish client input from parsed requests', () => {
    expectTypeOf<RouteRequest<'createInvite'>['expiresInDays']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ParsedRouteRequest<'createInvite'>['expiresInDays']>().toEqualTypeOf<number>();
    expectTypeOf<RouteRequest<'createInvite'>['role']>().toEqualTypeOf<'admin' | 'editor' | 'contributor' | 'viewer'>();
    expectTypeOf<RouteRequest<'me'>>().toEqualTypeOf<undefined>();
    expectTypeOf<RouteResponse<'exportTree'>>().toEqualTypeOf<undefined>();
    expectTypeOf<RouteResponse<'listTrees'>[number]['plan']>().toEqualTypeOf<'free' | 'family'>();
    expectTypeOf<RouteResponse<'createTree'>>().toEqualTypeOf<{ treeId: string }>();
  });
});
