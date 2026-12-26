/**
 * REST API: request/response schemas, the error body, and a route table that the
 * server (routing + validation) and clients (typed fetch) share.
 *
 * Conventions:
 * - Bodies are JSON; times are epoch milliseconds (as in the domain model).
 * - Every 2xx response with a JSON body matches the route's `response` schema;
 *   routes with nothing to return answer `{ ok: true }`.
 * - Every error response is `{ error: { code, message, issues? } }` with the HTTP
 *   status from API_ERROR_STATUS.
 * - Request schemas may apply defaults (invite expiry and uses), so clients send
 *   `RouteRequest<N>` (z.input) and servers receive `ParsedRouteRequest<N>` (z.output).
 */
import { z } from 'zod';
import { GeoLocationSchema } from './dates';
import {
  MAX_EMAIL,
  MAX_IMPORT_BODY_BYTES,
  MAX_IMPORT_RECORDS,
  MAX_MESSAGE_TEXT,
  MAX_NAME,
  MAX_PATH_SEGMENT,
  MAX_REPORTED_ISSUES,
  MAX_REQUEST_BODY_BYTES,
  MAX_STORAGE_KEY,
  MAX_STRING,
} from './limits';
import {
  CountrySchema,
  DisplayNameSchema,
  EmailSchema,
  HttpUrlSchema,
  ID_PATTERN,
  IdSchema,
  InviteCodeSchema,
  LocaleSchema,
  MillisSchema,
  UserIdSchema,
  clipText,
  uniqueArray,
} from './primitives';
import {
  AttributeSchema,
  LifeEventSchema,
  MediaKindSchema,
  NameSchema,
  NoteSchema,
  ParentLinkSchema,
  PersonSchema,
  PlaceSchema,
  RoleSchema,
  TieSchema,
  UnionSchema,
} from './records';
import { checkMediaUpload, MediaMimeSchema } from './media';
import { FetchRemoteMediaRequestSchema } from './remote-media';

// ───────────── errors ─────────────

export const API_ERROR_CODES = [
  'bad-request',
  'validation-failed',
  'unauthorized',
  'invalid-code',
  'forbidden',
  'not-found',
  'conflict',
  'gone',
  'payload-too-large',
  'unsupported-media-type',
  'plan-required',
  'quota-exceeded',
  'rate-limited',
  'internal',
  'unavailable',
] as const;
export const ApiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

/** HTTP status for each error code. */
export const API_ERROR_STATUS: { readonly [C in ApiErrorCode]: number } = {
  'bad-request': 400, // malformed JSON, missing body
  'validation-failed': 422, // body/query/params do not match the schema
  unauthorized: 401, // no or expired session
  'invalid-code': 400, // wrong or expired email OTP
  forbidden: 403, // signed in but not allowed (role, not a member)
  'not-found': 404,
  conflict: 409, // e.g. already a member, invite already used up
  gone: 410, // expired invite, deleted tree
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'plan-required': 402, // feature needs the family plan
  'quota-exceeded': 403, // media storage or editor limit reached
  'rate-limited': 429,
  internal: 500,
  unavailable: 503,
};

export const ApiIssueSchema = z
  .object({
    path: z.array(z.union([z.string().max(MAX_PATH_SEGMENT), z.number().int()])).max(32),
    message: z.string().max(MAX_MESSAGE_TEXT),
  })
  .strict();
export type ApiIssue = z.infer<typeof ApiIssueSchema>;

export const ApiErrorBodySchema = z
  .object({
    error: z
      .object({
        code: ApiErrorCodeSchema,
        message: z.string().max(MAX_MESSAGE_TEXT),
        /** Field-level problems for 'validation-failed'. */
        issues: z.array(ApiIssueSchema).max(MAX_REPORTED_ISSUES).optional(),
      })
      .strict(),
  })
  .strict();
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

/** Builds an error body. */
export function apiError(code: ApiErrorCode, message: string, issues?: ApiIssue[]): ApiErrorBody {
  return { error: { code, message: clipText(message, MAX_MESSAGE_TEXT), ...(issues && issues.length ? { issues: issues.slice(0, MAX_REPORTED_ISSUES) } : {}) } };
}

/** Converts a ZodError into a 'validation-failed' error body. */
export function validationError(error: z.ZodError, message = 'request does not match the schema'): ApiErrorBody {
  const issues = error.issues.slice(0, MAX_REPORTED_ISSUES).map((i) => ({
    path: i.path.slice(0, 32).map((p) => (typeof p === 'string' ? clipText(p, MAX_PATH_SEGMENT) : p)),
    message: clipText(i.message, MAX_MESSAGE_TEXT),
  }));
  return apiError('validation-failed', message, issues);
}

// ───────────── shared ─────────────

/** `{ ok: true }` for routes with nothing else to return. */
export const OkResponseSchema = z.object({ ok: z.literal(true) }).strict();

export const PLANS = ['free', 'family'] as const;
export const PlanSchema = z.enum(PLANS);
export type Plan = z.infer<typeof PlanSchema>;

/** Roles an invite can grant (ownership is transferred, never invited). */
export const InviteRoleSchema = RoleSchema.exclude(['owner']);

/** Culture-pack id, e.g. "india". */
export const PackIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'pack id must be lower-case letters, digits and "-"');

