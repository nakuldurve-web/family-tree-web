/**
 * Item 2: snapshots larger than one WebSocket message travel as consecutive
 * `snapshot-chunk` messages (protocol 2). encodeSnapshot builds the messages and
 * SnapshotAssembler validates their order and parses the result.
 */
import { describe, expect, it } from 'vitest';
import { emptyTree, type Note, type TreeState } from '@ft/core';
import {
  encodeMessage,
  encodeSnapshot,
  MAX_JSON_DEPTH,
  MAX_MESSAGE_BYTES,
  MAX_REPORTED_ISSUES,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_CHUNKS,
  MAX_STRING,
  parseServerMessage,
  ServerSnapshotChunkSchema,
  SnapshotAssembler,
  utf8ByteLength,
  type ServerMessage,
  type SnapshotStep,
} from '../src/index';
import { escapedLength, splitJsonText } from '../src/internal/chunk';
import { NOW, OP_ID, OWNER, sampleState, wire } from './fixtures';

type Chunk = Extract<ServerMessage, { t: 'snapshot-chunk' }>;

const note = (id: string, body: string): Note => ({ id, body, authorUserId: OWNER, createdAt: NOW });
const singleBytes = (seq: number, state: TreeState) => utf8ByteLength(JSON.stringify({ t: 'snapshot', seq, state }));

/** UTF-8 bytes that adding `n` to the (non-empty or empty) notes of a state adds to its JSON. */
function noteBytes(n: Note, first: boolean): number {
  return utf8ByteLength(JSON.stringify({ [n.id]: n })) - 2 + (first ? 0 : 1);
}

/** A state whose JSON is at least `bytes` long, padded with notes repeating `unit`. */
function bigState(bytes: number, unit = 'x'): TreeState {
  const s = emptyTree({ name: 'Big' }, OWNER, NOW);
  const body = unit.repeat(Math.floor(MAX_STRING / unit.length));
  let size = utf8ByteLength(JSON.stringify(s));
  for (let i = 0; size < bytes; i++) {
    const n = note(`n${i}`, body);
    size += noteBytes(n, i === 0);
    s.notes[n.id] = n;
  }
  return s;
}

/** A state whose single `snapshot` message (seq 1) is exactly `target` UTF-8 bytes. */
function stateWithSingleBytes(target: number): TreeState {
  const s = emptyTree({ name: 'Big' }, OWNER, NOW);
  const full = 'x'.repeat(MAX_STRING);
  let size = singleBytes(1, s);
  let i = 0;
  const padOverhead = noteBytes(note('pad', ''), false);
  while (target - size - padOverhead > MAX_STRING) {
    const n = note(`n${i}`, full);
    size += noteBytes(n, i === 0);
    s.notes[n.id] = n;
    i++;
  }
  s.notes.pad = note('pad', 'y'.repeat(target - size - padOverhead));
  expect(singleBytes(1, s)).toBe(target);
  return s;
}

function chunksOf(seq: number, state: TreeState): { chunks: Chunk[]; raws: string[] } {
  const r = encodeSnapshot(seq, state);
  if (!r.ok) throw new Error(r.message);
  return { chunks: r.messages.map((m) => m.msg as Chunk), raws: r.messages.map((m) => m.raw) };
}

function feed(asm: SnapshotAssembler, msgs: ServerMessage[]): SnapshotStep[] {
  return msgs.map((m) => asm.push(m));
}

const chunk = (index: number, count: number, data: string, seq = 5): Chunk => ({ t: 'snapshot-chunk', seq, index, count, data });

/** Characters of every escaping class: ASCII, quote and backslash, controls, 2/3-byte, U+2028, emoji (surrogate pairs). */
const MIXED = 'aZ"\\\n\t\u0001éअ€\u2028😀🇮🇳';

// ───────────── encoding ─────────────

