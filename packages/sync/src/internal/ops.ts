import { DEFAULT_PRIVACY, parseHlc, type ApplyContext, type Op, type OpBody, type SeqOp, type TreeState } from '@ft/core';
import { MAX_MESSAGE_BYTES, MAX_OPS_PER_MESSAGE, utf8ByteLength } from '@ft/api-contract';

/** The body of an op without its envelope (opId, actor, hlc, seq). No op body uses those keys. */
export function bodyOf(op: Op | SeqOp): OpBody {
  const body: Record<string, unknown> = { ...op };
  delete body.opId;
  delete body.actor;
  delete body.hlc;
  delete body.seq;
  return body as unknown as OpBody;
}

/**
 * The context every replica applies an op with: its author and the physical
 * time of its HLC. Using the op's own clock (not the receiver's) makes
 * timestamps written by apply (deletedAt, decidedAt, removedAt …) identical on
 * the server and on every client. Throws RangeError on a malformed HLC.
 */
export function contextOf(op: Op): ApplyContext {
  return { actor: op.actor, now: parseHlc(op.hlc).time };
}

/** Bytes of `{"t":"ops","ops":[]}`: the envelope every ops message carries. */
const OPS_ENVELOPE_BYTES = utf8ByteLength('{"t":"ops","ops":[]}');

/** Bytes the server adds when it echoes an op back as a SeqOp: `,"seq":` and the longest possible seq. */
const SEQ_FIELD_BYTES = utf8ByteLength(`,"seq":${Number.MAX_SAFE_INTEGER}`);

/**
 * Largest op (as JSON) a client may author. The server broadcasts every applied
 * op with its seq added, so an op that only just fit in the client's own `ops`
 * message could not be sent back to anyone.
 */
export const MAX_OP_BYTES = MAX_MESSAGE_BYTES - OPS_ENVELOPE_BYTES - SEQ_FIELD_BYTES;

export function opBytes(op: unknown): number {
  return utf8ByteLength(JSON.stringify(op));
}

/** Whether `op` (an Op or SeqOp exactly as it will be sent) fits alone in one `ops` message. */
export function fitsInOneMessage(op: unknown, maxBytes = MAX_MESSAGE_BYTES): boolean {
  return OPS_ENVELOPE_BYTES + opBytes(op) <= maxBytes;
}

/**
 * Splits ops into `ops` message payloads of at most `maxCount` ops and
 * `maxBytes` UTF-8 bytes each (envelope included), preserving order. Ops that
 * cannot fit even alone are returned in `oversized` and left out of the chunks.
 */
export function chunkOps<T>(
  ops: readonly T[],
  maxCount = MAX_OPS_PER_MESSAGE,
  maxBytes = MAX_MESSAGE_BYTES,
): { chunks: T[][]; oversized: T[] } {
  const chunks: T[][] = [];
  const oversized: T[] = [];
  let cur: T[] = [];
  let curBytes = OPS_ENVELOPE_BYTES;
  for (const op of ops) {
    const b = opBytes(op);
    if (OPS_ENVELOPE_BYTES + b > maxBytes) {
      oversized.push(op);
      continue;
    }
    // Every op after the first in a chunk costs one more byte for its comma.
    if (cur.length && (cur.length >= maxCount || curBytes + 1 + b > maxBytes)) {
      chunks.push(cur);
      cur = [];
      curBytes = OPS_ENVELOPE_BYTES;
    }
    curBytes += (cur.length ? 1 : 0) + b;
    cur.push(op);
  }
  if (cur.length) chunks.push(cur);
  return { chunks, oversized };
}

type PatchBody = Extract<OpBody, { type: 'entity.patch' | 'settings.patch' | 'member.patch' }>;

/**
 * Prepares a body for the wire. Core treats an `undefined` patch value as a
 * removal, but JSON drops undefined values, so the server would see a no-op;
 * such keys are moved to `unset` (at any batch depth). Everything else is
 * copied through a JSON round trip, which also detaches the op from objects
 * the caller still holds.
 */
export function normalizeBody(body: OpBody): OpBody {
  return JSON.parse(JSON.stringify(moveUndefinedToUnset(body))) as OpBody;
}

function moveUndefinedToUnset(body: OpBody): OpBody {
  if (typeof body !== 'object' || body === null) return body;
  if (body.type === 'batch' && Array.isArray(body.ops)) return { ...body, ops: body.ops.map(moveUndefinedToUnset) };
  if (body.type !== 'entity.patch' && body.type !== 'settings.patch' && body.type !== 'member.patch') return body;
  const b = body as PatchBody;
  const patch: unknown = b.patch;
  if (typeof patch !== 'object' || patch === null) return body;
  const removed = Object.entries(patch).filter(([, v]) => v === undefined).map(([k]) => k);
  if (removed.length === 0) return body;
  const unset: string[] = Array.isArray(b.unset) ? [...(b.unset as string[])] : [];
  for (const k of removed) if (!unset.includes(k)) unset.push(k);
  const kept = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  return { ...b, patch: kept, unset } as unknown as OpBody;
}

/** An empty tree with no members: stands in for `confirmed` until the first snapshot. */
export function placeholderState(): TreeState {
  return {
    persons: {},
    names: {},
    parentLinks: {},
    unions: {},
    ties: {},
    events: {},
    attributes: {},
    places: {},
    media: {},
    notes: {},
    termOverrides: {},
    members: {},
    claims: {},
    suggestions: {},
    settings: {
      name: '',
      packs: [],
      defaultVariant: '',
      privacy: structuredClone(DEFAULT_PRIVACY),
      minorAge: 18,
      createdAt: 0,
    },
  };
}

/** One readable line from a zod error. */
export function describeIssues(issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>): string {
  const first = issues[0];
  if (!first) return 'invalid op';
  return first.path.length ? `${first.path.join('.')}: ${first.message}` : first.message;
}
