import { describe, expect, it } from 'vitest';
import { applyOps, emptyTree, formatHlc, type Op, type OpBody, type SeqOp } from '@ft/core';
import { MAX_MESSAGE_BYTES, PROTOCOL_VERSION, utf8ByteLength, type ClientMessage, type ServerMessage } from '@ft/api-contract';
import { ReferenceServer, type ReferenceServerOptions } from '../src/testing';
import {
  ADMIN,
  CONTRIB,
  EDITOR,
  NOW,
  OWNER,
  TODAY,
  TREE,
  VIEWER,
  batchOfSize,
  initialTree,
  link,
  patchPerson,
  projected,
  putName,
  putPerson,
  uuidGen,
} from './helpers';

const ids = uuidGen(0xabc);

function op(body: OpBody, actor = OWNER, time = NOW): Op {
  return { ...body, opId: ids(), actor, hlc: formatHlc({ time, counter: 0, node: 'n' }) } as Op;
}

interface Session {
  inbox: ServerMessage[];
  closed: () => boolean;
  send(msg: ClientMessage): void;
  raw(raw: string): void;
  hello(lastSeq?: number | null): void;
  ops(...ops: Op[]): void;
  take(): ServerMessage[];
}

function setup(opts: ReferenceServerOptions = {}): { server: ReferenceServer; connect: (user: string, tree?: string) => Session } {
  const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0xdef), ...opts });
  server.createTree(TREE, initialTree());
  const connect = (user: string, tree = TREE): Session => {
    const inbox: ServerMessage[] = [];
    let closedByServer = false;
    const conn = server.connect(tree, user, (m) => inbox.push(structuredClone(m)), () => (closedByServer = true));
    return {
      inbox,
      closed: () => closedByServer,
      send: (m) => conn.receive(m),
      raw: (r) => conn.receiveRaw(r),
      hello: (lastSeq = null) => conn.receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq, clientId: `c-${user}` }),
      ops: (...ops) => conn.receive({ t: 'ops', ops }),
      take: () => inbox.splice(0),
    };
  };
  return { server, connect };
}

describe('hello', () => {
  it('welcomes a member and sends a projected snapshot for lastSeq null', () => {
    const { server, connect } = setup();
    const s = connect(EDITOR);
    s.hello();
    expect(s.take()).toEqual([
      { t: 'welcome', seq: 0, role: 'editor', userId: EDITOR },
      { t: 'snapshot', seq: 0, state: projected(initialTree(), EDITOR) },
    ]);
    expect(server.stats.snapshots.hello).toBe(1);
  });

  it('sends nothing more when the client is up to date, and the missing ops otherwise', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    a.hello();
    a.ops(op(putPerson('p9')), op(putPerson('p10')));
    const b = connect(EDITOR);
    b.hello(2);
    expect(b.take()).toEqual([{ t: 'welcome', seq: 2, role: 'editor', userId: EDITOR }]);
    const c = connect(EDITOR);
    c.hello(1);
    const msgs = c.take();
    expect(msgs[1]).toMatchObject({ t: 'ops', ops: [{ seq: 2, type: 'entity.put', value: { id: 'p10' } }] });
    expect(server.stats.snapshots.hello).toBe(1);
  });

  it('falls back to a snapshot when the client is too far behind or ahead', () => {
    const { connect } = setup({ maxCatchUp: 1 });
    const a = connect(OWNER);
    a.hello();
    a.ops(op(putPerson('p9')), op(putPerson('p10')));
    const behind = connect(EDITOR);
    behind.hello(0);
    expect(behind.take()[1]).toMatchObject({ t: 'snapshot', seq: 2 });
    const ahead = connect(EDITOR);
    ahead.hello(7);
    expect(ahead.take()[1]).toMatchObject({ t: 'snapshot', seq: 2 });
  });

  it('refuses other protocols, unknown trees and non-members, and closes', () => {
    const { connect } = setup();
    const p = connect(OWNER);
    p.send({ t: 'hello', protocol: PROTOCOL_VERSION + 1, lastSeq: null, clientId: 'c' });
    expect(p.take()).toEqual([{ t: 'error', code: 'unsupported-protocol', message: expect.any(String) }]);
    expect(p.closed()).toBe(true);
    const t = connect(OWNER, 'nope');
    t.hello();
    expect(t.take()[0]).toMatchObject({ t: 'error', code: 'not-found' });
    const n = connect('u-stranger');
    n.hello();
    expect(n.take()[0]).toMatchObject({ t: 'error', code: 'forbidden' });
    expect(n.closed()).toBe(true);
    // A closed connection ignores further input.
    n.hello();
    expect(n.take()).toEqual([]);
  });

  it('requires hello before ops and answers ping', () => {
    const { connect } = setup();
    const s = connect(OWNER);
    s.send({ t: 'ping' });
    expect(s.take()).toEqual([{ t: 'pong' }]);
    s.ops(op(putPerson('p9')));
    expect(s.take()).toEqual([{ t: 'error', code: 'hello-required', message: expect.any(String) }]);
    expect(s.closed()).toBe(true);
  });
});