describe('encodeSnapshot', () => {
  it('sends a snapshot that fits one message as a single snapshot message', () => {
    const state = sampleState();
    const r = encodeSnapshot(7, state);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.messages).toHaveLength(1);
    const only = r.messages[0]!;
    expect(only.msg).toEqual({ t: 'snapshot', seq: 7, state });
    const e = encodeMessage({ t: 'snapshot', seq: 7, state });
    expect(e.ok && only.raw === e.raw && only.bytes === e.bytes).toBe(true);
    expect(r.stateBytes).toBe(utf8ByteLength(JSON.stringify(state)));
  });

  it('uses the single message up to exactly MAX_MESSAGE_BYTES and chunks from one byte more', () => {
    const atLimit = encodeSnapshot(1, stateWithSingleBytes(MAX_MESSAGE_BYTES));
    expect(atLimit.ok && atLimit.messages.length === 1 && atLimit.messages[0]!.bytes === MAX_MESSAGE_BYTES).toBe(true);
    const over = encodeSnapshot(1, stateWithSingleBytes(MAX_MESSAGE_BYTES + 1));
    expect(over.ok).toBe(true);
    if (!over.ok) return;
    expect(over.messages.length).toBe(2);
    expect(over.messages.every((m) => m.msg.t === 'snapshot-chunk' && m.bytes <= MAX_MESSAGE_BYTES)).toBe(true);
  });

  it('splits a large snapshot into full chunks within MAX_MESSAGE_BYTES that reassemble to the state', () => {
    const state = bigState(3_500_000, MIXED);
    const r = encodeSnapshot(42, state);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const count = r.messages.length;
    expect(count).toBeGreaterThanOrEqual(4);
    const asm = new SnapshotAssembler();
    let last: SnapshotStep | undefined;
    r.messages.forEach(({ msg, raw, bytes }, index) => {
      expect(bytes).toBe(utf8ByteLength(raw));
      expect(bytes).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
      // Greedy: every chunk but the last is full to within one escaped code point and the index digits.
      if (index < count - 1) expect(bytes).toBeGreaterThan(MAX_MESSAGE_BYTES - 16);
      expect(raw).toBe(JSON.stringify(msg));
      const parsed = parseServerMessage(raw);
      expect(parsed.ok, parsed.ok ? '' : parsed.error.message).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.msg).toMatchObject({ t: 'snapshot-chunk', seq: 42, index, count });
      last = asm.push(parsed.msg);
      expect(last.status).toBe(index < count - 1 ? 'pending' : 'complete');
    });
    expect((r.messages.map((m) => m.msg) as Chunk[]).map((c) => c.data).join('')).toBe(JSON.stringify(state));
    expect(last).toEqual({ status: 'complete', msg: { t: 'snapshot', seq: 42, state: wire(state) }, bytes: r.stateBytes });
    expect(asm.pending).toBe(false);
  });

  it('never splits a surrogate pair, so every chunk survives UTF-8 encoding', () => {
    // Every other UTF-16 unit is a high surrogate: a split by units would land inside a pair about half the time.
    const { chunks, raws } = chunksOf(3, bigState(2_500_000, '😀a🇮🇳'));
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const enc = new TextEncoder();
    const dec = new TextDecoder('utf-8', { fatal: true });
    for (const [i, c] of chunks.entries()) {
      expect(/^[\uDC00-\uDFFF]/.test(c.data), `chunk ${i} starts with a low surrogate`).toBe(false);
      expect(/[\uD800-\uDBFF]$/.test(c.data), `chunk ${i} ends with a high surrogate`).toBe(false);
      expect(dec.decode(enc.encode(raws[i]!))).toBe(raws[i]);
    }
  });

  it(`stays within MAX_SNAPSHOT_CHUNKS for the most escape-heavy JSON (${MAX_SNAPSHOT_BYTES} bytes)`, () => {
    // Quotes in text become \" in the state JSON and \\\" in a chunk: two message bytes per text byte, the worst case.
    const { chunks } = chunksOf(1, bigState(3_000_000, '"\\'));
    const fullChunks = chunks.slice(0, -1);
    const minText = Math.min(...fullChunks.map((c) => utf8ByteLength(c.data)));
    expect(minText).toBeGreaterThan((MAX_MESSAGE_BYTES - 200) / 2);
    expect(Math.ceil(MAX_SNAPSHOT_BYTES / minText)).toBeLessThanOrEqual(MAX_SNAPSHOT_CHUNKS);
  });

  it('refuses a snapshot larger than MAX_SNAPSHOT_BYTES', () => {
    const state = bigState(MAX_SNAPSHOT_BYTES + 1);
    const r = encodeSnapshot(1, state);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.stateBytes).toBeGreaterThan(MAX_SNAPSHOT_BYTES);
    expect(r.message).toMatch(String(MAX_SNAPSHOT_BYTES));
  }, 30_000);
});

