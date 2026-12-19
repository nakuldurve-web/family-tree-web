/**
 * Item 3: server-side undo. A client names the op to undo and a fresh id for the
 * undo; the server replays the inverse it stored. Replies reuse ack/reject.
 * Also covers the protocol version that ships it.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ClientMessageSchema,
  ClientUndoSchema,
  OP_REJECT_CODES,
  parseClientMessage,
  parseServerMessage,
  PROTOCOL_VERSION,
  type ClientMessage,
  type OpRejectCode,
} from '../src/index';
import { OP_ID } from './fixtures';

const uuid = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
const client = (v: unknown) => parseClientMessage(JSON.stringify(v));
const server = (v: unknown) => parseServerMessage(JSON.stringify(v));

describe('protocol version', () => {
  it('is 2: protocol 1 peers understand neither chunked snapshots, undo, nor the narrower id rule', () => {
    expect(PROTOCOL_VERSION).toBe(2);
  });
});

describe('undo message', () => {
  const undo = { t: 'undo', opId: OP_ID, undoOpId: uuid(7) } as const;

  it('parses', () => {
    expect(client(undo)).toEqual({ ok: true, msg: undo });
    expect(ClientUndoSchema.parse(undo)).toEqual(undo);
    expectTypeOf<Extract<ClientMessage, { t: 'undo' }>>().toEqualTypeOf<{ t: 'undo'; opId: string; undoOpId: string }>();
  });

  it('rejects a reused id, non-UUIDs, missing fields, extra keys and client-supplied inverses', () => {
    const bad: unknown[] = [
      { ...undo, undoOpId: OP_ID },
      { ...undo, opId: 'op-1' },
      { ...undo, undoOpId: 'x' },
      { t: 'undo', opId: OP_ID },
      { t: 'undo', undoOpId: uuid(7) },
      { ...undo, inverse: [{ type: 'member.remove', userId: 'u-1' }] },
      { ...undo, ops: [] },
    ];
    for (const m of bad) {
      expect(client(m).ok, JSON.stringify(m)).toBe(false);
      expect(ClientMessageSchema.safeParse(m).success, JSON.stringify(m)).toBe(false);
    }
    const r = client({ ...undo, undoOpId: OP_ID });
    if (!r.ok) expect(r.error.message).toMatch(/undoOpId/);
  });

  it('is client-only', () => {
    expect(server(undo).ok).toBe(false);
  });
});

describe('undo replies', () => {
  it('reuse ack and reject keyed by undoOpId, with undo-conflict and not-found', () => {
    expect(OP_REJECT_CODES).toContain('undo-conflict');
    expect(OP_REJECT_CODES).toContain('not-found');
    expectTypeOf<'undo-conflict'>().toExtend<OpRejectCode>();
    expect(server({ t: 'ack', opId: uuid(7), seq: 12 }).ok).toBe(true);
    for (const code of ['undo-conflict', 'not-found', 'forbidden', 'conflict']) {
      expect(server({ t: 'reject', opId: uuid(7), code, message: 'cannot undo' }).ok, code).toBe(true);
    }
  });
});
