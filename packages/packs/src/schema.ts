/**
 * Structural validation of culture packs (zod). Every object is strict: an
 * unknown key is an error, so a typo in pack JSON never passes silently.
 * Semantic checks (patterns parse, references resolve) live in check.ts.
 */
import { z } from 'zod';
import type { CulturePack } from './types';
import {
  CALENDAR_IDS, EVENT_TYPES, FALLBACK_WORD_KEYS, FIELD_GROUP_VALUES, FIXED_OBSERVANCES, NAME_KINDS, NAME_PART_TYPES,
  OBSERVE_BY, PARENT_LINK_KINDS, SEXES, TIE_KINDS, TITHI_OBSERVANCES,
} from './enums';

/** Loose BCP 47 tag: a 2-8 letter language subtag followed by alphanumeric subtags. */
const LOCALE_RE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
/** Pack ids end up in attribute keys ("<pack>.<field>") and variant ids ("<pack>/<variant>"), so no dots or slashes. */
const PACK_ID_RE = /^[a-z][a-z0-9-]*$/;
const VARIANT_ID_RE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SCRIPT_RE = /^[A-Z][a-z]{3}$/;
/** ISO 3166-1 alpha-2 or the "EEA" group. */
const REGION_RE = /^(?:[A-Z]{2}|EEA)$/;

const nonEmpty = z.string().min(1, 'must not be empty');

/**
 * Keys are checked in a preprocess step rather than a refinement: zod skips
 * refinements once a value has a type error, which would hide bad keys from
 * the "every problem" report. Non-fatal issues here still let the object parse.
 */
export const LocalTextSchema = z.preprocess(
  (text, ctx) => {
    if (typeof text === 'object' && text !== null && !Array.isArray(text)) {
      for (const key of Object.keys(text)) {
        if (!LOCALE_RE.test(key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `"${key}" is not a BCP 47 locale tag` });
      }
    }
    return text;
  },
  z.object({ en: nonEmpty }).catchall(nonEmpty),
);

const SexSchema = z.enum(SEXES);
const NamePartTypeSchema = z.enum(NAME_PART_TYPES);

export const ComputedPartRuleSchema = z
  .object({
    part: z.enum(['father-name', 'husband-name', 'patronymic', 'nasab']),
    from: z.enum(['birth-father', 'current-husband', 'birth-mother', 'paternal-line']),
    sourcePart: NamePartTypeSchema,
    when: z.enum(['always', 'unmarried', 'married']),
    sex: z.enum(['female', 'male']).optional(),
    depth: z.number().int().min(1).optional(),
    prefix: z.object({ female: z.string().optional(), male: z.string().optional(), any: z.string().optional() }).strict().optional(),
  })
  .strict();

const PartList = z.array(NamePartTypeSchema);

export const NameRulesSchema = z
  .object({
    display: z.object({ full: PartList, short: PartList, formal: PartList, sort: PartList, initials: PartList }).strict(),
    separator: z.string().optional(),
    computed: z.array(ComputedPartRuleSchema).optional(),
    preferKind: z.array(z.enum(NAME_KINDS)).optional(),
    scripts: z.array(z.string().regex(SCRIPT_RE, 'must be an ISO 15924 script code such as "Deva" or "Latn"')),
  })
  .strict();

export const PackVariantSchema = z
  .object({
    id: z.string().regex(VARIANT_ID_RE, 'must be letters/digits separated by "-" (e.g. "mr", "en-IN")'),
    label: LocalTextSchema,
    locale: z.string().regex(LOCALE_RE, 'must be a BCP 47 locale tag such as "mr-IN"'),
    calendar: z.enum(CALENDAR_IDS),
    script: z.string().regex(SCRIPT_RE, 'must be an ISO 15924 script code such as "Deva" or "Latn"'),
    direction: z.enum(['ltr', 'rtl']),
    names: NameRulesSchema.optional(),
  })
  .strict();

const KinshipRuleSchema = z
  .object({
    pattern: nonEmpty,
    when: z.object({ viewerSex: SexSchema.optional(), targetSex: SexSchema.optional() }).strict().optional(),
    terms: z.record(nonEmpty, nonEmpty),
    note: z.string().optional(),
  })
  .strict();

const wordShape = Object.fromEntries(FALLBACK_WORD_KEYS.map((k) => [k, nonEmpty.optional()])) as {
  [K in (typeof FALLBACK_WORD_KEYS)[number]]: z.ZodOptional<z.ZodString>;
};

export const KinshipRuleSetSchema = z
  .object({
    rules: z.array(KinshipRuleSchema),
    fallback: z
      .object({
        words: z.record(nonEmpty, z.object(wordShape).strict()),
        possessive: z.record(nonEmpty, nonEmpty),
        self: z.record(nonEmpty, nonEmpty),
      })
      .strict(),
  })
  .strict();