/** "<pack>/<variant>", e.g. "india/mr", "india/en-IN". */
export const PackVariantSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9-]*$/, 'variant must look like "<pack>/<variant>", e.g. "india/mr"');

/** A trimmed, non-empty display name. */
const RequiredNameSchema = z.string().trim().min(1, 'name is required').max(MAX_NAME);

// ───────────── auth ─────────────

export const EmailStartRequestSchema = z
  .object({
    email: EmailSchema,
    /**
     * Only for test sign-in (AuthMethods.testCodes): the testers' shared key. With the right
     * key and an allowlisted address the code comes back in the response instead of by email.
     */
    testKey: z.string().min(1).max(256).optional(),
  })
  .strict();

/** A 6-digit sign-in code. */
export const SignInCodeSchema = z.string().regex(/^[0-9]{6}$/, 'code must be 6 digits');

/**
 * authEmailStart's answer. `testCode` is present only in test sign-in mode (see AuthMethods),
 * for an allowlisted address sent with the right testKey: the page shows it instead of
 * emailing it. Never present when a real email provider is configured.
 */
export const EmailStartResponseSchema = z.object({ ok: z.literal(true), testCode: SignInCodeSchema.optional() }).strict();
export type EmailStartResponse = z.infer<typeof EmailStartResponseSchema>;

/**
 * authMethods: which sign-in methods this deployment offers, so the sign-in page shows only
 * those that work.
 * - email: codes are delivered by email (a provider is configured, or local 'log' mode);
 * - testCodes: test sign-in: codes are shown on the page for allowlisted addresses that also
 *   give the testers' key (EmailStartRequest.testKey);
 * - google: "Sign in with Google" (GOOGLE_START_PATH) is configured.
 */
export const AuthMethodsResponseSchema = z.object({ email: z.boolean(), testCodes: z.boolean(), google: z.boolean() }).strict();
export type AuthMethodsResponse = z.infer<typeof AuthMethodsResponseSchema>;

/**
 * Google sign-in (OpenID Connect, authorization-code flow with PKCE), not a JSON route: the
 * browser navigates to GOOGLE_START_PATH (optionally `?next=<app path>`, a same-origin path
 * starting with "/" but not "//"), is sent to Google, comes back to GOOGLE_CALLBACK_PATH,
 * and is redirected to `next` (default "/") signed in with the session cookie. On failure it
 * is redirected to "/?signin-error=<code>" (codes: GOOGLE_SIGNIN_ERRORS).
 */
export const GOOGLE_START_PATH = '/auth/google/start';
export const GOOGLE_CALLBACK_PATH = '/auth/google/callback';
export const GOOGLE_SIGNIN_ERRORS = ['cancelled', 'state', 'unverified-email', 'failed', 'unavailable'] as const;
export type GoogleSignInError = (typeof GOOGLE_SIGNIN_ERRORS)[number];

/**
 * A display name a user gives themselves (updateMe, a first sign-in): trimmed, 1–MAX_NAME
 * characters, without control characters or bidirectional overrides (which can disguise a name).
 * Zero-width joiners stay allowed: Devanagari and Malayalam spelling needs them.
 */
export const ProfileNameSchema = z
  .string()
  .trim()
  .min(1, 'name is required')
  .max(MAX_NAME, `name must be at most ${MAX_NAME} characters`)
  .refine((s) => !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(s), 'name must not contain control characters or bidirectional overrides');

/**
 * The display name of a new account that gave none at its first sign-in. Servers never derive
 * a name from the email address (its local part can be a phone number or a full name the user
 * did not choose to show); clients can prompt for a name while it is this one.
 */
export const DEFAULT_DISPLAY_NAME = 'New member';

export const EmailVerifyRequestSchema = z
  .object({
    email: EmailSchema,
    /** One-time code from the email. */
    code: z.string().trim().regex(/^[A-Za-z0-9]{4,10}$/, 'code must be 4–10 letters or digits'),
    /**
     * Optional (added later; older clients omit it): the display name of an account this
     * sign-in creates. Ignored for an existing account (updateMe changes its name). Without it a
     * new account is named DEFAULT_DISPLAY_NAME.
     */
    displayName: ProfileNameSchema.optional(),
  })
  .strict();

export const MeUserSchema = z
  .object({
    id: UserIdSchema,
    email: z.string().max(MAX_EMAIL).email(),
    displayName: DisplayNameSchema,
    locale: LocaleSchema,
    country: CountrySchema.optional(),
  })
  .strict();
export type MeUser = z.infer<typeof MeUserSchema>;

