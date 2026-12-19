/**
 * Snapshots of any size up to MAX_SNAPSHOT_BYTES over WebSocket messages of at
 * most MAX_MESSAGE_BYTES (protocol 2). The wire rules are on
 * ServerSnapshotChunkSchema.
 *
 * Server: `encodeSnapshot(seq, state)` returns the frames to send, back to back
 * and with no other message in between: one `snapshot` message when it fits,
 * otherwise `snapshot-chunk` messages. A projected state over MAX_SNAPSHOT_BYTES
 * cannot be sent; the server answers `error` 'snapshot-too-large' instead.
 *
 * Client: pass every parsed server message through one SnapshotAssembler per
 * connection. It answers `pass` for messages that are not part of a chunked
 * snapshot (handle them as usual), `pending` while chunks arrive, `complete`
 * with the assembled `snapshot` message (handle it as if it had arrived whole),
 * or `error` when the server broke the rules. After an error the assembler has
 * dropped the partial snapshot; the client should treat it like a message it
 * cannot parse (close and reconnect with the last seq it applied). Call reset()
 * when the connection closes.
 */
import type { TreeState } from '@ft/core';
import { MAX_JSON_DEPTH, MAX_MESSAGE_BYTES, MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_CHUNKS } from './limits';
import { jsonDepth, utf8ByteLength, type MessageIssue, type ServerMessage } from './messages';
import { TreeStateSchema } from './state';
import { splitJsonText } from './internal/chunk';
import { firstIssueText, toIssues } from './internal/issues';

export type ServerSnapshotMessage = Extract<ServerMessage, { t: 'snapshot' }>;
export type ServerSnapshotChunk = Extract<ServerMessage, { t: 'snapshot-chunk' }>;

// ───────────── encoding (server) ─────────────

export interface EncodedSnapshotMessage {
  msg: ServerSnapshotMessage | ServerSnapshotChunk;
  /** `msg` serialised with JSON.stringify: one text frame. */
  raw: string;
  /** UTF-8 length of `raw`; never more than MAX_MESSAGE_BYTES. */
  bytes: number;
}

export type SnapshotEncodeResult =
  /** `stateBytes`: UTF-8 length of the state's JSON text. */
  | { ok: true; messages: EncodedSnapshotMessage[]; stateBytes: number }
  | { ok: false; stateBytes: number; message: string };

/** Bytes of a chunk message around its data, for the widest index and count a snapshot can have. */
function chunkEnvelopeBytes(seq: number): number {
  return JSON.stringify({ t: 'snapshot-chunk', seq, index: MAX_SNAPSHOT_CHUNKS, count: MAX_SNAPSHOT_CHUNKS, data: '' }).length;
}

/**
 * The messages that carry `state` (already projected for the viewer) at `seq`:
 * a single `snapshot` message when it fits MAX_MESSAGE_BYTES, otherwise
 * `snapshot-chunk` messages, each filled close to MAX_MESSAGE_BYTES. Refuses
 * (ok: false) a state whose JSON exceeds MAX_SNAPSHOT_BYTES. Does not re-validate
 * the state: callers build it from typed values.
 */
export function encodeSnapshot(seq: number, state: TreeState): SnapshotEncodeResult {
  const text = JSON.stringify(state);
  const stateBytes = utf8ByteLength(text);
  if (stateBytes > MAX_SNAPSHOT_BYTES) {
    return { ok: false, stateBytes, message: `the snapshot is ${stateBytes} bytes; the limit is ${MAX_SNAPSHOT_BYTES}` };
  }
  // Same text as JSON.stringify({ t: 'snapshot', seq, state }), without serialising the state twice.
  const head = `{"t":"snapshot","seq":${JSON.stringify(seq)},"state":`;
  const singleBytes = head.length + stateBytes + 1;
  if (singleBytes <= MAX_MESSAGE_BYTES) {
    return { ok: true, stateBytes, messages: [{ msg: { t: 'snapshot', seq, state }, raw: `${head}${text}}`, bytes: singleBytes }] };
  }
  const pieces = splitJsonText(text, MAX_MESSAGE_BYTES - chunkEnvelopeBytes(seq));
  const count = pieces.length;
  // Unreachable for a state within MAX_SNAPSHOT_BYTES (see MAX_SNAPSHOT_CHUNKS); kept as a guard.
  if (count > MAX_SNAPSHOT_CHUNKS) return { ok: false, stateBytes, message: `the snapshot needs ${count} chunks; the limit is ${MAX_SNAPSHOT_CHUNKS}` };
  const messages = pieces.map((data, index): EncodedSnapshotMessage => {
    const msg: ServerSnapshotChunk = { t: 'snapshot-chunk', seq, index, count, data };
    const raw = JSON.stringify(msg);
    const bytes = utf8ByteLength(raw);
    if (bytes > MAX_MESSAGE_BYTES) throw new Error(`snapshot chunk ${index} is ${bytes} bytes (a bug in encodeSnapshot)`);
    return { msg, raw, bytes };
  });
  return { ok: true, stateBytes, messages };
}

