/**
 * Abuse limits the server enforces on the sync socket: the 'clock-skew' reject
 * code (an op stamped too far ahead of the server clock), the 'rate-limited'
 * connection error, and the default budgets clients can pace themselves by.
 * All additions are backward compatible: every message that parsed before still parses.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_CLOCK_SKEW_MS,
  OP_REJECT_CODES,
  SYNC_CLOSE_CODES,
  SYNC_MAX_OPS_PER_MINUTE,
  SYNC_MAX_REJECTED_PER_MINUTE,
  WS_ERROR_CODES,
  parseServerMessage,
  type OpRejectCode,
} from '../src/index';

const OP_ID = '0000abcd-0000-4000-8000-000000000001';

/** The reject codes protocol 2 shipped with; they must all stay valid. */
const PROTOCOL_2_REJECT_CODES: OpRejectCode[] = [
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
  'limit-exceeded',
  'rate-limited',
  'undo-conflict',
];

describe('clock skew', () => {
  it("adds the reject code 'clock-skew' and keeps every earlier code", () => {
    expect(OP_REJECT_CODES).toContain('clock-skew');
    for (const code of PROTOCOL_2_REJECT_CODES) expect(OP_REJECT_CODES).toContain(code);
    expect(OP_REJECT_CODES.slice(0, PROTOCOL_2_REJECT_CODES.length)).toEqual(PROTOCOL_2_REJECT_CODES);
  });

  it('parses a clock-skew reject', () => {
    const r = parseServerMessage(JSON.stringify({ t: 'reject', opId: OP_ID, code: 'clock-skew', message: 'op clock is 2 h ahead of the server' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.msg).toMatchObject({ t: 'reject', code: 'clock-skew' });
  });

  it('allows ten minutes of skew by default', () => {
    expect(MAX_CLOCK_SKEW_MS).toBe(600_000);
  });
});

describe('rate limits', () => {
  it("has the connection error 'rate-limited', closed with 4429", () => {
    expect(WS_ERROR_CODES).toContain('rate-limited');
    expect(SYNC_CLOSE_CODES['rate-limited']).toBe(4429);
    expect(parseServerMessage(JSON.stringify({ t: 'error', code: 'rate-limited', message: 'slow down' })).ok).toBe(true);
  });

  it('publishes the default per-connection budgets', () => {
    expect(SYNC_MAX_OPS_PER_MINUTE).toBe(600);
    expect(SYNC_MAX_REJECTED_PER_MINUTE).toBe(60);
    expect(SYNC_MAX_REJECTED_PER_MINUTE).toBeLessThan(SYNC_MAX_OPS_PER_MINUTE);
  });
});