/**
 * Session transport.
 *
 * Web clients are authenticated by the cookie SESSION_COOKIE_NAME, which the
 * server sets on authEmailVerify (HttpOnly; Secure; SameSite=Lax; Path=/; the
 * "__Host-" prefix forbids a Domain attribute). Browser JavaScript never sees
 * the token. State-changing requests that carry the cookie must also carry an
 * Origin header naming the app (CSRF protection).
 *
 * Native apps send `X-Client: native` (CLIENT_KIND_HEADER: NATIVE_CLIENT_KIND)
 * on authEmailVerify and no Origin header; they then get the token in the
 * response's `session` and no cookie, and authenticate later requests with
 * `Authorization: Bearer <token>` (no Origin check applies to those). A request
 * with an Origin header is a browser's and always gets the cookie instead
 * (browsers send Origin with every POST; cross-origin pages cannot even send
 * the header, since servers do not allow it in CORS), so page scripts never
 * see a token.
 *
 * Sessions last 30 days and are renewed (same token, later expiry) when a
 * request arrives with less than half of that left, but never beyond
 * SESSION_MAX_AGE_DAYS after the sign-in that created them, however often they
 * are renewed: then the user signs in again. A request that sends an
 * Authorization header is judged by it alone, never by a cookie it also sends.
 *
 * authLogout ends the session it is sent with; authLogoutAll ends every
 * session of the user (on every device). Either closes the sync sockets those
 * sessions opened (`error` 'unauthorized', close code 4401), as do the
 * session's expiry and account deletion.
 */
export const SESSION_COOKIE_NAME = '__Host-ft_session';
/** Request header a native app sets on authEmailVerify to receive the session token in the body. */
export const CLIENT_KIND_HEADER = 'X-Client';
/** Value of CLIENT_KIND_HEADER for native apps. */
export const NATIVE_CLIENT_KIND = 'native';

/** An opaque session token: URL-safe base64 (the server sends 32 random bytes, 43 characters). */
export const SessionTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,256}$/, 'session token must be 32–256 URL-safe base64 characters');

/** Absolute session lifetime: a session ends this many days after its sign-in, whatever its renewals. */
export const SESSION_MAX_AGE_DAYS = 90;

export const SessionGrantSchema = z.object({ token: SessionTokenSchema, expiresAt: MillisSchema }).strict();
export type SessionGrant = z.infer<typeof SessionGrantSchema>;

export const EmailVerifyResponseSchema = z
  .object({
    user: MeUserSchema,
    /** Only for native clients (see SESSION_COOKIE_NAME); web clients get the cookie. */
    session: SessionGrantSchema.optional(),
  })
  .strict();

// ───────────── trees ─────────────

export const TreeSummarySchema = z
  .object({
    id: IdSchema,
    name: DisplayNameSchema,
    /** The caller's role in this tree. */
    role: RoleSchema,
    plan: PlanSchema,
    memberCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export type TreeSummary = z.infer<typeof TreeSummarySchema>;

export const MeResponseSchema = z
  .object({
    user: MeUserSchema,
    trees: z.array(TreeSummarySchema),
    /**
     * Present when the caller's last Google sign-in came with a profile picture; its bytes are at
     * the `googlePhoto` route. The picture's address is never sent.
     */
    hasGooglePhoto: z.literal(true).optional(),
  })
  .strict();

/**
 * updateMe: the caller's own profile fields, at least one. A new display name also becomes the
 * caller's member name in every tree they belong to (members see it change).
 */
export const UpdateMeRequestSchema = z
  .object({
    displayName: ProfileNameSchema.optional(),
    /** Preferred language (servers store it canonicalised, e.g. "hi-in" as "hi-IN"). */
    locale: LocaleSchema.optional(),
  })
  .strict()
  .refine((b) => b.displayName !== undefined || b.locale !== undefined, 'send a displayName, a locale or both');

export const UpdateMeResponseSchema = z.object({ user: MeUserSchema }).strict();

export const CreateTreeRequestSchema = z
  .object({
    name: RequiredNameSchema,
    packs: uniqueArray(PackIdSchema).refine((a) => a.length <= 20, 'at most 20 packs'),
    /** Must name one of `packs`; empty only when no pack is enabled. */
    defaultVariant: z.union([z.literal(''), PackVariantSchema]),
    referenceLocation: GeoLocationSchema.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.defaultVariant === '') {
      if (b.packs.length > 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['defaultVariant'], message: 'choose a variant of an enabled pack' });
      return;
    }
    const pack = b.defaultVariant.slice(0, b.defaultVariant.indexOf('/'));
    if (!b.packs.includes(pack)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['defaultVariant'], message: `pack "${pack}" is not enabled` });
    }
  });

export const CreateTreeResponseSchema = z.object({ treeId: IdSchema }).strict();

export const TreeListResponseSchema = z.array(TreeSummarySchema);

export const TreeParamsSchema = z.object({ id: IdSchema }).strict();

// ───────────── invites ─────────────

export const CreateInviteRequestSchema = z
  .object({
    /** The node the invitee is expected to claim. */
    personId: IdSchema.optional(),
    role: InviteRoleSchema,
    expiresInDays: z.number().int().min(1).max(90).default(14),
    maxUses: z.number().int().min(1).max(100).default(1),
    /** Approve the claim without review (only for invites tied to a node). */
    autoApprove: z.boolean().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.autoApprove && b.personId === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['autoApprove'], message: 'auto-approve needs a personId' });
    }
  });

/**
 * A created invite. `code` is shown once (servers keep only a hash of it) and
 * `url` is the link to share; `inviteId` (optional for compatibility with
 * older servers) names the invite in listInvites / revokeInvite.
 */
export const CreateInviteResponseSchema = z
  .object({ code: InviteCodeSchema, url: HttpUrlSchema, expiresAt: MillisSchema, inviteId: IdSchema.optional() })
  .strict();