describe('splitJsonText (internal)', () => {
  const text = (MIXED + 'plain text ').repeat(6) + '\uD800 lone \uDC00';

  it('splits greedily into non-empty pieces within the budget, at code point boundaries', () => {
    for (let budget = 6; budget <= 48; budget++) {
      const pieces = splitJsonText(text, budget);
      expect(pieces.join(''), `budget ${budget}`).toBe(text);
      for (const [i, p] of pieces.entries()) {
        expect(p.length).toBeGreaterThan(0);
        // The escaped length is what the piece costs inside a JSON string, in UTF-8 bytes.
        expect(escapedLength(p)).toBe(utf8ByteLength(JSON.stringify(p)) - 2);
        expect(escapedLength(p), `budget ${budget} piece ${i}`).toBeLessThanOrEqual(budget);
        const next = pieces[i + 1];
        if (next !== undefined) {
          const cp = String.fromCodePoint(next.codePointAt(0)!);
          const nextUnit = /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(next) ? cp : next[0]!;
          expect(escapedLength(p + nextUnit), 'not maximal').toBeGreaterThan(budget);
          expect(/[\uD800-\uDBFF]$/.test(p) && /^[\uDC00-\uDFFF]/.test(next), 'split pair').toBe(false);
        }
      }
    }
  });

  it('refuses a budget smaller than the costliest code point', () => {
    expect(() => splitJsonText('abc', 5)).toThrow();
  });
});

// ───────────── the chunk message ─────────────

describe('snapshot-chunk messages', () => {
  const ok = chunk(0, 2, '{"persons":');

  it('parse when well formed', () => {
    expect(ServerSnapshotChunkSchema.parse(ok)).toEqual(ok);
    expect(parseServerMessage(JSON.stringify(ok))).toEqual({ ok: true, msg: ok });
    expect(parseServerMessage(JSON.stringify(chunk(MAX_SNAPSHOT_CHUNKS - 1, MAX_SNAPSHOT_CHUNKS, 'x'))).ok).toBe(true);
  });

  it('reject malformed chunks', () => {
    const bad: unknown[] = [
      chunk(0, 1, 'x'), // one chunk is a plain snapshot
      chunk(0, MAX_SNAPSHOT_CHUNKS + 1, 'x'),
      chunk(-1, 2, 'x'),
      chunk(0.5, 2, 'x'),
      chunk(0, 2, ''),
      chunk(0, 2, 'a\uD83D'), // a lone surrogate: the pair was split
      chunk(0, 2, '\uDE00b'),
      { ...ok, seq: -1 },
      { ...ok, extra: 1 },
      { t: 'snapshot-chunk', seq: 1, index: 0, count: 2 },
    ];
    for (const m of bad) expect(parseServerMessage(JSON.stringify(m)).ok, JSON.stringify(m)).toBe(false);
  });
});

// ───────────── assembling ─────────────

