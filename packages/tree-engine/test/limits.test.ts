/**
 * Abuse limits: the clock-skew bound on op HLCs, the per-connection token
 * buckets for ops and for rejected ops, and the per-actor cap on stored
 * rejection outcomes.
 */
import { describe, expect, it } from 'vitest';
import { parseHlc, type Op, type OpBody, type UserId } from '@ft/core';
import { MAX_CLOCK_SKEW_MS, SYNC_MAX_OPS_PER_MINUTE, SYNC_MAX_REJECTED_PER_MINUTE } from '@ft/api-contract';
import { MemoryTreeStore, TreeEngine, type CommitInput, type OutcomeRecord } from '../src/index';
import { CONTRIB, EDITOR, FakeClient, NOW, OWNER, TODAY, VIEWER, harness, initialTree, op, patchPerson, putPerson, uuidGen } from './helpers';

/** An op stamped at an exact wall time (the helpers' `op` already takes one; this names the intent). */
const at = (body: OpBody, actor: UserId, time: number): Op => op(body, actor, time);

/** A patch that always fails to apply (no such person): a rejection that gets stored. */
const doomed = (i: number): OpBody => patchPerson(`missing-${i}`, { sex: 'other' });

function online(h: ReturnType<typeof harness>, ...users: UserId[]): FakeClient[] {
  return users.map((u) => {
    const c = new FakeClient(h.engine, u);
    c.hello();
    c.take();
    return c;
  });
}

describe('clock skew', () => {
  it('refuses an op whose HLC is more than maxClockSkewMs ahead of the engine clock, and records the rejection', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const ahead = at(putPerson('p9'), OWNER, h.clock.now + MAX_CLOCK_SKEW_MS + 1);
    owner.ops(ahead);
    expect(owner.result(ahead.opId)).toEqual({ t: 'reject', opId: ahead.opId, code: 'clock-skew', message: expect.stringMatching(/ahead/) });
    expect(h.engine.seq).toBe(0);
    expect(h.engine.state.persons.p9).toBeUndefined();
    expect(h.store.outcomes.get(ahead.opId)).toMatchObject({ actor: OWNER, outcome: { kind: 'rejected', code: 'clock-skew' } });
    // A resend gets the same answer, even once the server clock has caught up.
    h.clock.now += 2 * MAX_CLOCK_SKEW_MS;
    owner.ops(ahead);
    expect(owner.result(ahead.opId)).toMatchObject({ t: 'reject', code: 'clock-skew' });
    expect(h.engine.seq).toBe(0);
  });

  it('accepts an op exactly at the bound and ops from clocks that are behind, however far', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    const edge = at(putPerson('p9'), OWNER, h.clock.now + MAX_CLOCK_SKEW_MS);
    const old = at(putPerson('p10'), OWNER, Date.UTC(2001, 0, 1));
    owner.ops(edge, old);
    expect(owner.result(edge.opId)).toMatchObject({ t: 'ack', seq: 1 });
    expect(owner.result(old.opId)).toMatchObject({ t: 'ack', seq: 2 });
  });

  it('defaults to ten minutes, takes a custom bound, and Infinity disables it', () => {
    expect(MAX_CLOCK_SKEW_MS).toBe(10 * 60_000);
    const strict = harness({ limits: { maxClockSkewMs: 1000 } });
    expect(strict.engine.submit(at(putPerson('p9'), OWNER, strict.clock.now + 1001))).toMatchObject({ kind: 'rejected', code: 'clock-skew' });
    expect(strict.engine.submit(at(putPerson('p9'), OWNER, strict.clock.now + 1000))).toMatchObject({ kind: 'applied' });
    const lax = harness({ limits: { maxClockSkewMs: Number.POSITIVE_INFINITY } });
    expect(lax.engine.submit(at(putPerson('p9'), OWNER, lax.clock.now + 365 * 86_400_000))).toMatchObject({ kind: 'applied' });
    expect(() => harness({ limits: { maxClockSkewMs: -1 } })).toThrow(RangeError);
  });

  it('applies to submit and to contributors (no suggestion is made from a skewed op)', () => {
    const h = harness();
    const [contrib] = online(h, CONTRIB) as [FakeClient];
    const ahead = at(putPerson('p9', { createdBy: CONTRIB }), CONTRIB, h.clock.now + MAX_CLOCK_SKEW_MS + 60_000);
    contrib.ops(ahead);
    expect(contrib.result(ahead.opId)).toMatchObject({ t: 'reject', code: 'clock-skew' });
    expect(Object.keys(h.engine.state.suggestions)).toEqual([]);
    expect(h.engine.submit(at(putPerson('p10'), OWNER, h.clock.now + MAX_CLOCK_SKEW_MS + 1))).toMatchObject({ kind: 'rejected', code: 'clock-skew' });
    expect(h.engine.seq).toBe(0);
  });

  it('keeps the engine clock within the bound: server ops and undos are stamped from it', () => {
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    owner.ops(at(putPerson('p9'), OWNER, h.clock.now + 10 * MAX_CLOCK_SKEW_MS));
    expect(h.engine.submitServerOp(putPerson('p10'), { actor: OWNER })).toMatchObject({ kind: 'applied', seq: 1 });
    const serverOp = h.store.log()[0];
    expect(serverOp && parseHlc(serverOp.hlc).time).toBe(h.clock.now);
    // An accepted op slightly ahead is followed (HLC order), never more than the bound.
    const near = at(patchPerson('p1', { sex: 'other' }), OWNER, h.clock.now + MAX_CLOCK_SKEW_MS);
    owner.ops(near);
    owner.undo(near.opId, uuidGen(0x77)());
    const undo = h.store.log()[2];
    expect(undo && parseHlc(undo.hlc).time).toBeLessThanOrEqual(h.clock.now + MAX_CLOCK_SKEW_MS);
  });
});