export const InviteIdParamsSchema = z.object({ id: IdSchema, inviteId: IdSchema }).strict();

/** An invite as tree admins see it in listInvites: never its code. */
export const InviteSummarySchema = z
  .object({
    id: IdSchema,
    role: InviteRoleSchema,
    personId: IdSchema.optional(),
    expiresAt: MillisSchema,
    maxUses: z.number().int().min(1).max(100),
    uses: z.number().int().nonnegative(),
    autoApprove: z.boolean(),
    createdAt: MillisSchema,
    /** Expired, or every use taken. */
    expired: z.boolean(),
  })
  .strict();
export type InviteSummary = z.infer<typeof InviteSummarySchema>;

/** Invites of a tree that were not revoked, newest first (at most 100). */
export const InviteListResponseSchema = z.array(InviteSummarySchema).max(100);

/** Longest message to a tree's admins, and how many open ones they are shown (oldest first). */
export const MAX_ADMIN_MESSAGE = 2000;
export const MAX_ADMIN_MESSAGES = 100;

/** A member's message to the tree's owner and admins, about a person if they say so. */
export const AdminMessageRequestSchema = z
  .object({ text: z.string().trim().min(1, 'write a message').max(MAX_ADMIN_MESSAGE), personId: IdSchema.optional() })
  .strict();
export const AdminMessageResponseSchema = z.object({ messageId: IdSchema }).strict();
export const MessageIdParamsSchema = z.object({ id: IdSchema, messageId: IdSchema }).strict();

/** An open message as the tree's admins see it; the address is there so they can reply. */
export const AdminMessageSchema = z
  .object({
    id: IdSchema,
    fromUserId: IdSchema,
    fromName: DisplayNameSchema,
    fromEmail: z.string().max(320),
    personId: IdSchema.optional(),
    text: z.string().max(MAX_ADMIN_MESSAGE),
    createdAt: MillisSchema,
  })
  .strict();
export type AdminMessage = z.infer<typeof AdminMessageSchema>;
export const AdminMessageListSchema = z.array(AdminMessageSchema).max(MAX_ADMIN_MESSAGES);

export const InviteParamsSchema = z.object({ code: InviteCodeSchema }).strict();

/** Public landing-page preview: only what an invitee needs to decide (no tree data). */
export const InvitePreviewSchema = z
  .object({
    treeName: DisplayNameSchema,
    inviterName: DisplayNameSchema,
    /** Display name of the node to claim, when the invite is tied to one and the person is visible to invitees. */
    personLabel: DisplayNameSchema.optional(),
    role: InviteRoleSchema,
    expired: z.boolean(),
  })
  .strict();

export const AcceptInviteResponseSchema = z
  .object({
    treeId: IdSchema,
    /** Set when the invite is tied to a node: the (pending or auto-approved) claim. */
    claimId: IdSchema.optional(),
  })
  .strict();

// ───────────── media ─────────────

export const MediaUploadRequestSchema = z
  .object({
    kind: MediaKindSchema,
    mime: MediaMimeSchema,
    bytes: z.number().int().positive(),
    personIds: uniqueArray(IdSchema).refine((a) => a.length <= 100, 'at most 100 people per item'),
    caption: z.string().max(MAX_STRING).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    const r = checkMediaUpload(b.kind, b.mime, b.bytes);
    if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [r.code === 'unsupported-media-type' ? 'mime' : 'bytes'], message: r.message });
  });

/**
 * Media upload protocol:
 * 1. mediaUploadUrl reserves the bytes against the tree's quota (refused with
 *    'plan-required' or 'quota-exceeded') and answers a mediaId, the storage
 *    key (always mediaStorageKey(treeId, mediaId)) and a signed uploadUrl valid
 *    until expiresAt.
 * 2. The client sends the file with MEDIA_UPLOAD_METHOD to uploadUrl, with
 *    Content-Type equal to the requested `mime` and a Content-Length of at most
 *    the requested `bytes` (no cookie or Authorization needed: the URL is the
 *    credential, and it works once). The answer is MediaUploadDoneSchema;
 *    errors are 'payload-too-large', 'unsupported-media-type', 'gone' (expired
 *    URL or reservation), 'forbidden' (tampered URL) or 'conflict' (already used).
 * 3. The client then submits an `entity.put` of a MediaItem with id = mediaId,
 *    storageKey, the same kind and mime, and bytes = the uploaded size. Servers
 *    refuse media records whose file was not uploaded this way, whose storage
 *    key is not the tree's own, or whose storageKey, mime or bytes change later.
 */
export const MEDIA_UPLOAD_METHOD = 'PUT';

/** Object key of a tree's media item in private storage: "trees/<treeId>/media/<mediaId>". */
export function mediaStorageKey(treeId: string, mediaId: string): string {
  if (!IdSchema.safeParse(treeId).success || !IdSchema.safeParse(mediaId).success) throw new Error('mediaStorageKey needs a tree id and a media id');
  return `trees/${treeId}/media/${mediaId}`;
}

