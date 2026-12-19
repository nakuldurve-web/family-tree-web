/**
 * The complete (or per-viewer projected) state of one tree. Records are keyed by
 * their id and members by userId; a key that disagrees with the record is
 * rejected (core's validateState reports the same as "key-mismatch").
 */
import { z } from 'zod';
import { IdSchema, UserIdSchema } from './primitives';
import {
  AttributeSchema,
  ClaimSchema,
  LifeEventSchema,
  MediaItemSchema,
  MemberSchema,
  NameSchema,
  NoteSchema,
  ParentLinkSchema,
  PersonSchema,
  PlaceSchema,
  TermOverrideSchema,
  TieSchema,
  TreeSettingsSchema,
  UnionSchema,
} from './records';
import { SuggestionSchema } from './ops';

const TreeStateObjectSchema = z
  .object({
    persons: z.record(IdSchema, PersonSchema),
    names: z.record(IdSchema, NameSchema),
    parentLinks: z.record(IdSchema, ParentLinkSchema),
    unions: z.record(IdSchema, UnionSchema),
    ties: z.record(IdSchema, TieSchema),
    events: z.record(IdSchema, LifeEventSchema),
    attributes: z.record(IdSchema, AttributeSchema),
    places: z.record(IdSchema, PlaceSchema),
    media: z.record(IdSchema, MediaItemSchema),
    notes: z.record(IdSchema, NoteSchema),
    termOverrides: z.record(IdSchema, TermOverrideSchema),
    members: z.record(UserIdSchema, MemberSchema),
    claims: z.record(IdSchema, ClaimSchema),
    suggestions: z.record(IdSchema, SuggestionSchema),
    settings: TreeSettingsSchema,
  })
  .strict();

/** Collections keyed by `id` (everything except members, which are keyed by `userId`). */
const ID_KEYED = [
  'persons',
  'names',
  'parentLinks',
  'unions',
  'ties',
  'events',
  'attributes',
  'places',
  'media',
  'notes',
  'termOverrides',
  'claims',
  'suggestions',
] as const;

export const TreeStateSchema = TreeStateObjectSchema.superRefine((state, ctx) => {
  for (const coll of ID_KEYED) {
    for (const [key, rec] of Object.entries(state[coll])) {
      if (rec.id !== key) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [coll, key, 'id'], message: `record stored under "${key}" has id "${rec.id}"` });
      }
    }
  }
  for (const [key, m] of Object.entries(state.members)) {
    if (m.userId !== key) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['members', key, 'userId'], message: `member stored under "${key}" has userId "${m.userId}"` });
    }
  }
});
