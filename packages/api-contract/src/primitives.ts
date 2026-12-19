/**
 * Scalar building blocks. Every string on the wire has an upper bound so that a
 * single message cannot smuggle unbounded data past MAX_MESSAGE_BYTES accounting
 * (e.g. into a record that is later re-sent to every member).
 */
import { z } from 'zod';
import { MAX_EMAIL, MAX_ID, MAX_MILLIS, MAX_NAME, MAX_STRING, MAX_TOKEN, MAX_URL } from './limits';

/**
 * Record ids and user ids: 1–64 characters of [A-Za-z0-9_-] (the URL-safe base64
 * alphabet; UUIDs qualify), never "__proto__". This is exactly @ft/core's id rule
 * (protocol 2; protocol 1 also allowed '.', ':' and '~', which core refuses), so
 * every id the wire accepts can be stored and vice versa. Ids appear in REST paths
 * and storage keys, so they never need escaping, can never be a dot segment
 * ("." / "..", path traversal) and never pollute a prototype when used as a key.
 */
export const ID_PATTERN = /^(?!__proto__$)[A-Za-z0-9_-]+$/;

export const IdSchema = z
  .string()
  .min(1, 'id must not be empty')
  .max(MAX_ID, `id must be at most ${MAX_ID} characters`)
  .regex(ID_PATTERN, 'id may only contain A-Z a-z 0-9 _ - and must not be "__proto__"');

export const UserIdSchema = IdSchema;

/**
 * Authorship fields that core types loosely as any string (createdBy, uploadedBy,
 * authorUserId, decidedBy): an account deletion may re-attribute them, so only the
 * length is bounded.
 */
export const UserRefSchema = z.string().max(MAX_ID);

/** Epoch milliseconds (integer, not before 1970, at most MAX_MILLIS). */
export const MillisSchema = z.number().int().nonnegative().max(MAX_MILLIS);

/** Position in a tree's op log; 0 means "nothing yet". */
export const SeqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** A finite number (rejects NaN and ±Infinity, which JSON cannot carry anyway). */
export const FiniteSchema = z.number().finite();

export const PositiveIntSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Free human text: notes, descriptions, captions, labels, name parts. */
export const FreeTextSchema = z.string().max(MAX_STRING, `text must be at most ${MAX_STRING} characters`);

/** A display name (tree, member, user). */
export const DisplayNameSchema = z.string().max(MAX_NAME, `name must be at most ${MAX_NAME} characters`);

/** A machine-readable token (attribute key, kinship path, pack variant, storage key …). */
export const TokenSchema = z.string().max(MAX_TOKEN, `value must be at most ${MAX_TOKEN} characters`);

/** ISO 15924 script code in its canonical title case, e.g. "Latn", "Deva", "Arab". */
export const ScriptCodeSchema = z.string().regex(/^[A-Z][a-z]{3}$/, 'script must be an ISO 15924 code such as "Latn"');

/** BCP 47 language tag, e.g. "mr", "en-IN", "zh-Hant-TW". */
export const LocaleSchema = z
  .string()
  .max(35)
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/, 'locale must be a BCP 47 tag such as "en-IN"');

/** ISO 3166-1 alpha-2 country code, upper case. */
export const CountrySchema = z.string().regex(/^[A-Z]{2}$/, 'country must be an ISO 3166-1 alpha-2 code such as "IN"');

/** IANA time-zone name, e.g. "Asia/Kolkata", "UTC", "Etc/GMT+5". */
export const TimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_+\-/]+$/, 'tz must be an IANA time-zone name such as "Asia/Kolkata"');

/** Invite codes: URL-safe, 6–64 characters (they travel in links shared over WhatsApp). */
export const InviteCodeSchema = z
  .string()
  .min(6, 'invite code is too short')
  .max(MAX_ID, 'invite code is too long')
  .regex(/^[A-Za-z0-9_-]+$/, 'invite code may only contain A-Z a-z 0-9 _ -');

/** Client-generated op id (any RFC 4122 version; crypto.randomUUID produces v4). */
export const UuidSchema = z.string().uuid('must be a UUID');

/**
 * Hybrid logical clock timestamp as produced by @ft/core's formatHlc:
 * "<time base36, 11>:<counter base36, 4>:<node>". The node is 1–100 printable
 * ASCII characters without spaces; it may itself contain ':' because only the
 * first two colons separate fields.
 */
export const HLC_PATTERN = /^[0-9a-z]{11}:[0-9a-z]{4}:[\x21-\x7e]{1,100}$/;
export const HlcSchema = z.string().regex(HLC_PATTERN, 'hlc must look like "<11 base36>:<4 base36>:<node>"');

/** Lower-cased, trimmed email address. */
export const EmailSchema = z.string().trim().toLowerCase().max(MAX_EMAIL).email('must be an email address');

/** An absolute http(s) URL. */
export const HttpUrlSchema = z
  .string()
  .max(MAX_URL)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'must be an http(s) URL');

/** An array whose items are all distinct (compared with ===). */
export function uniqueArray<T extends z.ZodTypeAny>(item: T) {
  return z.array(item).refine((a) => new Set(a).size === a.length, 'items must be unique');
}

/**
 * A plain JSON object (not null, not an array). Used by the dispatching schemas
 * before they pick a variant.
 */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Cuts `s` to at most `max` UTF-16 units, ending in "…" when shortened, without
 * leaving half of a surrogate pair behind.
 */
export function clipText(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max < 1) return '';
  let end = max - 1; // one unit for the ellipsis
  const last = s.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
  return `${s.slice(0, end)}…`;
}