/** The answer to a successful upload: what to put in the MediaItem record. */
export const MediaUploadDoneSchema = z
  .object({ mediaId: IdSchema, storageKey: z.string().min(1).max(MAX_STORAGE_KEY), bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
  .strict();

export const MediaUploadResponseSchema = z
  .object({
    mediaId: IdSchema,
    /** Signed, time-limited URL to PUT the bytes to. */
    uploadUrl: HttpUrlSchema,
    storageKey: z.string().min(1).max(MAX_STORAGE_KEY),
    expiresAt: MillisSchema,
  })
  .strict();

export const MediaParamsSchema = z.object({ id: IdSchema, mediaId: IdSchema }).strict();

export const MediaUrlResponseSchema = z.object({ url: HttpUrlSchema, expiresAt: MillisSchema }).strict();

/** Which file of a media item mediaUrl links to: the item itself, or its thumbnail (MediaItem.thumb). */
export const MEDIA_VARIANTS = ['full', 'thumb'] as const;
export const MediaUrlQuerySchema = z.object({ variant: z.enum(MEDIA_VARIANTS).default('full') }).strip();

// ───────────── public ─────────────

export const RemovalRequestSchema = z
  .object({
    /** An invite code or a tree id: whatever the requester was given. */
    treeHint: z.string().trim().min(1).max(64).regex(ID_PATTERN, 'treeHint must be an invite code or tree id'),
    /** Which person the request is about (free text: the requester may not know ids). */
    personDescription: z.string().trim().min(1).max(MAX_STRING),
    requesterName: RequiredNameSchema,
    /** Email or phone number to reach the requester. */
    requesterContact: z.string().trim().min(3).max(320),
    reason: z.string().trim().min(1).max(MAX_STRING),
  })
  .strict();

export const RemovalResponseSchema = z.object({ requestId: IdSchema }).strict();

// ───────────── export & billing ─────────────

export const EXPORT_FORMATS = ['json', 'gedcom'] as const;
/** Unknown query parameters (cache busters, tracking tags) are ignored rather than rejected. */
export const ExportQuerySchema = z.object({ format: z.enum(EXPORT_FORMATS).default('json') }).strip();

/** Content types of export downloads (GEDCOM 7's registered media type). */
export const EXPORT_CONTENT_TYPES: { readonly [F in (typeof EXPORT_FORMATS)[number]]: string } = {
  json: 'application/json',
  gedcom: 'text/vnd.familysearch.gedcom',
};

/**
 * Owner only. Until a payment provider is configured (phase 4) the server
 * answers 'unavailable' ("payments are not configured"); a tree already on
 * the family plan gets 'conflict'.
 */
export const CheckoutRequestSchema = z
  .object({
    plan: z.literal('family'),
    provider: z.enum(['razorpay', 'stripe']),
    period: z.enum(['year', 'month']),
  })
  .strict();

export const CheckoutResponseSchema = z.object({ url: HttpUrlSchema }).strict();

// ───────────── import ─────────────

/** Where an import's records came from (converted in the browser; the server never sees the file). */
export const IMPORT_SOURCES = ['legacy-xlsx', 'spreadsheet', 'gedcom', 'ft-json'] as const;
export const ImportSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof ImportSourceSchema>;

/**
 * The record kinds an import carries, keyed like TreeState's collections. Media is
 * not among them (no file exists for an imported media record), nor are members,
 * claims, suggestions, term overrides or settings: the tree keeps its own.
 */
export const IMPORT_KINDS = ['persons', 'names', 'parentLinks', 'unions', 'ties', 'events', 'attributes', 'places', 'notes'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

const importArray = <S extends z.ZodTypeAny>(record: S) => z.array(record).max(MAX_IMPORT_RECORDS);

const ImportRecordsObjectSchema = z
  .object({
    persons: importArray(PersonSchema),
    names: importArray(NameSchema),
    parentLinks: importArray(ParentLinkSchema),
    unions: importArray(UnionSchema),
    ties: importArray(TieSchema),
    events: importArray(LifeEventSchema),
    attributes: importArray(AttributeSchema),
    places: importArray(PlaceSchema),
    notes: importArray(NoteSchema),
  })
  .strict();

/**
 * The records of an import, as arrays of the wire records. Every record must be
 * live (no `deletedAt`: a new tree starts without history), no person may carry
 * `claimedBy` (claims are made in the tree), ids are unique within each kind,
 * and there are at most MAX_IMPORT_RECORDS records in all. Authorship fields
 * (Person.createdBy, Note.authorUserId, Attribute.consent) are rewritten by the
 * server to the importing owner whatever they say.
 */
export const ImportRecordsSchema = ImportRecordsObjectSchema.superRefine((r, ctx) => {
  let total = 0;
  for (const kind of IMPORT_KINDS) {
    const list = r[kind] as ReadonlyArray<{ id: string; deletedAt?: number; claimedBy?: string }>;
    total += list.length;
    const seen = new Set<string>();
    let reported = 0;
    for (let i = 0; i < list.length && reported < MAX_REPORTED_ISSUES; i++) {
      const rec = list[i] as { id: string; deletedAt?: number; claimedBy?: string };
      if (seen.has(rec.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [kind, i, 'id'], message: `id "${rec.id}" appears more than once` });
        reported++;
      }
      seen.add(rec.id);
      if (rec.deletedAt !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [kind, i, 'deletedAt'], message: 'imported records cannot be deleted ones' });
        reported++;
      }
      if (rec.claimedBy !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [kind, i, 'claimedBy'], message: 'imported people cannot be claimed; members claim them in the tree' });
        reported++;
      }
    }
  }
  if (total > MAX_IMPORT_RECORDS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message: `at most ${MAX_IMPORT_RECORDS} records can be imported at once` });
});
export type ImportRecords = z.infer<typeof ImportRecordsSchema>;

