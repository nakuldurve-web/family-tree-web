/**
 * Op schemas: OpBody (discriminated by `type`; entity ops further by `entity`),
 * Op (body + opId/actor/hlc) and SeqOp (Op + seq). Also Suggestion, whose `ops`
 * are bodies, so it lives here to keep the module graph acyclic.
 *
 * Rules beyond plain shape, mirroring what @ft/core enforces on apply:
 * - entity.patch: `patch` is a partial of the entity without `id`; it may not touch
 *   `deletedAt` (use delete/restore) or Person.claimedBy (use claims). `unset` may
 *   only list optional, unlocked keys, and never a key that `patch` also sets.
 * - settings.patch: `unset` may only list optional settings (referenceLocation, founderIds).
 * - member.patch: `unset` keys and `patch` keys are disjoint.
 * - bodies nest at most MAX_OP_DEPTH `ops` arrays deep, counted from the op (or
 *   standalone body / record) being parsed; a message's own `ops` array does not count.
 *
 * Patch values can never be `undefined` on the wire (JSON drops them); removals
 * must be sent through `unset`.
 */
import { z } from 'zod';
import type { EntityKind, Op, OpBody, OpType, SeqOp } from '@ft/core';
import { MAX_OP_DEPTH } from './limits';
import {
  FreeTextSchema,
  HlcSchema,
  IdSchema,
  MillisSchema,
  SeqSchema,
  UserIdSchema,
  UserRefSchema,
  UuidSchema,
  uniqueArray,
} from './primitives';
import {
  AttributeSchema,
  ClaimSchema,
  EntityKindSchema,
  LifeEventSchema,
  LOCKED_PATCH_KEYS,
  MEMBER_UNSET_KEYS,
  MediaItemSchema,
  MemberSchema,
  NameSchema,
  NoteSchema,
  OPTIONAL_SETTINGS_KEYS,
  ParentLinkSchema,
  PersonSchema,
  PlaceSchema,
  SuggestionStatusSchema,
  TermOverrideSchema,
  TieSchema,
  TreeSettingsSchema,
  UNSETTABLE_KEYS,
  UnionSchema,
} from './records';
import { delegate, expectObject, hasOwn, opDepthAt, splitKeys, tryDelegate, tryDelegateDetached } from './internal/delegate';

/** Late-bound reference that lets batches and suggestions contain bodies. */
const LazyOpBodySchema: z.ZodType<OpBody, z.ZodTypeDef, unknown> = z.lazy(() => OpBodySchema);

// ───────────── suggestion ─────────────

export const SuggestionSchema = z
  .object({
    id: IdSchema,
    authorUserId: UserIdSchema,
    ops: z.array(LazyOpBodySchema),
    status: SuggestionStatusSchema,
    comment: FreeTextSchema.optional(),
    createdAt: MillisSchema,
    decidedBy: UserRefSchema.optional(),
    decidedAt: MillisSchema.optional(),
  })
  .strict();

// ───────────── entity ops ─────────────

function putVariant<K extends EntityKind, S extends z.ZodRawShape>(entity: K, value: z.ZodObject<S, 'strict'>) {
  return z.object({ type: z.literal('entity.put'), entity: z.literal(entity), value }).strict();
}

/** `rest` is the entity schema without `id`. */
function patchVariant<K extends EntityKind, S extends z.ZodRawShape>(entity: K, rest: z.ZodObject<S, 'strict'>) {
  return z
    .object({
      type: z.literal('entity.patch'),
      entity: z.literal(entity),
      id: IdSchema,
      patch: rest.partial(),
      unset: z.array(rest.keyof()).optional(),
    })
    .strict();
}

export const EntityPutSchema = z.discriminatedUnion('entity', [
  putVariant('person', PersonSchema),
  putVariant('name', NameSchema),
  putVariant('parentLink', ParentLinkSchema),
  putVariant('union', UnionSchema),
  putVariant('tie', TieSchema),
  putVariant('event', LifeEventSchema),
  putVariant('attribute', AttributeSchema),
  putVariant('place', PlaceSchema),
  putVariant('media', MediaItemSchema),
  putVariant('note', NoteSchema),
  putVariant('termOverride', TermOverrideSchema),
]);

/** Keys of `patch` whose value is present (not undefined). */
function definedKeys(patch: object): Set<string> {
  return new Set(Object.entries(patch).flatMap(([k, v]) => (v === undefined ? [] : [k])));
}

/** Reports `unset` keys that are not allowed, or that `patch` also sets. */
function checkUnset(
  unset: readonly string[] | undefined,
  allowed: readonly string[],
  patched: ReadonlySet<string>,
  ctx: z.RefinementCtx,
  what: string,
): void {
  (unset ?? []).forEach((k, i) => {
    if (!allowed.includes(k)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['unset', i],
        message: `${what} field "${k}" cannot be unset (allowed: ${allowed.join(', ') || 'none'})`,
      });
    } else if (patched.has(k)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unset', i], message: `"${k}" is both patched and unset` });
    }
  });
}