describe('op pipeline', () => {
  it('applies allowed ops, broadcasts them projected and acks the sender', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    const b = connect(EDITOR);
    a.hello();
    b.hello();
    a.take();
    b.take();
    const o = op(putPerson('p9'));
    a.ops(o);
    expect(a.take()).toEqual([
      { t: 'ops', ops: [{ ...o, seq: 1 }] },
      { t: 'ack', opId: o.opId, seq: 1 },
    ]);
    expect(b.take()).toEqual([{ t: 'ops', ops: [{ ...o, seq: 1 }] }]);
    expect(server.seq(TREE)).toBe(1);
    expect(server.log(TREE)[0]).toEqual({ ...o, seq: 1 });
  });

  it('is idempotent by opId', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    a.hello();
    a.take();
    const o = op(putPerson('p9'));
    a.ops(o);
    a.take();
    a.ops(o);
    expect(a.take()).toEqual([{ t: 'ack', opId: o.opId, seq: 1 }]);
    expect(server.seq(TREE)).toBe(1);
  });

  it('rejects ops that fail to apply with the OpError code, and remembers the answer', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    a.hello();
    a.take();
    const dup = op(putPerson('p1'));
    const missing = op(patchPerson('nobody', { sex: 'male' }));
    a.ops(dup, missing);
    expect(a.take()).toEqual([
      { t: 'reject', opId: dup.opId, code: 'already-exists', message: expect.any(String) },
      { t: 'reject', opId: missing.opId, code: 'not-found', message: expect.any(String) },
    ]);
    expect(server.outcome(TREE, dup.opId)).toMatchObject({ kind: 'rejected', code: 'already-exists' });
    expect(server.seq(TREE)).toBe(0);
  });

  it('rejects denied ops as forbidden', () => {
    const { connect } = setup();
    const v = connect(VIEWER);
    v.hello();
    v.take();
    const o = op(patchPerson('p1', { sex: 'other' }), VIEWER);
    v.ops(o);
    expect(v.take()).toEqual([{ t: 'reject', opId: o.opId, code: 'forbidden', message: expect.any(String) }]);
  });

  it('rejects ops whose actor is not the connected user', () => {
    const { connect } = setup();
    const e = connect(EDITOR);
    e.hello();
    e.take();
    const o = op(putPerson('p9'), OWNER);
    e.ops(o);
    expect(e.take()).toEqual([{ t: 'reject', opId: o.opId, code: 'forbidden', message: 'actor does not match the connected user' }]);
  });

  it('wraps a contributor edit into a suggestion authored by them', () => {
    const { server, connect } = setup();
    const c = connect(CONTRIB);
    const owner = connect(OWNER);
    c.hello();
    owner.hello();
    c.take();
    owner.take();
    const time = NOW + 5000;
    const o = op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB, time);
    c.ops(o);
    const entry = server.log(TREE)[0] as SeqOp & { suggestion: { id: string } };
    expect(entry).toMatchObject({
      type: 'suggestion.create',
      actor: CONTRIB,
      hlc: o.hlc,
      seq: 1,
      suggestion: { authorUserId: CONTRIB, ops: [putPerson('p9', { createdBy: CONTRIB })], status: 'pending', createdAt: time },
    });
    expect(entry.opId).not.toBe(o.opId);
    const msgs = c.take();
    expect(msgs).toEqual([
      { t: 'ops', ops: [expect.objectContaining({ type: 'suggestion.create', seq: 1 })] },
      { t: 'suggested', opId: o.opId, suggestionId: entry.suggestion.id },
    ]);
    expect(owner.take()[0]).toMatchObject({ t: 'ops' });
    expect(server.state(TREE).persons.p9).toBeUndefined();
    // Resending gets the same answer without a second suggestion.
    c.ops(o);
    expect(c.take()).toEqual([{ t: 'suggested', opId: o.opId, suggestionId: entry.suggestion.id }]);
    expect(server.seq(TREE)).toBe(1);
  });

  it('with rejectInapplicableSuggestions, rejects a contributor edit that does not apply now instead of queueing it', () => {
    const { server, connect } = setup({ rejectInapplicableSuggestions: true });
    const c = connect(CONTRIB);
    c.hello();
    c.take();
    const o = op(putPerson('p1', { createdBy: CONTRIB }), CONTRIB);
    c.ops(o);
    expect(c.take()).toEqual([{ t: 'reject', opId: o.opId, code: 'already-exists', message: expect.any(String) }]);
    expect(server.seq(TREE)).toBe(0);
  });

  it('queues contributor edits that build on their own pending suggestions, as the protocol says', () => {
    const { server, connect } = setup();
    const c = connect(CONTRIB);
    const owner = connect(OWNER);
    c.hello();
    owner.hello();
    c.take();
    owner.take();
    const person = op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB);
    const nameOf = op(putName('n9', 'p9', 'Nina'), CONTRIB);
    c.ops(person, nameOf);
    expect(c.take().filter((m) => m.t !== 'ops')).toEqual([
      { t: 'suggested', opId: person.opId, suggestionId: expect.any(String) },
      { t: 'suggested', opId: nameOf.opId, suggestionId: expect.any(String) },
    ]);
    const [first, second] = server.log(TREE).map((e) => (e as SeqOp & { suggestion: { id: string } }).suggestion.id);
    // Approved in order, both apply.
    owner.ops(op({ type: 'suggestion.decide', id: first as string, status: 'approved' }));
    owner.ops(op({ type: 'suggestion.decide', id: second as string, status: 'approved' }));
    expect(server.state(TREE).names.n9?.personId).toBe('p9');
  });

  it('never records an actor mismatch under the opId, so the real author can still send the op', () => {
    const { server, connect } = setup();
    const e = connect(EDITOR);
    const o = connect(OWNER);
    e.hello();
    o.hello();
    e.take();
    o.take();
    const mine = op(putPerson('p9'), OWNER);
    e.ops(mine); // someone else presents the owner's op first
    expect(e.take()).toEqual([{ t: 'reject', opId: mine.opId, code: 'forbidden', message: 'actor does not match the connected user' }]);
    expect(server.outcome(TREE, mine.opId)).toBeUndefined();
    o.ops(mine);
    expect(o.take()).toContainEqual({ t: 'ack', opId: mine.opId, seq: 1 });
  });

  it("refuses another member's opId as a conflict without revealing or changing its outcome", () => {
    const { server, connect } = setup();
    const e = connect(EDITOR);
    const o = connect(OWNER);
    e.hello();
    o.hello();
    e.take();
    o.take();
    const mine = op(putPerson('p9'), OWNER);
    o.ops(mine);
    const theirs = { ...op(putPerson('p10'), EDITOR), opId: mine.opId } as Op;
    e.take();
    e.ops(theirs);
    expect(e.take()).toEqual([{ t: 'reject', opId: mine.opId, code: 'conflict', message: expect.any(String) }]);
    expect(server.outcome(TREE, mine.opId)).toEqual({ kind: 'applied', seq: 1 });
    expect(server.seq(TREE)).toBe(1);
  });

  it("refuses an op reusing a server-made log entry's opId, keeping log opIds unique", () => {
    const { server, connect } = setup();
    const c = connect(CONTRIB);
    const o = connect(OWNER);
    c.hello();
    o.hello();
    c.ops(op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB));
    const wrapperId = (server.log(TREE)[0] as SeqOp).opId;
    o.take();
    o.ops({ ...op(putPerson('p10')), opId: wrapperId } as Op);
    expect(o.take()).toEqual([{ t: 'reject', opId: wrapperId, code: 'conflict', message: expect.any(String) }]);
    const ids = server.log(TREE).map((e) => e.opId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('accepts ops without a connection through submit()', () => {
    const { server, connect } = setup();
    const a = connect(EDITOR);
    a.hello();
    a.take();
    const o = op(putPerson('p9'));
    expect(server.submit(TREE, o)).toEqual({ kind: 'applied', seq: 1 });
    expect(a.take()).toEqual([{ t: 'ops', ops: [{ ...o, seq: 1 }] }]);
  });

  it('records unexpected exceptions instead of crashing', () => {
    const server = new ReferenceServer({ today: TODAY });
    server.createTree(TREE, initialTree());
    // A body core cannot even inspect (getter that throws) stands in for a core bug.
    const evil = op(putPerson('p9'));
    Object.defineProperty(evil, 'value', {
      enumerable: true,
      get() {
        throw new TypeError('boom');
      },
    });
    expect(server.submit(TREE, evil)).toMatchObject({ kind: 'rejected', code: 'invalid' });
    expect(server.internalErrors).toHaveLength(1);
  });
});

