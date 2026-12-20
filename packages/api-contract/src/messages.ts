/**
 * WebSocket protocol for /trees/:id/sync.
 *
 * Client → server: `hello` first (protocol version, last seq it holds, client id),
 * then `ops`, `undo` and `ping`. Server → client: `welcome` (identity and role),
 * then a snapshot (one `snapshot` message, or `snapshot-chunk` messages when it
 * does not fit one) or the missing `ops`, `ack` / `suggested` / `reject` per op
 * or undo sent, `error` for connection-level problems, `pong`.
 *
 * Every message is one JSON text frame of at most MAX_MESSAGE_BYTES UTF-8 bytes,
 * in either direction; senders split long op runs into chunks of
 * MAX_OPS_PER_MESSAGE, and servers split large snapshots with encodeSnapshot.
 *
 * Direction matters for op bodies: servers send what core's privacy projection
 * produces (entity.forget, suggestions with hiddenOps); clients may never send
 * those (ClientOpSchema), because a projected copy sent back would overwrite the
 * full record with its redaction.
 */
import { z } from 'zod';
import type { OpErrorCode } from '@ft/core';
import { MAX_JSON_DEPTH, MAX_MESSAGE_BYTES, MAX_MESSAGE_TEXT, MAX_OPS_PER_MESSAGE, MAX_SNAPSHOT_CHUNKS } from './limits';
import { IdSchema, SeqSchema, UserIdSchema, UuidSchema, isPlainObject } from './primitives';
import { RoleSchema } from './records';
import { ClientOpSchema, SeqOpSchema } from './ops';
import { TreeStateSchema } from './state';
import { isWellFormed } from './internal/chunk';
import { describe, firstIssueText, toIssues } from './internal/issues';

/** Human-readable explanation accompanying a code. */
const MessageTextSchema = z.string().max(MAX_MESSAGE_TEXT);

// ───────────── codes ─────────────

/** Why the server refused one op. Superset of core's OpErrorCode. */
export const OP_REJECT_CODES = [
  'not-found',
  'deleted',
  'already-exists',
  'invalid',
  'cycle',
  'too-many-birth-parents',
  'duplicate-link',
  'self-link',
  'forbidden',
  'conflict',
  /** Plan limit reached (e.g. editors on the free plan). */
  'limit-exceeded',
  'rate-limited',
  /** `undo` only: an op logged after the one to undo changed a record its inverse touches. */
  'undo-conflict',
  /**
   * The op's HLC wall time is more than the server's allowed skew (MAX_CLOCK_SKEW_MS by default)
   * ahead of the server clock; clocks that are behind are always accepted. The client's clock is
   * wrong: the op is dropped like any rejected op. Added after protocol 2 shipped (an addition:
   * every reject that parsed before still parses; a client built before it cannot parse this code).
   */
  'clock-skew',
] as const;
export const OpRejectCodeSchema = z.enum(OP_REJECT_CODES);
export type OpRejectCode = z.infer<typeof OpRejectCodeSchema>;
// Compile-time: every core OpErrorCode can be sent as a reject code.
const _rejectCovers: OpErrorCode extends OpRejectCode ? true : never = true;
void _rejectCovers;

/** Connection-level problems; the server may close the socket after sending one. */
export const WS_ERROR_CODES = [
  'bad-message',
  'too-large',
  'unsupported-protocol',
  'hello-required',
  'unauthorized',
  'forbidden',
  'not-found',
  'rate-limited',
  /** The viewer's projected tree exceeds MAX_SNAPSHOT_BYTES; reconnecting does not help until it shrinks. */
  'snapshot-too-large',
  'internal',
] as const;
export const WsErrorCodeSchema = z.enum(WS_ERROR_CODES);
export type WsErrorCode = z.infer<typeof WsErrorCodeSchema>;

// ───────────── client → server ─────────────