export const EntityPatchSchema = z
  .discriminatedUnion('entity', [
    patchVariant('person', PersonSchema.omit({ id: true })),
    patchVariant('name', NameSchema.omit({ id: true })),
    patchVariant('parentLink', ParentLinkSchema.omit({ id: true })),
    patchVariant('union', UnionSchema.omit({ id: true })),
    patchVariant('tie', TieSchema.omit({ id: true })),
    patchVariant('event', LifeEventSchema.omit({ id: true })),
    patchVariant('attribute', AttributeSchema.omit({ id: true })),
    patchVariant('place', PlaceSchema.omit({ id: true })),
    patchVariant('media', MediaItemSchema.omit({ id: true })),
    patchVariant('note', NoteSchema.omit({ id: true })),
    patchVariant('termOverride', TermOverrideSchema.omit({ id: true })),
  ])
  .superRefine((b, ctx) => {
    const locked = LOCKED_PATCH_KEYS[b.entity];
    const patched = definedKeys(b.patch);
    for (const k of Object.keys(b.patch)) {
      if (locked.includes(k)) {
        const hint = k === 'claimedBy' ? ' (set by claims)' : ' (use entity.delete / entity.restore)';
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patch', k], message: `"${k}" cannot be patched${hint}` });
      }
    }
    checkUnset(b.unset, UNSETTABLE_KEYS[b.entity], patched, ctx, b.entity);
  });

export const EntityDeleteSchema = z
  .object({
    type: z.literal('entity.delete'),
    entity: EntityKindSchema,
    id: IdSchema,
    /** Soft-delete timestamp to record (set by core on the inverse of entity.restore). */
    at: MillisSchema.optional(),
  })
  .strict();

export const EntityRestoreSchema = z
  .object({ type: z.literal('entity.restore'), entity: EntityKindSchema, id: IdSchema })
  .strict();

// ───────────── structural ops ─────────────

export const SiblingsReorderSchema = z
  .object({ type: z.literal('siblings.reorder'), parentId: IdSchema, childIds: z.array(IdSchema) })
  .strict();

export const PersonMergeSchema = z
  .object({ type: z.literal('person.merge'), keepId: IdSchema, mergeId: IdSchema })
  .strict();

/** Records to restore on unmerge, per entity kind. */
export const EntityRestoreSetSchema = z
  .object({
    person: z.array(PersonSchema).optional(),
    name: z.array(NameSchema).optional(),
    parentLink: z.array(ParentLinkSchema).optional(),
    union: z.array(UnionSchema).optional(),
    tie: z.array(TieSchema).optional(),
    event: z.array(LifeEventSchema).optional(),
    attribute: z.array(AttributeSchema).optional(),
    place: z.array(PlaceSchema).optional(),
    media: z.array(MediaItemSchema).optional(),
    note: z.array(NoteSchema).optional(),
    termOverride: z.array(TermOverrideSchema).optional(),
  })
  .strict();

export const PersonUnmergeSchema = z
  .object({
    type: z.literal('person.unmerge'),
    keepId: IdSchema,
    mergeId: IdSchema,
    restore: EntityRestoreSetSchema,
    claims: z.array(ClaimSchema).optional(),
    members: z.array(MemberSchema).optional(),
    founderIds: uniqueArray(IdSchema).optional(),
  })
  .strict();

// ───────────── governance ops ─────────────

export const SettingsPatchSchema = z
  .object({
    type: z.literal('settings.patch'),
    patch: TreeSettingsSchema.partial(),
    unset: z.array(TreeSettingsSchema.keyof()).optional(),
  })
  .strict()
  .superRefine((b, ctx) => checkUnset(b.unset, OPTIONAL_SETTINGS_KEYS, definedKeys(b.patch), ctx, 'settings'));

export const MemberPutSchema = z.object({ type: z.literal('member.put'), member: MemberSchema }).strict();

export const MemberPatchSchema = z
  .object({
    type: z.literal('member.patch'),
    userId: UserIdSchema,
    patch: MemberSchema.omit({ userId: true }).partial(),
    unset: z.array(z.enum(MEMBER_UNSET_KEYS)).optional(),
  })
  .strict()
  .superRefine((b, ctx) => checkUnset(b.unset, MEMBER_UNSET_KEYS, definedKeys(b.patch), ctx, 'member'));

export const MemberRemoveSchema = z.object({ type: z.literal('member.remove'), userId: UserIdSchema }).strict();

export const ClaimRequestSchema = z.object({ type: z.literal('claim.request'), claim: ClaimSchema }).strict();

export const ClaimDecideSchema = z
  .object({ type: z.literal('claim.decide'), id: IdSchema, status: z.enum(['approved', 'rejected', 'revoked']) })
  .strict();

export const SuggestionCreateSchema = z
  .object({ type: z.literal('suggestion.create'), suggestion: SuggestionSchema })
  .strict();