describe('projection per connection', () => {
  it('sends an empty batch under the same envelope to viewers who may not see an op', () => {
    const { connect } = setup();
    const owner = connect(OWNER);
    const c = connect(CONTRIB);
    owner.hello();
    c.hello();
    owner.take();
    c.take();
    const o = op({ type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'contact.email', value: 'x@example.com', sensitivity: 'normal' } });
    owner.ops(o);
    expect(c.take()).toEqual([{ t: 'ops', ops: [{ type: 'batch', ops: [], opId: o.opId, actor: OWNER, hlc: o.hlc, seq: 1 }] }]);
  });

  it('sends fresh snapshots when an op can change visibility', () => {
    const { server, connect } = setup();
    const owner = connect(OWNER);
    const e = connect(EDITOR);
    owner.hello();
    e.hello();
    owner.take();
    e.take();
    const o = op(patchPerson('p1', { privacy: { names: 'admins' } }));
    owner.ops(o);
    const msgs = e.take();
    expect(msgs).toEqual([{ t: 'snapshot', seq: 1, state: server.projectedState(TREE, EDITOR) }]);
    expect(msgs[0] && msgs[0].t === 'snapshot' && msgs[0].state.names.n1).toBeUndefined();
    expect(owner.take()).toEqual([
      { t: 'snapshot', seq: 1, state: server.projectedState(TREE, OWNER) },
      { t: 'ack', opId: o.opId, seq: 1 },
    ]);
    expect(server.stats.snapshots.visibility).toBe(2);
  });

  it('sends a non-editor a deleted record as a tombstone plus a forget instead of a snapshot', () => {
    const { server, connect } = setup();
    const owner = connect(OWNER);
    const c = connect(CONTRIB);
    owner.hello();
    c.hello();
    owner.take();
    c.take();
    owner.ops(op({ type: 'entity.delete', entity: 'name', id: 'n1' }));
    // Non-editors never keep tombstones: core's projection removes the record with entity.forget.
    expect(c.take()).toEqual([
      {
        t: 'ops',
        ops: [
          expect.objectContaining({
            type: 'batch',
            ops: [expect.objectContaining({ type: 'entity.delete', id: 'n1' }), { type: 'entity.forget', entity: 'name', id: 'n1' }],
            seq: 1,
          }),
        ],
      },
    ]);
    // Editors keep tombstones, so they get the op itself.
    expect(owner.take()[0]).toMatchObject({ t: 'ops', ops: [{ type: 'entity.delete', id: 'n1' }] });
    expect(server.stats.snapshots.fallback).toBe(0);
  });

  it('announces a suggestion un-redacted by a new record with a projected op, without a fallback snapshot', () => {
    // Formerly a core closure gap that fell back to a snapshot; test/server.fallback.test.ts
    // covers the fallback (and verifyProjection: false) with a simulated gap.
    const { server, connect } = setup();
    const owner = connect(OWNER);
    const c = connect(CONTRIB);
    owner.hello();
    c.hello();
    c.ops(op({ type: 'entity.patch', entity: 'name', id: 'n9', patch: { primary: true } }, CONTRIB));
    owner.take();
    owner.ops(op(putName('n9', 'p1', 'Nina')));
    const [msg] = owner.take();
    expect(msg).toMatchObject({ t: 'ops', ops: [{ type: 'batch', seq: 2 }] });
    expect(JSON.stringify(msg)).toContain('"governance.restore"');
    expect(server.stats.snapshots.fallback).toBe(0);
  });

  it('disconnects members who are removed', () => {
    const { connect } = setup();
    const owner = connect(OWNER);
    const e = connect(EDITOR);
    owner.hello();
    e.hello();
    owner.take();
    e.take();
    owner.ops(op({ type: 'member.remove', userId: EDITOR }));
    expect(e.take()).toEqual([{ t: 'error', code: 'forbidden', message: expect.any(String) }]);
    expect(e.closed()).toBe(true);
  });

  it('chunks long catch-ups', () => {
    const { connect } = setup();
    const owner = connect(OWNER);
    owner.hello();
    const bodies = Array.from({ length: 450 }, (_, i) => op(putPerson(`q${i}`)));
    owner.ops(...bodies.slice(0, 200));
    owner.ops(...bodies.slice(200, 400));
    owner.ops(...bodies.slice(400));
    const late = connect(ADMIN);
    late.hello(0);
    const sizes = late.take().filter((m) => m.t === 'ops').map((m) => (m.t === 'ops' ? m.ops.length : 0));
    expect(sizes).toEqual([200, 200, 50]);
  });
});

