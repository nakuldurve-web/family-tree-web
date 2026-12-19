import { describe, expect, it } from 'vitest';
import { applyOp, emptyTree, projectOp, projectState, type OpBody, type OpErrorCode, type TreeState } from '@ft/core';
import {
  ClientMessageSchema,
  clipText,
  encodeMessage,
  exceedsBytes,
  jsonDepth,
  MAX_JSON_DEPTH,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_TEXT,
  MAX_OP_DEPTH,
  MAX_OPS_PER_MESSAGE,
  MAX_PATH_SEGMENT,
  MAX_REPORTED_ISSUES,
  OP_REJECT_CODES,
  OpSchema,
  SeqOpSchema,
  parseClientMessage,
  parseServerMessage,
  PROTOCOL_VERSION,
  ServerMessageSchema,
  utf8ByteLength,
  WS_ERROR_CODES,
  type ClientMessage,
  type ServerMessage,
} from '../src/index';
import { allBodies, clientBodies, NOW, OP_ID, opOf, OWNER, person, sampleState, seqOpOf, union } from './fixtures';

const body: OpBody = { type: 'member.remove', userId: 'u-1' };
const hello: ClientMessage = { t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'device-1' };

function client(v: unknown) {
  return parseClientMessage(JSON.stringify(v));
}
function server(v: unknown) {
  return parseServerMessage(JSON.stringify(v));
}
function uuid(i: number): string {
  return `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
}

describe('client messages', () => {
  it('parse hello, ops and ping', () => {
    expect(client(hello)).toEqual({ ok: true, msg: hello });
    expect(client({ ...hello, lastSeq: 1234 }).ok).toBe(true);
    expect(client({ t: 'ping' })).toEqual({ ok: true, msg: { t: 'ping' } });
    const ops = { t: 'ops', ops: clientBodies().map((b, i) => opOf(b, { opId: uuid(i) })) };
    const r = client(ops);
    expect(r.ok).toBe(true);
    if (r.ok && r.msg.t === 'ops') expect(r.msg.ops).toHaveLength(clientBodies().length);
  });

  it('accept any positive protocol number so the server can answer unsupported-protocol', () => {
    expect(client({ ...hello, protocol: 99 }).ok).toBe(true);
    for (const protocol of [0, -1, 1.5, '1']) expect(client({ ...hello, protocol }).ok).toBe(false);
  });

  it('reject bad hello fields and unknown keys', () => {
    expect(client({ ...hello, lastSeq: -1 }).ok).toBe(false);
    expect(client({ ...hello, lastSeq: undefined }).ok).toBe(false);
    expect(client({ ...hello, clientId: 'bad id' }).ok).toBe(false);
    expect(client({ ...hello, token: 'x' }).ok).toBe(false);
    expect(client({ t: 'ping', at: NOW }).ok).toBe(false);
    expect(client({ t: 'subscribe' }).ok).toBe(false);
    expect(client({}).ok).toBe(false);
    expect(client([hello]).ok).toBe(false);
    expect(client(null).ok).toBe(false);
  });

  it(`take 1–${MAX_OPS_PER_MESSAGE} ops`, () => {
    const ops = (n: number) => ({ t: 'ops', ops: Array.from({ length: n }, (_, i) => opOf(body, { opId: uuid(i) })) });
    expect(client(ops(0)).ok).toBe(false);
    expect(client(ops(1)).ok).toBe(true);
    expect(client(ops(MAX_OPS_PER_MESSAGE)).ok).toBe(true);
    const r = client(ops(MAX_OPS_PER_MESSAGE + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid-message');
  });

  it('reject server-only fields on client ops', () => {
    expect(client({ t: 'ops', ops: [seqOpOf(body)] }).ok).toBe(false);
  });

  it('report which ops failed, by index and opId', () => {
    const msg = {
      t: 'ops',
      ops: [
        opOf(body, { opId: uuid(1) }),
        opOf({ type: 'member.remove', userId: 'bad id' }, { opId: uuid(2) }),
        opOf(body, { opId: uuid(3) }),
        { ...opOf(body), opId: 'not-a-uuid', hlc: 'x' },
        { type: 'nope' },
      ],
    };
    const r = client(msg);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('invalid-message');
    expect(r.error.rejectedOps?.map((o) => o.index)).toEqual([1, 3, 4]);
    expect(r.error.rejectedOps?.[0]).toMatchObject({ index: 1, opId: uuid(2) });
    expect(r.error.rejectedOps?.[0]?.message).toMatch(/^userId: /);
    expect(r.error.rejectedOps?.[1]?.opId).toBe('not-a-uuid');
    expect(r.error.rejectedOps?.[2]?.opId).toBeUndefined();
    expect(r.error.message).toMatch(/^ops\.1\.userId: /);
  });
});

describe('server messages', () => {
  const state = sampleState();
  const valid: ServerMessage[] = [
    { t: 'welcome', seq: 0, role: 'owner', userId: OWNER },
    { t: 'welcome', seq: 10, role: 'viewer', personId: 'p1', userId: 'u-1' },
    { t: 'snapshot', seq: 0, state: emptyTree({ name: 'T' }, OWNER, NOW) },
    { t: 'snapshot', seq: 7, state },
    { t: 'snapshot-chunk', seq: 7, index: 0, count: 2, data: '{"persons":{' },
    { t: 'ops', ops: allBodies().map((b, i) => seqOpOf(b, i + 1)) },
    { t: 'ack', opId: OP_ID, seq: 1 },
    { t: 'suggested', opId: OP_ID, suggestionId: 's1' },
    ...OP_REJECT_CODES.map((code) => ({ t: 'reject' as const, opId: OP_ID, code, message: 'nope' })),
    ...WS_ERROR_CODES.map((code) => ({ t: 'error' as const, code, message: 'bad' })),
    { t: 'pong' },
  ];

  it('reject an unknown key on every server and client message type', () => {
    const clientValid: ClientMessage[] = [hello, { t: 'ops', ops: [opOf(body)] }, { t: 'undo', opId: OP_ID, undoOpId: uuid(9) }, { t: 'ping' }];
    for (const m of valid) expect(server({ ...m, extra: 1 }).ok, m.t).toBe(false);
    for (const m of clientValid) expect(client({ ...m, extra: 1 }).ok, m.t).toBe(false);
    expect(new Set(valid.map((m) => m.t)).size).toBe(9);
  });

  it.each(valid.map((m) => [m.t, m] as const))('parse %s', (_t, msg) => {
    const r = server(msg);
    expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
    if (r.ok) expect(r.msg).toEqual(JSON.parse(JSON.stringify(msg)));
  });

  it('accept every core OpErrorCode as a reject code', () => {
    const core: OpErrorCode[] = ['not-found', 'deleted', 'already-exists', 'invalid', 'cycle', 'too-many-birth-parents', 'duplicate-link', 'self-link', 'forbidden', 'conflict'];
    for (const code of core) expect(server({ t: 'reject', opId: OP_ID, code, message: '' }).ok).toBe(true);
  });

  it('reject bad server messages', () => {
    const bad: unknown[] = [
      { t: 'welcome', seq: -1, role: 'owner', userId: OWNER },
      { t: 'welcome', seq: 0, role: 'god', userId: OWNER },
      { t: 'welcome', seq: 0, role: 'owner' },
      { t: 'snapshot', seq: 0, state: { ...state, persons: { x: { id: 'y' } } } },
      { t: 'snapshot', seq: 0 },
      { t: 'ops', ops: [opOf(body)] },
      { t: 'ops', ops: [] },
      { t: 'ack', opId: OP_ID, seq: 0 },
      { t: 'ack', opId: 'x', seq: 1 },
      { t: 'suggested', opId: OP_ID },
      { t: 'reject', opId: OP_ID, code: 'teapot', message: '' },
      { t: 'reject', opId: OP_ID, code: 'invalid', message: 'x'.repeat(1001) },
      { t: 'error', code: 'not-found' },
      { t: 'error', code: 'oops', message: '' },
      { t: 'pong', seq: 1 },
      { t: 'hello', protocol: 1, lastSeq: null, clientId: 'c' },
    ];
    for (const m of bad) expect(server(m).ok, JSON.stringify(m).slice(0, 120)).toBe(false);
  });

  it('use the same discriminant for both directions', () => {
    expect(ClientMessageSchema.safeParse({ t: 'pong' }).success).toBe(false);
    expect(ServerMessageSchema.safeParse({ t: 'ping' }).success).toBe(false);
  });
});

describe('parse errors', () => {
  it('flag invalid JSON', () => {
    for (const raw of ['', '{', 'hello', '{"t":"ping",}', "{'t':'ping'}"]) {
      const r = parseClientMessage(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('invalid-json');
    }
  });

  it('flag non-string input defensively', () => {
    const r = parseClientMessage(42 as unknown as string);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid-message');
  });

  it('enforce MAX_MESSAGE_BYTES in UTF-8 bytes, not characters', () => {
    const pad = (s: string) => JSON.stringify({ t: 'error', code: 'internal', message: s });
    const overhead = pad('').length;
    const atLimit = pad('x'.repeat(MAX_MESSAGE_BYTES - overhead));
    expect(utf8ByteLength(atLimit)).toBe(MAX_MESSAGE_BYTES);
    // The message field is too long for the schema, but the size check passes first.
    const r1 = parseServerMessage(atLimit);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error.code).toBe('invalid-message');
    const r2 = parseServerMessage(atLimit + ' ');
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.code).toBe('too-large');
    // 400k three-byte characters: 400k UTF-16 units but 1.2 MB.
    const euros = pad('€'.repeat(400_000));
    expect(euros.length).toBeLessThan(MAX_MESSAGE_BYTES);
    const r3 = parseServerMessage(euros);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.error.code).toBe('too-large');
  });

  it(`reject JSON nested deeper than ${MAX_JSON_DEPTH}`, () => {
    const deep = '['.repeat(MAX_JSON_DEPTH + 1) + ']'.repeat(MAX_JSON_DEPTH + 1);
    const r = parseClientMessage(deep);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('too-deep');
    const ok = '['.repeat(MAX_JSON_DEPTH) + ']'.repeat(MAX_JSON_DEPTH);
    const r2 = parseClientMessage(ok);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.code).toBe('invalid-message');
    const hostile = '['.repeat(200_000) + ']'.repeat(200_000);
    const r3 = parseClientMessage(hostile);
    expect(r3.ok).toBe(false);
  });

  it(`cap reported issues at ${MAX_REPORTED_ISSUES}`, () => {
    const ops = Array.from({ length: 50 }, () => ({ ...opOf(body), opId: 'bad' }));
    const r = client({ t: 'ops', ops });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.issues).toHaveLength(MAX_REPORTED_ISSUES);
    expect(r.error.rejectedOps).toHaveLength(50);
  });

  it('keep error texts short enough to relay in reject and error frames', () => {
    // Zod echoes unknown key names and invalid enum values into its messages; a 50 KB key must not come back verbatim.
    const longKey = 'k'.repeat(50_000);
    const enumValue = 'x'.repeat(50_000);
    const msgs: unknown[] = [
      { t: 'ops', ops: [{ ...opOf(body), [longKey]: 1 }] },
      { t: 'ops', ops: [opOf({ type: 'claim.decide', id: 'c', status: enumValue as never })] },
      { t: 'ops', ops: [opOf({ type: 'entity.put', entity: 'union', value: { ...union, order: { [`bad ${longKey}`]: 1 } } })] },
    ];
    for (const m of msgs) {
      const r = client(m);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error.message.length).toBeLessThanOrEqual(MAX_MESSAGE_TEXT);
      for (const i of r.error.issues) {
        expect(i.message.length).toBeLessThanOrEqual(MAX_MESSAGE_TEXT);
        for (const seg of i.path) if (typeof seg === 'string') expect(seg.length).toBeLessThanOrEqual(MAX_PATH_SEGMENT);
      }
      const rejected = r.error.rejectedOps?.[0];
      expect(rejected).toBeDefined();
      expect(rejected!.message.length).toBeLessThanOrEqual(MAX_MESSAGE_TEXT);
      // What a server builds from the parse error must itself be a valid server message.
      expect(server({ t: 'reject', opId: OP_ID, code: 'invalid', message: rejected!.message }).ok).toBe(true);
      expect(server({ t: 'error', code: 'bad-message', message: r.error.message }).ok).toBe(true);
    }
  });

  it('never throw on arbitrary input', () => {
    for (const raw of ['null', 'true', '1e999', '"str"', '[]', '{"t":null}', '{"__proto__":{"t":"ping"}}', '\u0000', '{"t":"ops","ops":[null]}']) {
      expect(() => parseClientMessage(raw)).not.toThrow();
      expect(() => parseServerMessage(raw)).not.toThrow();
      expect(parseClientMessage(raw).ok).toBe(false);
    }
  });
});

describe('helpers', () => {
  it('utf8ByteLength matches TextEncoder, including lone surrogates', () => {
    const enc = new TextEncoder();
    for (const s of ['', 'abc', 'é', '€', '😀', 'नमस्ते', 'a\uD800b', '\uDC00', '\uD83D', 'x😀y€z']) {
      expect(utf8ByteLength(s), JSON.stringify(s)).toBe(enc.encode(s).length);
    }
  });

  it('exceedsBytes agrees with utf8ByteLength at the boundary', () => {
    expect(exceedsBytes('€€', 6)).toBe(false);
    expect(exceedsBytes('€€', 5)).toBe(true);
    expect(exceedsBytes('aaaa', 3)).toBe(true);
    expect(exceedsBytes('a', 3)).toBe(false);
  });

  it('clipText shortens with an ellipsis and keeps surrogate pairs whole', () => {
    expect(clipText('hello', 5)).toBe('hello');
    expect(clipText('hello!', 5)).toBe('hell…');
    expect(clipText('ab😀cd', 4)).toBe('ab…'); // would otherwise end in half of 😀
    expect(clipText('abc😀d', 5)).toBe('abc…');
    expect(clipText('abcd', 1)).toBe('…');
    expect(clipText('abcd', 0)).toBe('');
  });

  it('jsonDepth counts nested containers', () => {
    expect(jsonDepth(1)).toBe(0);
    expect(jsonDepth({})).toBe(1);
    expect(jsonDepth({ a: [1, { b: [] }] })).toBe(4);
    expect(jsonDepth([[], [[[]]]])).toBe(4);
  });

  it('encodeMessage serialises and enforces the size limit', () => {
    const r = encodeMessage({ t: 'ping' });
    expect(r).toEqual({ ok: true, raw: '{"t":"ping"}', bytes: 12 });
    const big = encodeMessage({ t: 'error', code: 'internal', message: '€'.repeat(400_000) });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.bytes).toBeGreaterThan(MAX_MESSAGE_BYTES);
  });

  it('encode → parse round-trips', () => {
    const msg: ServerMessage = { t: 'ops', ops: [seqOpOf(body, 5)] };
    const e = encodeMessage(msg);
    expect(e.ok).toBe(true);
    if (e.ok) expect(parseServerMessage(e.raw)).toEqual({ ok: true, msg });
  });
});

describe('deep nesting across the protocol', () => {
  const wrap = (leaf: OpBody, n: number): OpBody => {
    let b = leaf;
    for (let i = 0; i < n; i++) b = { type: 'batch', ops: [b] };
    return b;
  };

  it(`a client op may nest ${MAX_OP_DEPTH} batches (as on its own) and stays within MAX_JSON_DEPTH`, () => {
    const leaf: OpBody = { type: 'entity.put', entity: 'union', value: union };
    const deepest = client({ t: 'ops', ops: [opOf(wrap(leaf, MAX_OP_DEPTH))] });
    expect(deepest.ok, deepest.ok ? '' : deepest.error.message).toBe(true);
    const tooDeep = client({ t: 'ops', ops: [opOf(wrap(leaf, MAX_OP_DEPTH + 1))] });
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) expect(tooDeep.error.code).toBe('invalid-message');
  });

  it('MAX_JSON_DEPTH admits the deepest structure the op schemas allow', () => {
    // governance.restore → suggestions[] → suggestion → ops[] costs four JSON levels per op level (batch costs two),
    // and person.unmerge → restore → person[] → person → privacy → { only } → [] adds six more at the bottom.
    const chain = (levels: number): OpBody => {
      let b: OpBody = { type: 'person.unmerge', keepId: 'a', mergeId: 'b', restore: { person: [person] } };
      for (let i = 0; i < levels; i++) {
        b = { type: 'governance.restore', suggestions: [{ id: `s${i}`, authorUserId: 'u-2', status: 'pending', createdAt: NOW, ops: [b] }] };
      }
      return b;
    };
    const op = opOf(chain(MAX_OP_DEPTH));
    expect(OpSchema.safeParse(op).success).toBe(true);
    const r = client({ t: 'ops', ops: [op] });
    expect(r.ok, r.ok ? '' : `${r.error.code}: ${r.error.message}`).toBe(true);
    // In a snapshot, Suggestion.ops is itself one op level.
    const snap = sampleState();
    snap.suggestions = { s: { id: 's', authorUserId: 'u-2', status: 'pending', createdAt: NOW, ops: [chain(MAX_OP_DEPTH - 1)] } };
    const r2 = server({ t: 'snapshot', seq: 1, state: snap });
    expect(r2.ok, r2.ok ? '' : `${r2.error.code}: ${r2.error.message}`).toBe(true);
  });

  it('an op is valid inside an ops message exactly when it is valid on its own', () => {
    const leaf: OpBody = { type: 'member.remove', userId: 'u-1' };
    for (const n of [0, 1, MAX_OP_DEPTH - 1, MAX_OP_DEPTH, MAX_OP_DEPTH + 1]) {
      const op = opOf(wrap(leaf, n));
      expect(client({ t: 'ops', ops: [op] }).ok, `client depth ${n}`).toBe(OpSchema.safeParse(op).success);
      const seqOp = seqOpOf(wrap(leaf, n), 3);
      expect(server({ t: 'ops', ops: [seqOp] }).ok, `server depth ${n}`).toBe(SeqOpSchema.safeParse(seqOp).success);
    }
  });

  it('the broadcast of the deepest suggestion core accepts still parses on clients', () => {
    const TODAY = { year: 2026, month: 12, day: 19 };
    const leaf: OpBody = { type: 'entity.put', entity: 'person', value: { id: 'x', sex: 'unknown', living: 'living', createdBy: 'u-2', createdAt: NOW } };
    let found = false;
    for (let n = 20; n >= 0 && !found; n--) {
      let s: TreeState = emptyTree({ name: 'T' }, OWNER, NOW, 'Owner');
      s = applyOp(s, { type: 'member.put', member: { userId: 'u-2', role: 'contributor', joinedAt: NOW } }, { actor: OWNER, now: NOW }).state;
      const create: OpBody = { type: 'suggestion.create', suggestion: { id: 's1', authorUserId: 'u-2', status: 'pending', createdAt: NOW, ops: [wrap(leaf, n)] } };
      const approve: OpBody = { type: 'suggestion.decide', id: 's1', status: 'approved' };
      let after: TreeState;
      try {
        s = applyOp(s, create, { actor: 'u-2', now: NOW }).state;
        after = applyOp(s, approve, { actor: OWNER, now: NOW + 1 }).state;
      } catch {
        continue; // deeper than core allows
      }
      found = true;
      expect(n).toBeGreaterThanOrEqual(10);
      expect(client({ t: 'ops', ops: [opOf(create)] }).ok).toBe(true);
      for (const viewer of [OWNER, 'u-2']) {
        const projected = projectOp(approve, after, viewer, TODAY);
        expect(projected).not.toBeNull();
        const e = encodeMessage({ t: 'ops', ops: [seqOpOf(projected!, 2)] });
        expect(e.ok).toBe(true);
        if (e.ok) {
          const r = parseServerMessage(e.raw);
          expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
        }
        const snap = encodeMessage({ t: 'snapshot', seq: 2, state: projectState(after, viewer, TODAY) });
        expect(snap.ok && parseServerMessage(snap.raw).ok).toBe(true);
      }
    }
    expect(found).toBe(true);
  });
});