export const ImportTreeRequestSchema = z
  .object({
    source: ImportSourceSchema,
    records: ImportRecordsSchema,
  })
  .strict();

const countOf = z.number().int().nonnegative();

/** Records stored, per kind. */
export const ImportCountsSchema = z
  .object({
    persons: countOf,
    names: countOf,
    parentLinks: countOf,
    unions: countOf,
    ties: countOf,
    events: countOf,
    attributes: countOf,
    places: countOf,
    notes: countOf,
  })
  .strict();
export type ImportTreeCounts = z.infer<typeof ImportCountsSchema>;

/** Children in the order the tree's import listed them, for each parent with two or more. */
export const ImportOrderResponseSchema = z.object({ groups: z.array(z.object({ parentId: IdSchema, childIds: z.array(IdSchema).min(2) }).strict()) }).strict();
export type ImportOrderResponse = z.infer<typeof ImportOrderResponseSchema>;

export const ImportTreeResponseSchema = z
  .object({
    counts: ImportCountsSchema,
    /** The tree's head after the import: a client that has seen this seq has every imported record. */
    seq: z.number().int().nonnegative(),
    /** Server ops the import was applied as (a large import is split so each op fits one sync message). */
    commits: z.number().int().positive(),
  })
  .strict();

// ───────────── route table ─────────────

export type HttpMethod = 'GET' | 'POST' | 'DELETE';

export interface RouteDef {
  readonly method: HttpMethod;
  /** Express-style pattern; `:name` segments are path parameters. */
  readonly path: string;
  /** 'session' routes need a signed-in user (401 otherwise). */
  readonly auth: 'public' | 'session';
  readonly params: z.ZodTypeAny | null;
  readonly query: z.ZodTypeAny | null;
  /** JSON body schema, or null when the route takes no body. */
  readonly request: z.ZodTypeAny | null;
  /** JSON 2xx body schema, or null for file downloads. */
  readonly response: z.ZodTypeAny | null;
  readonly responseType: 'json' | 'file';
  /** Largest request body in bytes, when larger than MAX_REQUEST_BODY_BYTES (only importTree). */
  readonly maxBodyBytes?: number;
}