// ───────────── assembling (client) ─────────────

export type SnapshotAssemblyErrorCode =
  /** A chunk out of order: not starting at index 0, a skipped or repeated index, or another seq or count. */
  | 'unexpected-chunk'
  /** Another server message arrived between the first and the last chunk. */
  | 'interrupted'
  /** The chunks add up to more than MAX_SNAPSHOT_BYTES. */
  | 'too-large'
  /** The joined text is not JSON. */
  | 'invalid-json'
  /** The joined JSON nests deeper than a `snapshot` message may (MAX_JSON_DEPTH, counting the message). */
  | 'too-deep'
  /** The joined JSON is not a valid TreeState. */
  | 'invalid-snapshot';

export interface SnapshotAssemblyError {
  code: SnapshotAssemblyErrorCode;
  /** At most MAX_MESSAGE_TEXT characters. */
  message: string;
  /** For 'invalid-snapshot': at most MAX_REPORTED_ISSUES issues, paths relative to the state. */
  issues: MessageIssue[];
}

export type SnapshotStep =
  /** Not part of a chunked snapshot: handle `msg` as usual. */
  | { status: 'pass'; msg: ServerMessage }
  /** A chunk was accepted; more are due. */
  | { status: 'pending'; received: number; count: number }
  /** The last chunk arrived: handle `msg` as if the snapshot had arrived whole. `bytes` is its UTF-8 size. */
  | { status: 'complete'; msg: ServerSnapshotMessage; bytes: number }
  /** The server broke the protocol; the partial snapshot was dropped. */
  | { status: 'error'; error: SnapshotAssemblyError };

function failed(code: SnapshotAssemblyErrorCode, message: string, issues: MessageIssue[] = []): SnapshotStep {
  return { status: 'error', error: { code, message, issues } };
}

/** Validates the order of `snapshot-chunk` messages and parses the snapshot they carry. One per connection. */
export class SnapshotAssembler {
  private parts: string[] = [];
  private seq = 0;
  private count = 0;
  private bytes = 0;

  /** True while a chunked snapshot is partly received. */
  get pending(): boolean {
    return this.parts.length > 0;
  }

  /** Drops a partly received snapshot (e.g. when the connection closes). */
  reset(): void {
    this.parts = [];
    this.seq = 0;
    this.count = 0;
    this.bytes = 0;
  }

  /** Feeds the next parsed server message, in the order received. */
  push(msg: ServerMessage): SnapshotStep {
    if (msg.t === 'snapshot-chunk') return this.chunk(msg);
    if (!this.pending) return { status: 'pass', msg };
    const received = this.parts.length;
    const count = this.count;
    this.reset();
    return failed('interrupted', `a "${msg.t}" message arrived after chunk ${received} of ${count} of a snapshot`);
  }

  private chunk(c: ServerSnapshotChunk): SnapshotStep {
    const expected = this.parts.length;
    if (expected === 0) {
      if (c.index !== 0) return failed('unexpected-chunk', `a snapshot starts with chunk 0, not chunk ${c.index}`);
      if (!Number.isInteger(c.count) || c.count < 2 || c.count > MAX_SNAPSHOT_CHUNKS) {
        return failed('unexpected-chunk', `a chunked snapshot has 2 to ${MAX_SNAPSHOT_CHUNKS} chunks, not ${c.count}`);
      }
      this.seq = c.seq;
      this.count = c.count;
    } else if (c.index !== expected || c.seq !== this.seq || c.count !== this.count) {
      const want = `chunk ${expected} of ${this.count} at seq ${this.seq}`;
      this.reset();
      return failed('unexpected-chunk', `expected ${want}, got chunk ${c.index} of ${c.count} at seq ${c.seq}`);
    }
    this.bytes += utf8ByteLength(c.data);
    if (this.bytes > MAX_SNAPSHOT_BYTES) {
      this.reset();
      return failed('too-large', `the snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes`);
    }
    this.parts.push(c.data);
    if (this.parts.length < this.count) return { status: 'pending', received: this.parts.length, count: this.count };
    const text = this.parts.join('');
    const { seq, bytes } = this;
    this.reset();
    return finish(text, seq, bytes);
  }
}

function finish(text: string, seq: number, bytes: number): SnapshotStep {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return failed('invalid-json', 'the assembled snapshot is not valid JSON');
  }
  // In a single `snapshot` message the state sits one level below the message object.
  if (jsonDepth(value) > MAX_JSON_DEPTH - 1) return failed('too-deep', `the snapshot nests deeper than ${MAX_JSON_DEPTH - 1} levels`);
  const r = TreeStateSchema.safeParse(value);
  if (!r.success) return failed('invalid-snapshot', firstIssueText(r.error, 'invalid snapshot'), toIssues(r.error));
  return { status: 'complete', msg: { t: 'snapshot', seq, state: r.data }, bytes };
}
