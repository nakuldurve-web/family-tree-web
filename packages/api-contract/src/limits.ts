/**
 * Protocol constants shared by server and clients. Changing any of these is a
 * wire change: bump PROTOCOL_VERSION when a value shrinks or a shape changes.
 *
 * @ft/core keeps copies of the record limits in RECORD_LIMITS (it does not depend
 * on this package) and enforces them on apply and in validateState, so every
 * core-valid state passes the wire schemas. test/limits.test.ts checks the copies
 * stay equal: MAX_ID, MAX_STRING, MAX_NAME, MAX_TOKEN, MAX_STORAGE_KEY,
 * MAX_MILLIS, and core's op depth below MAX_OP_DEPTH.
 */

/**
 * Sent in `hello`; the server refuses clients on another major protocol.
 *
 * 2 (not backward compatible with 1):
 * - servers may send a large snapshot as `snapshot-chunk` messages (see snapshot.ts);
 * - clients may send `undo` (server-side undo) and get the reject code 'undo-conflict';
 * - server-to-client bodies include core's projection-only shapes (entity.forget,
 *   Suggestion.hiddenOps), which clients may never send back;
 * - Attribute.group; ids are 1–64 of [A-Za-z0-9_-] (1 also allowed '.', ':' and '~');
 * - the WebSocket error code 'snapshot-too-large'.
 */
export const PROTOCOL_VERSION = 2;

/**
 * Default allowed clock skew: a server refuses an op whose HLC wall time is more than this many
 * milliseconds ahead of its own clock (reject code 'clock-skew'), so one device with a fast clock
 * cannot drag every replica's HLC into the future. Clocks that are behind are always accepted.
 */
export const MAX_CLOCK_SKEW_MS = 10 * 60_000;

/**
 * Default per-connection budget of a sync socket: ops (each op in an `ops` message, each `undo`
 * and each `hello` after the first) per minute, as a token bucket holding one minute's worth, so a fresh connection may
 * send this many at once. Over it the server sends `error` 'rate-limited' and closes the socket
 * (the client reconnects with backoff). A client draining a long offline queue can pace itself by it.
 */
export const SYNC_MAX_OPS_PER_MINUTE = 600;

/**
 * Default per-connection budget of newly rejected ops (and undos) per minute, as a token bucket
 * holding one minute's worth; resends answered from a stored outcome do not count. Over it the
 * server sends `error` 'rate-limited' and closes the socket without answering the op that went over.
 */
export const SYNC_MAX_REJECTED_PER_MINUTE = 60;

/** Most ops in one `ops` WebSocket message (either direction; servers chunk catch-up). */
export const MAX_OPS_PER_MESSAGE = 200;

/**
 * Largest WebSocket message, in UTF-8 bytes. Cloudflare caps WebSocket frames at
 * 1 MiB, so this leaves headroom; a snapshot larger than this is sent as
 * `snapshot-chunk` messages (see snapshot.ts).
 */
export const MAX_MESSAGE_BYTES = 1_000_000;

/**
 * Largest REST request body, in bytes. Servers refuse a larger body with
 * 'payload-too-large' before parsing it (media bytes go to signed upload URLs,
 * not through JSON).
 */
export const MAX_REQUEST_BODY_BYTES = 1_000_000;

/**
 * Largest body of the importTree route (POST /trees/:id/import), in bytes: the
 * records of a whole family file converted in the browser. It is the only
 * route with a larger cap than MAX_REQUEST_BODY_BYTES (its RouteDef carries it
 * as `maxBodyBytes`); servers enforce it on the declared length and while
 * reading. About 30,000 people with names, events and links fit.
 */
export const MAX_IMPORT_BODY_BYTES = 16_000_000;

/** Most records (all kinds together) in one importTree request. */
export const MAX_IMPORT_RECORDS = 250_000;

/**
 * Largest snapshot: UTF-8 bytes of the JSON text of its `state` (the viewer's
 * projected TreeState). A snapshot whose single `snapshot` message would exceed
 * MAX_MESSAGE_BYTES travels as `snapshot-chunk` messages; one larger than this
 * cannot be sent over the socket at all (the server sends `error`
 * 'snapshot-too-large'). Clients stop assembling past it, which bounds their memory.
 */
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

/**
 * Most `snapshot-chunk` messages in one snapshot. Every chunk but the last is
 * filled to within a few bytes of MAX_MESSAGE_BYTES, and JSON escaping costs at
 * most two message bytes per byte of snapshot text (a quote or backslash), so a
 * MAX_SNAPSHOT_BYTES snapshot needs at most about 135 chunks.
 */
export const MAX_SNAPSHOT_CHUNKS = 256;

/** Longest free-text value (notes, descriptions, captions, name parts …), in UTF-16 code units. */
export const MAX_STRING = 10_000;

/** Longest record id or user id. */
export const MAX_ID = 64;

/** Longest display name (tree names, member/user display names, requester names). */
export const MAX_NAME = 200;

/** Longest machine token (attribute keys, kinship paths, pack ids and variants …). */
export const MAX_TOKEN = 256;

/** Longest media storage key (object key in private storage). */
export const MAX_STORAGE_KEY = 1024;

/** Largest epoch-milliseconds value: the most a JS Date can hold (8.64e15). */
export const MAX_MILLIS = 8_640_000_000_000_000;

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
