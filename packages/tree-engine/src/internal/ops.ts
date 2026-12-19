import { parseHlc, type ApplyContext, type Op, type OpBody, type SeqOp } from '@ft/core';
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
 * time of its HLC, so timestamps written by apply are identical everywhere.
 * Throws RangeError on a malformed HLC.
 */
export function contextOf(op: Op): ApplyContext {
  return { actor: op.actor, now: parseHlc(op.hlc).time };
}

/** An op that changes nothing: what a viewer who may not see an op receives under its envelope. */
export const EMPTY_BATCH: OpBody = { type: 'batch', ops: [] };

/** Bytes of `{"t":"ops","ops":[]}`: the envelope every ops message carries. */
const OPS_ENVELOPE_BYTES = utf8ByteLength('{"t":"ops","ops":[]}');

export function opBytes(op: unknown): number {
  return utf8ByteLength(JSON.stringify(op));
}

/** Whether `op` (exactly as it will be sent) fits alone in one `ops` message of at most `maxBytes`. */
export function fitsInOneMessage(op: unknown, maxBytes = MAX_MESSAGE_BYTES): boolean {
  return OPS_ENVELOPE_BYTES + opBytes(op) <= maxBytes;
}

/**
 * Splits ops into `ops` message payloads of at most `maxCount` ops and
 * `maxBytes` UTF-8 bytes each (envelope included), preserving order. Ops that
 * cannot fit even alone are returned in `oversized`.
 */
export function chunkOps<T>(ops: readonly T[], maxCount = MAX_OPS_PER_MESSAGE, maxBytes = MAX_MESSAGE_BYTES): { chunks: T[][]; oversized: T[] } {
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