export const ClientHelloSchema = z
  .object({
    t: z.literal('hello'),
    /** The client's PROTOCOL_VERSION; any positive integer parses so the server can answer 'unsupported-protocol'. */
    protocol: z.number().int().positive(),
    /** Highest seq the client has applied, or null for a fresh client (server sends a snapshot). */
    lastSeq: SeqSchema.nullable(),
    /** Stable per-device id (also used as the HLC node id). */
    clientId: IdSchema,
  })
  .strict();

export const ClientOpsSchema = z
  .object({
    t: z.literal('ops'),
    /** Projection-only bodies (entity.forget, suggestions with hiddenOps) are refused at any depth. */
    ops: z.array(ClientOpSchema).min(1).max(MAX_OPS_PER_MESSAGE),
  })
  .strict();

export const ClientPingSchema = z.object({ t: z.literal('ping') }).strict();

/**
 * Server-side undo (protocol 2): asks the server to undo an op it applied earlier.
 * Clients never send inverses: the server replays the inverse @ft/core returned
 * when it applied `opId`. Rules the server applies:
 * - Before `hello`: `error` 'hello-required', as for `ops`.
 * - `undoOpId` is a fresh UUID the client chose; it names the undo as an opId
 *   names an op, and must differ from `opId`. The server deduplicates on it like
 *   an opId: a repeated undo (e.g. resent after a reconnect) gets the outcome of
 *   the first, and an undoOpId already used by another op is rejected 'conflict'.
 * - Replies reuse `ack` / `reject` with `opId: undoOpId`; never `suggested`.
 * - 'not-found': the server holds no inverse for `opId`: unknown, never applied
 *   (rejected), older than the server's undo history window (server policy), or
 *   an op that changed nothing (its inverse is empty).
 * - 'forbidden': the requester is neither the op's actor nor an admin or owner of
 *   the tree, or core's authorize does not let the requester apply the inverse now
 *   (an undo is never turned into a suggestion).
 * - 'undo-conflict': an op logged after `opId` changed a record the inverse
 *   touches (an entity record by kind and id, a member, claim or suggestion, or the
 *   tree settings). Undoing the same op twice is such a conflict.
 * - Otherwise the inverse is applied as one op (the single inverse body, or a batch
 *   of them) with opId = undoOpId, actor = the requester and an hlc from the
 *   server's clock, logged and broadcast like any op: every connection, the
 *   requester's included, receives it projected (or a snapshot) before the
 *   requester's `ack { opId: undoOpId, seq }`. When core refuses the inverse,
 *   `reject` carries core's code.
 * - An op answered `suggested` is undone through the suggestion.create the server
 *   logged for it: its inverse withdraws the suggestion while it is pending.
 * - The undo has an inverse of its own: undoing `undoOpId` redoes the op.
 */
export const ClientUndoSchema = z
  .object({
    t: z.literal('undo'),
    /** The op to undo, as the client sent it (or as it reached the client in `ops`). */
    opId: UuidSchema,
    /** A new UUID chosen by the client: the undo's own op id, echoed in ack / reject. */
    undoOpId: UuidSchema,
  })
  .strict();

export const ClientMessageSchema = z
  .discriminatedUnion('t', [ClientHelloSchema, ClientOpsSchema, ClientUndoSchema, ClientPingSchema])
  .superRefine((m, ctx) => {
    if (m.t === 'undo' && m.undoOpId === m.opId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['undoOpId'], message: 'undoOpId must be a new id, not the opId being undone' });
    }
  });
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ───────────── server → client ─────────────

export const ServerWelcomeSchema = z
  .object({
    t: z.literal('welcome'),
    /** Current head of the tree's op log. */
    seq: SeqSchema,
    role: RoleSchema,
    /** The person node this member has claimed, if any. */
    personId: IdSchema.optional(),
    userId: UserIdSchema,
  })
  .strict();

export const ServerSnapshotSchema = z
  .object({
    t: z.literal('snapshot'),
    seq: SeqSchema,
    /** Already projected for this viewer. */
    state: TreeStateSchema,
  })
  .strict();