describe('SnapshotAssembler', () => {
  const state = sampleState();
  const text = JSON.stringify(state);
  const thirds = [text.slice(0, 100), text.slice(100, 2000), text.slice(2000)];
  const valid = thirds.map((d, i) => chunk(i, 3, d));

  it('passes other messages through and assembles chunks in order', () => {
    const asm = new SnapshotAssembler();
    const pong: ServerMessage = { t: 'pong' };
    const single: ServerMessage = { t: 'snapshot', seq: 1, state };
    expect(asm.push(pong)).toEqual({ status: 'pass', msg: pong });
    expect(asm.push(single)).toEqual({ status: 'pass', msg: single });
    expect(feed(asm, valid)).toEqual([
      { status: 'pending', received: 1, count: 3 },
      { status: 'pending', received: 2, count: 3 },
      { status: 'complete', msg: { t: 'snapshot', seq: 5, state: wire(state) }, bytes: utf8ByteLength(text) },
    ]);
    expect(asm.push(pong)).toEqual({ status: 'pass', msg: pong });
  });

  it('reports chunks out of order, from another snapshot, or interrupted, then starts afresh', () => {
    const cases: [string, ServerMessage[], string][] = [
      ['first chunk is not index 0', [valid[1]!], 'unexpected-chunk'],
      ['skipped index', [valid[0]!, valid[2]!], 'unexpected-chunk'],
      ['repeated index', [valid[0]!, valid[0]!], 'unexpected-chunk'],
      ['other seq', [valid[0]!, { ...valid[1]!, seq: 6 }], 'unexpected-chunk'],
      ['other count', [valid[0]!, { ...valid[1]!, count: 4 }], 'unexpected-chunk'],
      ['message between chunks', [valid[0]!, { t: 'pong' }], 'interrupted'],
      ['snapshot between chunks', [valid[0]!, valid[1]!, { t: 'snapshot', seq: 5, state }], 'interrupted'],
      ['ack between chunks', [valid[0]!, { t: 'ack', opId: OP_ID, seq: 5 }], 'interrupted'],
    ];
    for (const [what, msgs, code] of cases) {
      const asm = new SnapshotAssembler();
      const steps = feed(asm, msgs);
      const lastStep = steps[steps.length - 1]!;
      expect(lastStep.status, what).toBe('error');
      if (lastStep.status === 'error') {
        expect(lastStep.error.code, what).toBe(code);
        expect(lastStep.error.message.length).toBeGreaterThan(0);
      }
      expect(asm.pending, what).toBe(false);
      // A protocol error does not poison the assembler: the next snapshot is accepted.
      expect(feed(asm, valid)[2]?.status, what).toBe('complete');
    }
  });

  it('reports text that is not a valid snapshot', () => {
    const deep = '['.repeat(MAX_JSON_DEPTH) + ']'.repeat(MAX_JSON_DEPTH);
    const cases: [string, string, string][] = [
      ['not JSON', text.slice(0, -1), 'invalid-json'],
      ['too deep', deep, 'too-deep'],
      ['not a tree state', JSON.stringify({ ...state, persons: { x: { id: 'y' } } }), 'invalid-snapshot'],
    ];
    for (const [what, t, code] of cases) {
      const asm = new SnapshotAssembler();
      const steps = feed(asm, [chunk(0, 2, t.slice(0, 10)), chunk(1, 2, t.slice(10))]);
      const end = steps[1]!;
      expect(end.status, what).toBe('error');
      if (end.status === 'error') {
        expect(end.error.code, what).toBe(code);
        expect(end.error.issues.length).toBeLessThanOrEqual(MAX_REPORTED_ISSUES);
      }
    }
    const asm = new SnapshotAssembler();
    const end = feed(asm, [chunk(0, 2, text.slice(0, 10)), chunk(1, 2, JSON.stringify({ ...state, persons: { x: { id: 'y' } } }).slice(10))])[1]!;
    if (end.status === 'error') expect(end.error.issues[0]?.path[0]).toBe('persons');
  });

  it(`stops as soon as the text exceeds MAX_SNAPSHOT_BYTES`, () => {
    const asm = new SnapshotAssembler();
    const data = 'x'.repeat(MAX_MESSAGE_BYTES - 100);
    const needed = Math.floor(MAX_SNAPSHOT_BYTES / data.length) + 1;
    let step: SnapshotStep = { status: 'pass', msg: { t: 'pong' } };
    let i = 0;
    for (; i < needed; i++) {
      step = asm.push(chunk(i, MAX_SNAPSHOT_CHUNKS, data));
      if (step.status !== 'pending') break;
    }
    expect(i).toBe(needed - 1);
    expect(step.status).toBe('error');
    if (step.status === 'error') expect(step.error.code).toBe('too-large');
    expect(asm.pending).toBe(false);
  });

  it('reset drops a partial snapshot', () => {
    const asm = new SnapshotAssembler();
    asm.push(valid[0]!);
    expect(asm.pending).toBe(true);
    asm.reset();
    expect(asm.pending).toBe(false);
    expect(asm.push({ t: 'pong' }).status).toBe('pass');
    expect(asm.push(valid[1]!).status).toBe('error');
  });
});