export const ROUTES = {
  authEmailStart: {
    method: 'POST',
    path: '/auth/email/start',
    auth: 'public',
    params: null,
    query: null,
    request: EmailStartRequestSchema,
    response: EmailStartResponseSchema,
    responseType: 'json',
  },
  /** Which sign-in methods this deployment offers (AuthMethodsResponseSchema). */
  authMethods: {
    method: 'GET',
    path: '/auth/methods',
    auth: 'public',
    params: null,
    query: null,
    request: null,
    response: AuthMethodsResponseSchema,
    responseType: 'json',
  },
  authEmailVerify: {
    method: 'POST',
    path: '/auth/email/verify',
    auth: 'public',
    params: null,
    query: null,
    request: EmailVerifyRequestSchema,
    response: EmailVerifyResponseSchema,
    responseType: 'json',
  },
  authLogout: {
    method: 'POST',
    path: '/auth/logout',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  /** Ends every session of the caller, on every device (see SESSION_COOKIE_NAME). */
  authLogoutAll: {
    method: 'POST',
    path: '/auth/logout-all',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  me: {
    method: 'GET',
    path: '/me',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: MeResponseSchema,
    responseType: 'json',
  },
  /**
   * The caller's own Google profile picture (JPEG, PNG, WebP or GIF), fetched from Google by the
   * server: 'not-found' when the account has none (MeResponseSchema hasGooglePhoto), 'gone' when it
   * changed since the last Google sign-in, 'unavailable' when Google could not be reached.
   */
  googlePhoto: {
    method: 'GET',
    path: '/me/google-photo',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: null,
    responseType: 'file',
  },
  /** Changes the caller's display name and/or locale (UpdateMeRequestSchema). */
  updateMe: {
    method: 'POST',
    path: '/me',
    auth: 'session',
    params: null,
    query: null,
    request: UpdateMeRequestSchema,
    response: UpdateMeResponseSchema,
    responseType: 'json',
  },
  /**
   * Deletes the caller's account. Refused with 'conflict' while they own a
   * tree (transfer or delete it first). Otherwise they leave every tree (their
   * claimed node becomes unclaimed; what they wrote stays, attributed to a
   * former member), their sessions end and their personal data is erased.
   */
  deleteAccount: {
    method: 'DELETE',
    path: '/me',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  createTree: {
    method: 'POST',
    path: '/trees',
    auth: 'session',
    params: null,
    query: null,
    request: CreateTreeRequestSchema,
    response: CreateTreeResponseSchema,
    responseType: 'json',
  },
  listTrees: {
    method: 'GET',
    path: '/trees',
    auth: 'session',
    params: null,
    query: null,
    request: null,
    response: TreeListResponseSchema,
    responseType: 'json',
  },
  getTree: {
    method: 'GET',
    path: '/trees/:id',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: TreeSummarySchema,
    responseType: 'json',
  },
  deleteTree: {
    method: 'DELETE',
    path: '/trees/:id',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  createInvite: {
    method: 'POST',
    path: '/trees/:id/invites',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: CreateInviteRequestSchema,
    response: CreateInviteResponseSchema,
    responseType: 'json',
  },
  /** Admins and the owner only. */
  listInvites: {
    method: 'GET',
    path: '/trees/:id/invites',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: InviteListResponseSchema,
    responseType: 'json',
  },
  /** Admins and the owner only; idempotent. A revoked invite can no longer be previewed or accepted. */
  revokeInvite: {
    method: 'DELETE',
    path: '/trees/:id/invites/:inviteId',
    auth: 'session',
    params: InviteIdParamsSchema,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  /**
   * The caller stops being a member. What they added and their person in the tree stay (the
   * person unclaimed); only an invite made afterwards lets them back in. Refused with 'conflict'
   * for the owner, who hands the tree over or deletes it.
   */
  leaveTree: {
    method: 'POST',
    path: '/trees/:id/leave',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  /** Any member: a message the owner and admins read in the app. */
  sendAdminMessage: {
    method: 'POST',
    path: '/trees/:id/messages',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: AdminMessageRequestSchema,
    response: AdminMessageResponseSchema,
    responseType: 'json',
  },
  /** Admins and the owner only. */
  listAdminMessages: {
    method: 'GET',
    path: '/trees/:id/messages',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: AdminMessageListSchema,
    responseType: 'json',
  },
  /** Admins and the owner only: done with; the message is deleted. */
  closeAdminMessage: {
    method: 'DELETE',
    path: '/trees/:id/messages/:messageId',
    auth: 'session',
    params: MessageIdParamsSchema,
    query: null,
    request: null,
    response: OkResponseSchema,
    responseType: 'json',
  },
  previewInvite: {
    method: 'GET',
    path: '/invites/:code',
    auth: 'public',
    params: InviteParamsSchema,
    query: null,
    request: null,
    response: InvitePreviewSchema,
    responseType: 'json',
  },
  acceptInvite: {
    method: 'POST',
    path: '/invites/:code/accept',
    auth: 'session',
    params: InviteParamsSchema,
    query: null,
    request: null,
    response: AcceptInviteResponseSchema,
    responseType: 'json',
  },
  mediaUploadUrl: {
    method: 'POST',
    path: '/trees/:id/media/upload-url',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: MediaUploadRequestSchema,
    response: MediaUploadResponseSchema,
    responseType: 'json',
  },
  /**
   * A short-lived download URL for a media item in the caller's projection.
   * `?variant=thumb` links to its thumbnail instead ('not-found' when it has none).
   */
  mediaUrl: {
    method: 'GET',
    path: '/trees/:id/media/:mediaId/url',
    auth: 'session',
    params: MediaParamsSchema,
    query: MediaUrlQuerySchema,
    request: null,
    response: MediaUrlResponseSchema,
    responseType: 'json',
  },
  /**
   * Copying photos from the old family website: the server fetches one photo
   * from an allow-listed address (remote-media.ts: https only, exact hosts and
   * patterns, every redirect re-checked, at most MAX_REMOTE_REDIRECTS) and
   * answers its bytes, typed by their first bytes (JPEG, PNG, WebP or GIF).
   * Nothing is stored: the client resizes the photo and uploads it through
   * the normal media protocol. Owner and admins only ('forbidden'); rate
   * limited per user. Errors: 'bad-request' (address not allowed, or a
   * redirect to one), 'gone' (the remote answered 401/403/404/410: an expired
   * or private link), 'unsupported-media-type' (not an image),
   * 'payload-too-large' (over MAX_REMOTE_MEDIA_BYTES), 'unavailable'
   * (timeout, network or remote failure). The address is never logged.
   */
  fetchRemoteMedia: {
    method: 'POST',
    path: '/trees/:id/media/fetch-remote',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: FetchRemoteMediaRequestSchema,
    response: null,
    responseType: 'file',
  },
  removalRequest: {
    method: 'POST',
    path: '/public/removal-requests',
    auth: 'public',
    params: null,
    query: null,
    request: RemovalRequestSchema,
    response: RemovalResponseSchema,
    responseType: 'json',
  },
  exportTree: {
    method: 'GET',
    path: '/trees/:id/export',
    auth: 'session',
    params: TreeParamsSchema,
    query: ExportQuerySchema,
    request: null,
    response: null,
    responseType: 'file',
  },
  /**
   * Loads a whole family file into a NEW, EMPTY tree in one step. The owner only
   * (admins get 'forbidden'). The client converts the file in the browser
   * (legacy family-site workbook, GEDCOM 5.5.1/7, or a JSON backup of this app)
   * and sends only the resulting records (ImportTreeRequestSchema); media
   * records are not imported. Refused with 'conflict' when the tree already
   * has people (deleted ones included), any other imported kind of record, or
   * pending suggestions; with 'validation-failed' (the first problems as
   * issues) when the records break a tree rule (dangling references, cycles,
   * two primary names …). The body may be up to MAX_IMPORT_BODY_BYTES (this
   * route's maxBodyBytes) instead of MAX_REQUEST_BODY_BYTES; larger bodies get
   * 'payload-too-large'. The records are applied as server ops by the owner
   * (logged, broadcast to connected clients, exportable); a large import is
   * split into several ops, each small enough for one sync message, all
   * checked before the first is applied. The tree's settings are unchanged.
   */
  importTree: {
    method: 'POST',
    path: '/trees/:id/import',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: ImportTreeRequestSchema,
    response: ImportTreeResponseSchema,
    responseType: 'json',
    maxBodyBytes: MAX_IMPORT_BODY_BYTES,
  },
  /**
   * The order an imported file listed brothers and sisters in, read from the tree's history
   * (empty when the tree was not imported or the history no longer reaches back that far).
   * Changes nothing: the client applies it with siblings.reorder. Owner, admins and editors.
   */
  importOrder: {
    method: 'GET',
    path: '/trees/:id/import-order',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: null,
    response: ImportOrderResponseSchema,
    responseType: 'json',
  },
  checkout: {
    method: 'POST',
    path: '/trees/:id/checkout',
    auth: 'session',
    params: TreeParamsSchema,
    query: null,
    request: CheckoutRequestSchema,
    response: CheckoutResponseSchema,
    responseType: 'json',
  },
} as const satisfies Record<string, RouteDef>;

export type Routes = typeof ROUTES;
export type RouteName = keyof Routes;

type In<S> = S extends z.ZodTypeAny ? z.input<S> : undefined;
type Out<S> = S extends z.ZodTypeAny ? z.output<S> : undefined;

/** Body a client sends (defaults optional). */
export type RouteRequest<N extends RouteName> = In<Routes[N]['request']>;
/** Body the server sees after validation (defaults applied). */
export type ParsedRouteRequest<N extends RouteName> = Out<Routes[N]['request']>;
/** JSON body of a 2xx response (undefined for file downloads). */
export type RouteResponse<N extends RouteName> = Out<Routes[N]['response']>;
export type RouteQuery<N extends RouteName> = In<Routes[N]['query']>;
export type RouteParams<N extends RouteName> = Out<Routes[N]['params']>;

// ───────────── path helpers ─────────────

type ParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

/** `{ id: string; mediaId: string }` for "/trees/:id/media/:mediaId/url". */
export type PathParams<P extends string> = { [K in ParamNames<P>]: string };

function segments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0);
}

/**
 * Fills a route pattern with URL-encoded parameters. Throws when one is missing,
 * empty, or a dot segment: encodeURIComponent leaves "." and ".." as they are,
 * and URL parsers resolve them ("/trees/.." becomes "/"), so the request would
 * reach another route.
 */
export function buildPath<P extends string>(pattern: P, params: PathParams<P>): string {
  const values: Record<string, string> = params;
  return (
    '/' +
    segments(pattern)
      .map((seg) => {
        if (!seg.startsWith(':')) return seg;
        const name = seg.slice(1);
        const v = Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined;
        if (v === undefined || v === '') throw new Error(`missing path parameter "${name}" for ${pattern}`);
        if (v === '.' || v === '..') throw new Error(`path parameter "${name}" cannot be "${v}" (a dot segment) for ${pattern}`);
        return encodeURIComponent(v);
      })
      .join('/')
  );
}

/**
 * Matches a pathname (no query string) against a pattern. Returns the decoded
 * parameters, or null. A trailing slash is ignored.
 */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const want = segments(pattern);
  const got = segments(pathname);
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i] as string;
    const g = got[i] as string;
    if (w.startsWith(':')) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(g);
      } catch {
        return null;
      }
      Object.defineProperty(params, w.slice(1), { value: decoded, enumerable: true, writable: true, configurable: true });
    } else if (w !== g) return null;
  }
  return params;
}