describe('per-connection rate limits', () => {
  it('closes a connection that sends more than maxOpsPerMinute ops, without processing the excess', () => {
    const h = harness({ limits: { maxOpsPerMinute: 5 } });
    const [owner] = online(h, OWNER) as [FakeClient];
    const ops = Array.from({ length: 7 }, (_, i) => op(putPerson(`r${i}`)));
    owner.ops(...ops);
    expect(h.engine.seq).toBe(5);
    expect(owner.take().filter((m) => m.t === 'error')).toEqual([{ t: 'error', code: 'rate-limited', message: expect.stringMatching(/5 ops per minute/) }]);
    expect(owner.closedByServer).toBe(true);
    expect(owner.conn.closed).toBe(true);
    expect(owner.result(ops[5]!.opId)).toBeUndefined();
    expect(h.store.outcomes.has(ops[5]!.opId)).toBe(false);
    expect(h.store.outcomes.has(ops[6]!.opId)).toBe(false);
  });

  it('refills the bucket over time and limits each connection separately', () => {
    const h = harness({ limits: { maxOpsPerMinute: 6 } });
    const [a, b] = online(h, OWNER, OWNER) as [FakeClient, FakeClient];
    a.ops(...Array.from({ length: 6 }, (_, i) => op(putPerson(`a${i}`))));
    expect(a.closedByServer).toBe(false);
    // b has its own bucket.
    b.ops(...Array.from({ length: 6 }, (_, i) => op(putPerson(`b${i}`))));
    expect(b.closedByServer).toBe(false);
    // 10 s later a has one op's worth of tokens back (6 per minute), not two.
    h.clock.now += 10_000;
    a.ops(op(putPerson('a6')));
    expect(a.closedByServer).toBe(false);
    a.ops(op(putPerson('a7')));
    expect(a.closedByServer).toBe(true);
    expect(h.engine.seq).toBe(13);
  });

  it('counts repeated hellos as ops (each can cost a full projection of the tree), not the first', () => {
    const h = harness({ limits: { maxOpsPerMinute: 3 } });
    const c = new FakeClient(h.engine, EDITOR);
    for (let i = 0; i < 4; i++) c.hello(null);
    expect(c.closedByServer).toBe(false);
    expect(c.take().filter((m) => m.t === 'snapshot')).toHaveLength(4);
    c.hello(null);
    expect(c.take()).toEqual([{ t: 'error', code: 'rate-limited', message: expect.stringMatching(/3 ops per minute/) }]);
    expect(c.closedByServer).toBe(true);
  });

  it('a reconnect does not refill the buckets: the next connection of the user starts where the closed one stopped', () => {
    const h = harness({ limits: { maxOpsPerMinute: 5 } });
    const [a] = online(h, OWNER) as [FakeClient];
    a.ops(...Array.from({ length: 7 }, (_, i) => op(putPerson(`r${i}`))));
    expect(a.closedByServer).toBe(true);
    expect(h.engine.seq).toBe(5);
    // Reconnecting at once gets nothing through (the reconnect's hello already finds the bucket empty).
    const b = new FakeClient(h.engine, OWNER);
    b.hello();
    const next = op(putPerson('r7'));
    b.ops(next);
    expect(b.result(next.opId)).toBeUndefined();
    expect(b.closedByServer).toBe(true);
    expect(h.engine.seq).toBe(5);
    // Once the bucket has refilled, a new connection works again.
    h.clock.now += 60_000;
    const [c] = online(h, OWNER) as [FakeClient];
    c.ops(next);
    expect(c.result(next.opId)).toMatchObject({ t: 'ack' });
    // Other users are not affected.
    const [e] = online(h, EDITOR) as [FakeClient];
    const theirs = op(putPerson('e1', { createdBy: EDITOR }), EDITOR);
    e.ops(theirs);
    expect(e.result(theirs.opId)).toMatchObject({ t: 'ack' });
  });

  it('a reconnect does not refill the rejection budget', () => {
    const h = harness({ limits: { maxRejectedPerMinute: 3 } });
    const [a] = online(h, OWNER) as [FakeClient];
    a.ops(...Array.from({ length: 4 }, (_, i) => op(doomed(i))));
    expect(a.closedByServer).toBe(true);
    const [b] = online(h, OWNER) as [FakeClient];
    const more = op(doomed(10));
    b.ops(more);
    expect(b.closedByServer).toBe(true);
    expect(h.store.outcomes.has(more.opId)).toBe(false);
  });

  it('a reconnect loop pays for its hellos (each can cost a full projection of the tree)', () => {
    const h = harness({ limits: { maxOpsPerMinute: 3 } });
    let refused = -1;
    for (let i = 0; i < 10 && refused < 0; i++) {
      const c = new FakeClient(h.engine, EDITOR);
      c.hello(null);
      if (c.take().some((m) => m.t === 'error' && m.code === 'rate-limited')) refused = i;
      c.conn.close();
    }
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThanOrEqual(4);
  });

  it('counts undo requests as ops', () => {
    const h = harness({ limits: { maxOpsPerMinute: 2 } });
    const [owner] = online(h, OWNER) as [FakeClient];
    const target = op(patchPerson('p1', { sex: 'other' }));
    owner.ops(target);
    owner.undo(target.opId, uuidGen(0x51)());
    expect(owner.closedByServer).toBe(false);
    owner.undo(target.opId, uuidGen(0x52)());
    expect(owner.take().at(-1)).toMatchObject({ t: 'error', code: 'rate-limited' });
    expect(owner.closedByServer).toBe(true);
  });

  it('closes a connection whose ops keep being rejected, storing at most maxRejectedPerMinute rejections', () => {
    const h = harness({ limits: { maxRejectedPerMinute: 3 } });
    const [editor] = online(h, EDITOR) as [FakeClient];
    const ops = Array.from({ length: 6 }, (_, i) => op(doomed(i), EDITOR));
    editor.ops(...ops);
    const rejected = [...h.store.outcomes.values()].filter((r) => r.outcome.kind === 'rejected');
    expect(rejected).toHaveLength(3);
    expect(editor.take().filter((m) => m.t === 'error')).toEqual([{ t: 'error', code: 'rate-limited', message: expect.stringMatching(/rejected/) }]);
    expect(editor.closedByServer).toBe(true);
  });

  it('does not count accepted ops or resends of stored rejections against the rejection budget', () => {
    const h = harness({ limits: { maxRejectedPerMinute: 2 } });
    const [editor] = online(h, EDITOR) as [FakeClient];
    const bad = [op(doomed(1), EDITOR), op(doomed(2), EDITOR)];
    editor.ops(...bad);
    // Resent (e.g. after a reconnect the client missed the replies): answered from the stored outcome.
    editor.ops(...bad, ...bad);
    editor.ops(op(putPerson('ok1', { createdBy: EDITOR }), EDITOR), op(putPerson('ok2', { createdBy: EDITOR }), EDITOR));
    expect(editor.closedByServer).toBe(false);
    expect(h.engine.seq).toBe(2);
    editor.ops(op(doomed(3), EDITOR));
    expect(editor.closedByServer).toBe(true);
  });

  it('does not limit submit (the host rate-limits its own calls) and gives a restored connection a fresh bucket', () => {
    const h = harness({ limits: { maxOpsPerMinute: 1, maxRejectedPerMinute: 1 } });
    for (let i = 0; i < 5; i++) h.engine.submit(op(doomed(i)));
    for (let i = 0; i < 5; i++) h.engine.submit(op(putPerson(`s${i}`)));
    expect(h.engine.seq).toBe(5);
    const [owner] = online(h, OWNER) as [FakeClient];
    owner.ops(op(putPerson('t1')));
    const restored = owner.rehydrate(h.engine);
    restored.ops(op(putPerson('t2')));
    expect(restored.closedByServer).toBe(false);
    expect(h.engine.seq).toBe(7);
  });

  it('defaults to the contract budgets and validates the limits', () => {
    expect(SYNC_MAX_OPS_PER_MINUTE).toBe(600);
    expect(SYNC_MAX_REJECTED_PER_MINUTE).toBe(60);
    const h = harness();
    const [owner] = online(h, OWNER) as [FakeClient];
    for (let i = 0; i < 3; i++) owner.ops(...Array.from({ length: 200 }, (_, j) => op(putPerson(`d${i}-${j}`))));
    expect(owner.closedByServer).toBe(false);
    owner.ops(...Array.from({ length: 200 }, (_, j) => op(putPerson(`e${j}`))));
    expect(owner.closedByServer).toBe(true);
    expect(h.engine.seq).toBe(SYNC_MAX_OPS_PER_MINUTE);
    expect(() => harness({ limits: { maxOpsPerMinute: Number.NaN } })).toThrow(RangeError);
    expect(() => harness({ limits: { maxRejectedPerMinute: -5 } })).toThrow(RangeError);
    const free = harness({ limits: { maxOpsPerMinute: Number.POSITIVE_INFINITY } });
    const [o2] = online(free, OWNER) as [FakeClient];
    for (let i = 0; i < 4; i++) o2.ops(...Array.from({ length: 200 }, (_, j) => op(putPerson(`f${i}-${j}`))));
    expect(o2.closedByServer).toBe(false);
  });
});