export const SuggestionDecideSchema = z
  .object({
    type: z.literal('suggestion.decide'),
    id: IdSchema,
    status: z.enum(['approved', 'rejected', 'withdrawn']),
    comment: FreeTextSchema.optional(),
  })
  .strict();

export const GovernanceRestoreSchema = z
  .object({
    type: z.literal('governance.restore'),
    members: z.array(MemberSchema).optional(),
    claims: z.array(ClaimSchema).optional(),
    suggestions: z.array(SuggestionSchema).optional(),
    persons: z.array(PersonSchema).optional(),
  })
  .strict();

export const BatchSchema = z.object({ type: z.literal('batch'), ops: z.array(LazyOpBodySchema) }).strict();

// ───────────── dispatch ─────────────

/** One schema per op type. Adding an op type to core without a schema here fails to compile. */
export const OP_BODY_SCHEMAS = {
  'entity.put': EntityPutSchema,
  'entity.patch': EntityPatchSchema,
  'entity.delete': EntityDeleteSchema,
  'entity.restore': EntityRestoreSchema,
  'siblings.reorder': SiblingsReorderSchema,
  'person.merge': PersonMergeSchema,
  'person.unmerge': PersonUnmergeSchema,
  'settings.patch': SettingsPatchSchema,
  'member.put': MemberPutSchema,
  'member.patch': MemberPatchSchema,
  'member.remove': MemberRemoveSchema,
  'claim.request': ClaimRequestSchema,
  'claim.decide': ClaimDecideSchema,
  'suggestion.create': SuggestionCreateSchema,
  'suggestion.decide': SuggestionDecideSchema,
  'governance.restore': GovernanceRestoreSchema,
  batch: BatchSchema,
} as const satisfies Record<OpType, z.ZodTypeAny>;

export const OP_TYPES = Object.keys(OP_BODY_SCHEMAS) as OpType[];

/** The body type as inferred from the per-type schemas (tests check it equals core's OpBody). */
export type InferredOpBody = {
  [K in keyof typeof OP_BODY_SCHEMAS]: z.output<(typeof OP_BODY_SCHEMAS)[K]>;
}[keyof typeof OP_BODY_SCHEMAS];

function isOpType(v: unknown): v is OpType {
  return typeof v === 'string' && hasOwn(OP_BODY_SCHEMAS, v);
}

export const OpBodySchema: z.ZodType<OpBody, z.ZodTypeDef, unknown> = z.unknown().transform((v, ctx): OpBody => {
  if (!expectObject(v, ctx, 'op')) return z.NEVER;
  if (opDepthAt(ctx.path) > MAX_OP_DEPTH) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `ops may be nested at most ${MAX_OP_DEPTH} deep` });
    return z.NEVER;
  }
  const t = v.type;
  if (!isOpType(t)) {
    ctx.addIssue({
      code: z.ZodIssueCode.invalid_union_discriminator,
      options: OP_TYPES,
      path: ['type'],
      message: `unknown op type ${typeof t === 'string' ? `"${t.slice(0, 64)}"` : typeof t}`,
    });
    return z.NEVER;
  }
  return delegate(OP_BODY_SCHEMAS[t], v, ctx);
});

// ───────────── op envelopes ─────────────

export const OpMetaSchema = z
  .object({
    /** Globally unique, client-generated; the server deduplicates on it. */
    opId: UuidSchema,
    actor: UserIdSchema,
    hlc: HlcSchema,
  })
  .strict();

export const SeqOpMetaSchema = OpMetaSchema.extend({ seq: SeqSchema.min(1) }).strict();

/**
 * Body + envelope fields in one flat object. The envelope keys are split off and
 * validated separately so that each body schema can stay strict. The body is
 * parsed detached, so its nesting depth counts from the op itself: an op that is
 * valid on its own is valid inside any message.
 */
function envelope<M extends z.ZodRawShape>(meta: z.ZodObject<M, 'strict'>) {
  const metaKeys = Object.keys(meta.shape);
  return z.unknown().transform((v, ctx): OpBody & z.output<typeof meta> => {
    if (!expectObject(v, ctx, 'op')) return z.NEVER;
    const { picked, rest } = splitKeys(v, metaKeys);
    const head = tryDelegate(meta, picked, ctx);
    const body = tryDelegateDetached(OpBodySchema, rest, ctx);
    if (!head.ok || !body.ok) return z.NEVER;
    return Object.assign({}, body.value, head.value);
  });
}

export const OpSchema = envelope(OpMetaSchema);
export const SeqOpSchema = envelope(SeqOpMetaSchema);

// Compile-time: what the envelopes produce is a core Op / SeqOp (types.test.ts checks the reverse direction too).
const _opCheck: z.ZodType<Op, z.ZodTypeDef, unknown> = OpSchema;
const _seqOpCheck: z.ZodType<SeqOp, z.ZodTypeDef, unknown> = SeqOpSchema;
void _opCheck;
void _seqOpCheck;