export interface RouteMatch {
  name: RouteName;
  route: RouteDef;
  params: Record<string, string>;
}

/** Finds the route for a method and pathname. Literal segments win over parameters. */
export function findRoute(method: string, pathname: string): RouteMatch | null {
  let best: { match: RouteMatch; literals: number } | null = null;
  for (const name of Object.keys(ROUTES) as RouteName[]) {
    const route: RouteDef = ROUTES[name];
    if (route.method !== method.toUpperCase()) continue;
    const params = matchPath(route.path, pathname);
    if (!params) continue;
    const literals = segments(route.path).filter((s) => !s.startsWith(':')).length;
    if (!best || literals > best.literals) best = { match: { name, route, params }, literals };
  }
  return best?.match ?? null;
}

/** The largest request body a route accepts: its own `maxBodyBytes`, else MAX_REQUEST_BODY_BYTES. */
export function maxBodyBytesOf(route: RouteDef): number {
  return route.maxBodyBytes ?? MAX_REQUEST_BODY_BYTES;
}

/**
 * Parses the query string of a URL into a plain object (last value wins) so it
 * can be validated with a route's `query` schema.
 */
export function queryObject(search: string | URLSearchParams): Record<string, string> {
  const sp = typeof search === 'string' ? new URLSearchParams(search) : search;
  const out: Record<string, string> = {};
  for (const [k, v] of sp) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  return out;
}