describe('stored rejections per actor', () => {
  const rejectionsOf = (outcomes: Map<string, OutcomeRecord>, actor: UserId): string[] =>
    [...outcomes].filter(([, r]) => r.actor === actor && r.outcome.kind === 'rejected').map(([id]) => id);

  it('keeps only the newest maxRejectionsPerActor rejections of each actor in the store', () => {
    const h = harness({ limits: { maxRejectionsPerActor: 3 } });
    const mine = Array.from({ length: 5 }, (_, i) => op(doomed(i), EDITOR));
    const theirs = Array.from({ length: 2 }, (_, i) => op(doomed(10 + i), VIEWER));
    for (const o of [...mine.slice(0, 2), ...theirs, ...mine.slice(2)]) h.engine.submit(o);
    const applied = op(putPerson('p9'));
    h.engine.submit(applied);
    expect(rejectionsOf(h.store.outcomes, EDITOR)).toEqual(mine.slice(2).map((o) => o.opId));
    expect(rejectionsOf(h.store.outcomes, VIEWER)).toEqual(theirs.map((o) => o.opId));
    expect(h.store.outcomes.get(applied.opId)).toMatchObject({ outcome: { kind: 'applied' } });
  });

  it('calls the store after each new rejection, and also bounds the outcomes the engine holds itself', () => {
    const calls: Array<[UserId, number]> = [];
    const kept: Array<[string, OutcomeRecord]> = [];
    const store = {
      commit: (_c: CommitInput) => {},
      recordOutcome: (opId: string, r: OutcomeRecord) => void kept.push([opId, r]),
      pruneRejections: (actor: UserId, keep: number) => void calls.push([actor, keep]),
    };
    // No loader: the engine's own map is the only copy of the outcomes.
    const engine = new TreeEngine({ state: initialTree(), seq: 0, headDay: TODAY, store, today: () => TODAY, now: () => NOW + 10_000_000, limits: { maxRejectionsPerActor: 2 } });
    const ops = Array.from({ length: 4 }, (_, i) => op(doomed(i), EDITOR));
    for (const o of ops) engine.submit(o);
    expect(calls).toEqual([
      [EDITOR, 2],
      [EDITOR, 2],
      [EDITOR, 2],
      [EDITOR, 2],
    ]);
    expect(engine.outcome(ops[0]!.opId)).toBeUndefined();
    expect(engine.outcome(ops[1]!.opId)).toBeUndefined();
    expect(engine.outcome(ops[3]!.opId)).toMatchObject({ kind: 'rejected' });
    // A pruned op sent again is decided afresh (here: still failing, and recorded again).
    expect(engine.submit(ops[0]!)).toMatchObject({ kind: 'rejected' });
    expect(kept.filter(([id]) => id === ops[0]!.opId)).toHaveLength(2);
  });

  it('rebuilds the per-actor order from the outcomes it is given', () => {
    const ids99 = uuidGen(0x99);
    const outcomes: Array<[string, OutcomeRecord]> = Array.from({ length: 3 }, (_, i) => [
      ids99(),
      { actor: EDITOR, outcome: { kind: 'rejected', code: 'not-found', message: `old ${i}` } },
    ]);
    const ids = outcomes.map(([id]) => id);
    const engine = new TreeEngine({ state: initialTree(), seq: 0, headDay: TODAY, outcomes, today: () => TODAY, now: () => NOW + 10_000_000, limits: { maxRejectionsPerActor: 3 } });
    engine.submit(op(doomed(1), EDITOR));
    expect(engine.outcome(ids[0]!)).toBeUndefined();
    expect(engine.outcome(ids[1]!)).toMatchObject({ kind: 'rejected' });
  });

  it('never prunes applied outcomes or server rejections, and MemoryTreeStore keeps the newest', () => {
    const store = new MemoryTreeStore(initialTree(), 0, TODAY);
    store.recordOutcome('s1', { actor: null, outcome: { kind: 'rejected', code: 'invalid', message: 'server op' } });
    store.recordOutcome('a1', { actor: EDITOR, outcome: { kind: 'rejected', code: 'not-found', message: '1' } });
    store.recordOutcome('a2', { actor: EDITOR, outcome: { kind: 'rejected', code: 'not-found', message: '2' } });
    store.recordOutcome('a3', { actor: EDITOR, outcome: { kind: 'rejected', code: 'not-found', message: '3' } });
    store.pruneRejections(EDITOR, 1);
    expect([...store.outcomes.keys()]).toEqual(['s1', 'a3']);
    store.pruneRejections(EDITOR, 0);
    expect([...store.outcomes.keys()]).toEqual(['s1']);
  });

  it('uses the default cap of 1000 and validates it', () => {
    const h = harness();
    const ops = Array.from({ length: 1005 }, (_, i) => op(doomed(i), EDITOR));
    for (const o of ops) h.engine.submit(o);
    expect(rejectionsOf(h.store.outcomes, EDITOR)).toHaveLength(1000);
    expect(h.store.outcomes.has(ops[4]!.opId)).toBe(false);
    expect(h.store.outcomes.has(ops[5]!.opId)).toBe(true);
    expect(() => harness({ limits: { maxRejectionsPerActor: 1.5 } })).toThrow(RangeError);
  });
});
