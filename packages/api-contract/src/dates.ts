/**
 * Schemas for @ft/dates value types. A date keeps the calendar it was entered in,
 * so each calendar family has its own closed set of parts; the numeric ranges are
 * the widest any calendar of that family uses.
 */
import { z } from 'zod';
import { FiniteSchema, FreeTextSchema, TimeZoneSchema } from './primitives';

export const CALENDAR_IDS = [
  'gregorian',
  'hindu-amanta',
  'hindu-purnimanta',
  'hijri',
  'hebrew',
  'chinese-lunar',
  'korean-lunar',
  'vietnamese-lunar',
  'bikram-sambat',
  'bangla',
] as const;
export const CalendarIdSchema = z.enum(CALENDAR_IDS);

export const DATE_QUALIFIERS = ['exact', 'about', 'before', 'after', 'calculated', 'estimated'] as const;
export const DateQualifierSchema = z.enum(DATE_QUALIFIERS);

export const MASA_VALUES = [
  'chaitra',
  'vaishakha',
  'jyeshtha',
  'ashadha',
  'shravana',
  'bhadrapada',
  'ashvin',
  'kartika',
  'margashirsha',
  'pausha',
  'magha',
  'phalguna',
] as const;
export const MasaSchema = z.enum(MASA_VALUES);

export const PakshaSchema = z.enum(['shukla', 'krishna']);

/**
 * Years in every supported era fit in ±9999 (Hebrew AM ≈ 5787, Vikram Samvat ≈ 2083,
 * Bangla ≈ 1433). Negative values are astronomical years before 1 CE.
 */
const YearSchema = z.number().int().min(-9999).max(9999);

export const GregorianPartsSchema = z
  .object({
    calendar: z.literal('gregorian'),
    year: YearSchema.optional(),
    month: z.number().int().min(1).max(12).optional(),
    day: z.number().int().min(1).max(31).optional(),
  })
  .strict();

export const HinduPartsSchema = z
  .object({
    calendar: z.enum(['hindu-amanta', 'hindu-purnimanta']),
    year: YearSchema.optional(),
    masa: MasaSchema.optional(),
    adhik: z.boolean().optional(),
    paksha: PakshaSchema.optional(),
    /** 1–15 within the paksha (Krishna 15 = amavasya, Shukla 15 = purnima). */
    tithi: z.number().int().min(1).max(15).optional(),
  })
  .strict();

export const LunarPartsSchema = z
  .object({
    calendar: z.enum(['chinese-lunar', 'korean-lunar', 'vietnamese-lunar']),
    year: YearSchema.optional(),
    month: z.number().int().min(1).max(12).optional(),
    leapMonth: z.boolean().optional(),
    day: z.number().int().min(1).max(30).optional(),
  })
  .strict();

/**
 * Hebrew has 13 months in leap years (Adar II) and Bikram Sambat months run up to
 * 32 days, so the generic ranges are 1–13 and 1–32.
 */
export const GenericPartsSchema = z
  .object({
    calendar: z.enum(['hijri', 'hebrew', 'bikram-sambat', 'bangla']),
    year: YearSchema.optional(),
    month: z.number().int().min(1).max(13).optional(),
    day: z.number().int().min(1).max(32).optional(),
  })
  .strict();

export const DatePartsSchema = z.discriminatedUnion('calendar', [
  GregorianPartsSchema,
  HinduPartsSchema,
  LunarPartsSchema,
  GenericPartsSchema,
]);

export const ApproxDateSchema = z
  .object({
    year: YearSchema,
    month: z.number().int().min(1).max(12).optional(),
    day: z.number().int().min(1).max(31).optional(),
  })
  .strict();

export const FamilyDateSchema = z
  .object({
    parts: DatePartsSchema,
    qualifier: DateQualifierSchema.optional(),
    rangeEnd: DatePartsSchema.optional(),
    original: FreeTextSchema.optional(),
    approx: ApproxDateSchema.optional(),
  })
  .strict();

export const GeoLocationSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    tz: TimeZoneSchema,
    elevation: FiniteSchema.optional(),
    label: FreeTextSchema.optional(),
  })
  .strict();