describe('message size', () => {
  const hlc = formatHlc({ time: NOW, counter: 0, node: 'n' });
  const opId = '0000abcd-0000-4000-8000-00000000ffff';

  it('rejects an op whose log entry could not be broadcast, before applying it', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    const b = connect(EDITOR);
    a.hello();
    b.hello();
    a.take();
    b.take();
    // Exactly fills a client `ops` message, so `"seq":1` no longer fits when the server sends it on.
    const body = batchOfSize(MAX_MESSAGE_BYTES - utf8ByteLength('{"t":"ops","ops":[]}'), (x) => utf8ByteLength(JSON.stringify({ ...x, opId, actor: OWNER, hlc })));
    const big = { ...body, opId, actor: OWNER, hlc } as Op;
    expect(() => a.ops(big)).not.toThrow();
    expect(a.take()).toEqual([{ t: 'reject', opId, code: 'invalid', message: expect.stringContaining('too large') }]);
    expect(b.take()).toEqual([]);
    expect(server.seq(TREE)).toBe(0);
    expect(server.internalErrors).toEqual([]);
  });

  it('also measures the suggestion a contributor edit is wrapped in', () => {
    const o = op({ type: 'entity.patch', entity: 'person', id: 'p1', patch: { sex: 'other' } }, CONTRIB);
    // Room for the op itself with its seq, but not for the suggestion.create wrapped around it.
    const echoBytes = utf8ByteLength(JSON.stringify({ t: 'ops', ops: [{ ...o, seq: 1 }] }));
    const { server, connect } = setup({ maxMessageBytes: echoBytes + 20 });
    const c = connect(CONTRIB);
    c.hello();
    c.take();
    c.ops(o);
    expect(c.take()).toEqual([{ t: 'reject', opId: o.opId, code: 'invalid', message: expect.stringContaining('too large') }]);
    expect(server.seq(TREE)).toBe(0);
  });

  it('sends a snapshot instead of a projected op that outgrows one message', () => {
    // p1's children c1..c3; c2's relationships are hidden from the contributor, so a reorder
    // reaches them as per-link siblingRank patches, which are larger than the reorder itself.
    const initial = applyOps(
      initialTree(),
      [
        putPerson('c1'),
        putPerson('c2', { privacy: { relationships: 'admins' } }),
        putPerson('c3'),
        { type: 'entity.put', entity: 'parentLink', value: link('l1', 'c1', 'p1') },
        { type: 'entity.put', entity: 'parentLink', value: link('l2', 'c2', 'p1') },
        { type: 'entity.put', entity: 'parentLink', value: link('l3', 'c3', 'p1') },
      ],
      { actor: OWNER, now: NOW },
    ).state;
    const reorder = op({ type: 'siblings.reorder', parentId: 'p1', childIds: ['c3', 'c2', 'c1'] });
    const entryBytes = utf8ByteLength(JSON.stringify({ t: 'ops', ops: [{ ...reorder, seq: 1 }] }));
    const server = new ReferenceServer({ today: TODAY, maxMessageBytes: entryBytes + 10 });
    server.createTree(TREE, initial);
    const inbox: ServerMessage[] = [];
    const ownerInbox: ServerMessage[] = [];
    const c = server.connect(TREE, CONTRIB, (m) => inbox.push(m));
    const o = server.connect(TREE, OWNER, (m) => ownerInbox.push(m));
    c.receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'c' });
    o.receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'o' });
    inbox.length = 0;
    ownerInbox.length = 0;
    expect(() => o.receive({ t: 'ops', ops: [reorder] })).not.toThrow();
    expect(inbox).toEqual([{ t: 'snapshot', seq: 1, state: server.projectedState(TREE, CONTRIB) }]);
    expect(ownerInbox[0]).toMatchObject({ t: 'ops', ops: [{ type: 'siblings.reorder', seq: 1 }] });
    expect(server.stats.snapshots.fallback).toBe(1);
  });
});