export const FieldOptionSchema = z.object({ value: nonEmpty, label: LocalTextSchema }).strict();

export const FieldDefSchema = z
  .object({
    key: nonEmpty,
    label: LocalTextSchema,
    help: LocalTextSchema.optional(),
    type: z.enum(['text', 'select', 'place', 'boolean']),
    options: z.array(FieldOptionSchema).optional(),
    sensitivity: z.enum(['normal', 'special']),
    group: z.enum(FIELD_GROUP_VALUES),
    inherit: z.enum(['patrilineal', 'matrilineal', 'none']),
    keepOnMarriage: z.boolean(),
    disabledIn: z.array(z.string().regex(REGION_RE, 'must be an ISO 3166-1 alpha-2 code (upper case) or "EEA"')).optional(),
  })
  .strict();

const ReminderSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), eventType: z.enum(EVENT_TYPES), observeBy: z.enum(OBSERVE_BY) }).strict(),
  z.object({ kind: z.literal('fixed'), observance: z.enum(FIXED_OBSERVANCES) }).strict(),
]);

export const ReminderDefSchema = z
  .object({
    id: nonEmpty,
    label: LocalTextSchema,
    source: ReminderSourceSchema,
    tithiObservance: z.enum(TITHI_OBSERVANCES).optional(),
    defaultOn: z.boolean(),
    leadDays: z.array(z.number().int().min(0, 'must be 0 or more').max(366, 'must be at most 366')),
  })
  .strict();

const AudienceSchema = z.union(
  [z.enum(['members', 'editors', 'admins', 'self']), z.object({ only: z.array(nonEmpty) }).strict()],
  { errorMap: () => ({ message: 'must be "members", "editors", "admins", "self" or { "only": [person ids] }' }) },
);

const GroupAudiences = z
  .object(
    Object.fromEntries(FIELD_GROUP_VALUES.map((g) => [g, AudienceSchema.optional()])) as {
      [G in (typeof FIELD_GROUP_VALUES)[number]]: z.ZodOptional<typeof AudienceSchema>;
    },
  )
  .strict();

export const CulturePackSchema = z
  .object({
    id: z.string().regex(PACK_ID_RE, 'must start with a lower-case letter and contain only a-z, 0-9 and "-"'),
    version: z.string().regex(SEMVER_RE, 'must be a semantic version such as "1.0.0"'),
    name: LocalTextSchema,
    description: LocalTextSchema.optional(),
    variants: z.array(PackVariantSchema).min(1, 'a pack needs at least one variant'),
    defaultVariant: nonEmpty,
    kinship: KinshipRuleSetSchema,
    names: NameRulesSchema,
    fields: z.array(FieldDefSchema),
    calendars: z.array(z.enum(CALENDAR_IDS)),
    reminders: z.array(ReminderDefSchema),
    privacyDefaults: z
      .object({ livingAdult: GroupAudiences.optional(), minor: GroupAudiences.optional(), deceased: GroupAudiences.optional() })
      .strict()
      .optional(),
    linkKinds: z.array(z.enum(PARENT_LINK_KINDS)),
    tieKinds: z.array(z.enum(TIE_KINDS)),
  })
  .strict();

// Compile-time proof that the schema and the CulturePack type describe the same shape, both ways.
const _schemaMatchesType: z.ZodType<CulturePack, z.ZodTypeDef, unknown> = CulturePackSchema;
const _typeFitsSchema = (p: CulturePack): z.input<typeof CulturePackSchema> => p;
void _schemaMatchesType;
void _typeFitsSchema;

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

/** "variants[0].label.en", 'kinship.fallback.words["en-IN"].eB', or "(root)". */
export function formatIssuePath(path: ReadonlyArray<string | number>): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else if (!IDENT_RE.test(p)) out += `[${JSON.stringify(p)}]`;
    else out += out === '' ? p : `.${p}`;
  }
  return out === '' ? '(root)' : out;
}

/** One line per issue: "<path>: <message>". */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${formatIssuePath(issue.path)}: ${issue.message}`);
}

/** Parse and validate unknown JSON as a CulturePack. Throws an Error listing every problem with its path. */
export function validatePack(input: unknown): CulturePack {
  const result = CulturePackSchema.safeParse(input);
  if (result.success) return result.data;
  const lines = formatIssues(result.error);
  const n = lines.length;
  throw new Error(`Invalid culture pack (${n} problem${n === 1 ? '' : 's'}):\n${lines.map((l) => `  - ${l}`).join('\n')}`);
}
