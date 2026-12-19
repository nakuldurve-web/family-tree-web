/**
 * Protocol constants shared by server and clients. Changing any of these is a
 * wire change: bump PROTOCOL_VERSION when a value shrinks or a shape changes.
 */

/** Sent in `hello`; the server refuses clients on another major protocol. */
export const PROTOCOL_VERSION = 1;

/** Most ops in one `ops` WebSocket message (either direction; servers chunk catch-up). */
export const MAX_OPS_PER_MESSAGE = 200;

/**
 * Largest WebSocket message, in UTF-8 bytes. Cloudflare caps WebSocket frames at
 * 1 MiB, so this leaves headroom; snapshots larger than this must be chunked or
 * fetched another way.
 */
export const MAX_MESSAGE_BYTES = 1_000_000;

/** Longest free-text value (notes, descriptions, captions, name parts …), in UTF-16 code units. */
export const MAX_STRING = 10_000;

/** Longest record id or user id. */
export const MAX_ID = 64;

/** Longest display name (tree names, member/user display names, requester names). */
export const MAX_NAME = 200;

/** Longest machine token (attribute keys, kinship paths, variants, mime types, storage keys …). */
export const MAX_TOKEN = 256;

/** Longest URL accepted in responses (signed upload/read URLs, checkout URLs). */
export const MAX_URL = 4096;

/** Longest email address (RFC 5321 path limit). */
export const MAX_EMAIL = 254;

/**
 * Deepest nesting of op bodies on the wire, counted as the number of `ops`
 * arrays (batch.ops, Suggestion.ops) between the op, standalone body or record
 * being parsed and a body. A message's own `ops` array is transport, not
 * nesting, so an op is valid inside a message exactly when it is valid alone.
 * Deliberately looser than core's own limit (16 below a top-level body), which
 * the server still enforces on apply: the server's projection of a suggestion
 * approval re-wraps the suggestion's ops two levels deeper
 * (batch → governance.restore.suggestions[].ops), and clients must accept every
 * body the server can legitimately send. The limit exists to bound recursion.
 */
export const MAX_OP_DEPTH = 24;

/**
 * Deepest nesting of JSON containers accepted by the message parsers (checked
 * before schema validation, to bound recursion). It must admit everything the
 * schemas accept, or a valid op would fail inside a message. Worst case: an op
 * level costs up to four (governance.restore → suggestions[] → suggestion →
 * ops[]; a batch costs two), so 4 × MAX_OP_DEPTH = 96, plus the message envelope
 * (3, or 6 down to a snapshot's suggestion ops) and the deepest record (6:
 * person.unmerge → restore → person[] → person → privacy → { only } → []),
 * about 106. 128 leaves headroom.
 */
export const MAX_JSON_DEPTH = 128;

/** Most validation issues carried in a parse error. */
export const MAX_REPORTED_ISSUES = 20;

/**
 * Longest human-readable message in a protocol frame (`reject`, `error`) or an
 * API error body. Parse errors are clipped to it so a server can relay them.
 */
export const MAX_MESSAGE_TEXT = 1000;

/** Longest string segment kept in a reported issue path (record keys can be long). */
export const MAX_PATH_SEGMENT = 256;

/**
 * Most validation issues one op body reports. Bodies are parsed one nesting
 * level at a time and each level re-reports the issues below it, so without a
 * cap a hostile message costs CPU proportional to depth × issues. Past the cap
 * a single summary issue is added.
 */
export const MAX_BODY_ISSUES = 100;