describe('raw frames', () => {
  it('rejects invalid ops by opId and still processes the valid ones', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    a.hello();
    a.take();
    const good = op(putPerson('p9'));
    const badId = ids();
    const bad = { type: 'entity.put', entity: 'person', value: { id: 'x' }, opId: badId, actor: OWNER, hlc: good.hlc };
    a.raw(JSON.stringify({ t: 'ops', ops: [bad, good] }));
    const msgs = a.take();
    expect(msgs).toContainEqual({ t: 'reject', opId: badId, code: 'invalid', message: expect.any(String) });
    expect(msgs).toContainEqual({ t: 'ack', opId: good.opId, seq: 1 });
    expect(server.seq(TREE)).toBe(1);
  });

  it('answers garbage with bad-message and oversized frames with too-large', () => {
    const { connect } = setup();
    const a = connect(OWNER);
    a.hello();
    a.take();
    a.raw('{not json');
    expect(a.take()).toEqual([{ t: 'error', code: 'bad-message', message: expect.any(String) }]);
    expect(a.closed()).toBe(false);
    a.raw(`"${'x'.repeat(1_000_001)}"`);
    expect(a.take()[0]).toMatchObject({ t: 'error', code: 'too-large' });
    expect(a.closed()).toBe(true);
  });

  it('processes valid raw messages', () => {
    const { connect } = setup();
    const a = connect(OWNER);
    a.raw(JSON.stringify({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: 'c' }));
    expect(a.take()[0]).toMatchObject({ t: 'welcome' });
  });
});

describe('tree management', () => {
  it('refuses duplicate trees and unknown ids', () => {
    const server = new ReferenceServer({ today: TODAY });
    server.createTree('a', emptyTree({ name: 'a' }, OWNER, NOW));
    expect(server.hasTree('a')).toBe(true);
    expect(() => server.createTree('a', emptyTree({ name: 'a' }, OWNER, NOW))).toThrow();
    expect(() => server.state('b')).toThrow();
  });

  it('counts live connections', () => {
    const { server, connect } = setup();
    const a = connect(OWNER);
    a.hello();
    expect(server.connections(TREE)).toBe(1);
    connect(VIEWER).hello();
    expect(server.connections(TREE)).toBe(2);
  });

  it('uses a default today when none is given', () => {
    const server = new ReferenceServer();
    server.createTree(TREE, initialTree());
    expect(server.projectedState(TREE, OWNER).persons.p1).toBeDefined();
  });
});