/**
 * One slice of a snapshot too large for a single `snapshot` message (protocol 2).
 * The rules (see snapshot.ts; encodeSnapshot and SnapshotAssembler implement them):
 * - A snapshot whose `snapshot` message fits MAX_MESSAGE_BYTES is always sent as
 *   that single message; only larger ones are chunked, so `count` is at least 2.
 * - The chunks of one snapshot are sent back to back, in order: `index` runs
 *   0 … count − 1, and `seq` and `count` are the same in every chunk. Any other
 *   server message between the first and the last chunk is a protocol error.
 * - `data` slices are non-empty and end on code point boundaries (a surrogate
 *   pair is never split, so a slice never holds a lone surrogate). Joined in
 *   index order they are the JSON text of the projected TreeState, exactly what
 *   `state` would be in a `snapshot` message, at most MAX_SNAPSHOT_BYTES UTF-8
 *   bytes; once complete it is handled like `{ t: 'snapshot', seq, state }`.
 * Rules that span messages (order, index < count) are checked by the assembler.
 */
export const ServerSnapshotChunkSchema = z
  .object({
    t: z.literal('snapshot-chunk'),
    seq: SeqSchema,
    index: z.number().int().nonnegative().max(MAX_SNAPSHOT_CHUNKS - 1),
    count: z.number().int().min(2, 'a snapshot that fits one message is sent as `snapshot`').max(MAX_SNAPSHOT_CHUNKS),
    data: z
      .string()
      .min(1)
      .max(MAX_MESSAGE_BYTES)
      .refine(isWellFormed, 'chunk data holds a lone surrogate: chunks must not split a surrogate pair'),
  })
  .strict();

export const ServerOpsSchema = z
  .object({
    t: z.literal('ops'),
    /** Already projected for this viewer, in seq order. */
    ops: z.array(SeqOpSchema).min(1).max(MAX_OPS_PER_MESSAGE),
  })
  .strict();

export const ServerAckSchema = z.object({ t: z.literal('ack'), opId: UuidSchema, seq: SeqSchema.min(1) }).strict();

/** The op was turned into a suggestion for review instead of being applied. */
export const ServerSuggestedSchema = z
  .object({ t: z.literal('suggested'), opId: UuidSchema, suggestionId: IdSchema })
  .strict();

export const ServerRejectSchema = z
  .object({ t: z.literal('reject'), opId: UuidSchema, code: OpRejectCodeSchema, message: MessageTextSchema })
  .strict();

export const ServerErrorSchema = z
  .object({ t: z.literal('error'), code: WsErrorCodeSchema, message: MessageTextSchema })
  .strict();

export const ServerPongSchema = z.object({ t: z.literal('pong') }).strict();

export const ServerMessageSchema = z.discriminatedUnion('t', [
  ServerWelcomeSchema,
  ServerSnapshotSchema,
  ServerSnapshotChunkSchema,
  ServerOpsSchema,
  ServerAckSchema,
  ServerSuggestedSchema,
  ServerRejectSchema,
  ServerErrorSchema,
  ServerPongSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ───────────── parsing ─────────────

export type MessageParseErrorCode = 'too-large' | 'invalid-json' | 'too-deep' | 'invalid-message';

export interface MessageIssue {
  path: (string | number)[];
  code: string;
  message: string;
}

/** One op of an `ops` message that failed validation (lets a server reject it by opId). */
export interface RejectedOp {
  index: number;
  /** The op's opId when it was a string, even if not a valid UUID (at most 64 characters). */
  opId?: string;
  /** At most MAX_MESSAGE_TEXT characters. */
  message: string;
}

/**
 * Every text in a parse error (messages, path segments) is clipped so a server
 * can relay it in a `reject` or `error` frame: zod echoes client input (unknown
 * key names, invalid enum values) into its messages.
 */
export interface MessageParseError {
  code: MessageParseErrorCode;
  /** At most MAX_MESSAGE_TEXT characters. */
  message: string;
  /** At most MAX_REPORTED_ISSUES validation issues (only for 'invalid-message'). */
  issues: MessageIssue[];
  /** For `ops` messages: the ops that failed, by index. */
  rejectedOps?: RejectedOp[];
}

export type ParseResult<T> = { ok: true; msg: T } | { ok: false; error: MessageParseError };

/** UTF-8 length of a string without allocating; lone surrogates count as U+FFFD (3 bytes). */
export function utf8ByteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** True when `raw` is longer than `max` UTF-8 bytes. Skips counting when the answer follows from its length. */
export function exceedsBytes(raw: string, max: number): boolean {
  // Each UTF-16 code unit encodes to 1–3 bytes (a surrogate pair to 4 for 2 units).
  if (raw.length > max) return true;
  if (raw.length * 3 <= max) return false;
  return utf8ByteLength(raw) > max;
}

/** Nesting depth of JSON containers (iterative, so hostile input cannot overflow the stack). */
export function jsonDepth(value: unknown): number {
  let max = 0;
  const stack: Array<{ v: unknown; d: number }> = [{ v: value, d: 1 }];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const { v, d } = top;
    if (typeof v !== 'object' || v === null) continue;
    if (d > max) max = d;
    for (const child of Array.isArray(v) ? v : Object.values(v)) {
      if (typeof child === 'object' && child !== null) stack.push({ v: child, d: d + 1 });
    }
  }
  return max;
}

function rejectedOpsOf(value: unknown, error: z.ZodError): RejectedOp[] | undefined {
  if (!isPlainObject(value) || value.t !== 'ops' || !Array.isArray(value.ops)) return undefined;
  const ops: unknown[] = value.ops;
  const byIndex = new Map<number, RejectedOp>();
  for (const issue of error.issues) {
    const [head, index] = issue.path;
    if (head !== 'ops' || typeof index !== 'number' || byIndex.has(index)) continue;
    const raw = ops[index];
    const opId = isPlainObject(raw) && typeof raw.opId === 'string' ? raw.opId.slice(0, 64) : undefined;
    byIndex.set(index, { index, ...(opId !== undefined ? { opId } : {}), message: describe(issue.path.slice(2), issue.message) });
  }
  return byIndex.size ? [...byIndex.values()].sort((a, b) => a.index - b.index) : undefined;
}

function fail(code: MessageParseErrorCode, message: string, issues: MessageIssue[] = [], rejectedOps?: RejectedOp[]): ParseResult<never> {
  return { ok: false, error: { code, message, issues, ...(rejectedOps ? { rejectedOps } : {}) } };
}

/** Size check, JSON parse, depth check, then schema validation. Never throws. */
function parseMessage<S extends z.ZodTypeAny>(raw: string, schema: S): ParseResult<z.output<S>> {
  if (typeof raw !== 'string') return fail('invalid-message', 'message must be a text frame');
  if (exceedsBytes(raw, MAX_MESSAGE_BYTES)) return fail('too-large', `message exceeds ${MAX_MESSAGE_BYTES} bytes`);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail('invalid-json', 'message is not valid JSON');
  }
  if (jsonDepth(value) > MAX_JSON_DEPTH) return fail('too-deep', `message nests deeper than ${MAX_JSON_DEPTH} levels`);
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, msg: r.data };
  return fail('invalid-message', firstIssueText(r.error, 'invalid message'), toIssues(r.error), rejectedOpsOf(value, r.error));
}

export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
  return parseMessage(raw, ClientMessageSchema);
}

export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
  return parseMessage(raw, ServerMessageSchema);
}

export type EncodeResult = { ok: true; raw: string; bytes: number } | { ok: false; bytes: number; message: string };

/**
 * Serialises a message and checks it against MAX_MESSAGE_BYTES (does not
 * re-validate the shape: callers build messages from typed values).
 */
export function encodeMessage(msg: ClientMessage | ServerMessage): EncodeResult {
  const raw = JSON.stringify(msg);
  const bytes = utf8ByteLength(raw);
  if (bytes > MAX_MESSAGE_BYTES) return { ok: false, bytes, message: `message is ${bytes} bytes; the limit is ${MAX_MESSAGE_BYTES}` };
  return { ok: true, raw, bytes };
}
