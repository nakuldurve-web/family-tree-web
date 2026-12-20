import { describe, expect, it } from 'vitest';
import { applyOps, formatHlc, projectState, type Op, type OpBody, type SeqOp } from '@ft/core';
import { PROTOCOL_VERSION, utf8ByteLength } from '@ft/api-contract';
import { TreeEngine, MemoryTreeStore, type CommitInput } from '../src/index';
import {
  ADMIN,
  CONTRIB,
  EDITOR,
  FakeClient,
  NOW,
  OWNER,
  TODAY,
  VIEWER,
  converged,
  harness,
  initialTree,
  op,
  patchPerson,
  putName,
  putPerson,
  uuidGen,
} from './helpers';

describe('hello and catch-up', () => {
  it('welcomes a member with a projected snapshot for lastSeq null', () => {
    const { engine } = harness();
    const c = new FakeClient(engine, EDITOR);
    c.hello();
    expect(c.take()).toEqual([
      { t: 'welcome', seq: 0, role: 'editor', userId: EDITOR },
      { t: 'snapshot', seq: 0, state: projectState(initialTree(), EDITOR, TODAY) },
    ]);
    expect(engine.stats.snapshots.hello).toBe(1);
    expect(c.lastMeta).toMatchObject({ userId: EDITOR, protocol: PROTOCOL_VERSION, sentSeq: 0, clientId: `c-${EDITOR}`, day: '2026-12-19' });
  });

  it('sends nothing more to an up-to-date client and the missing ops (projected) to one behind', () => {
    const { engine } = harness();
    const o = new FakeClient(engine, OWNER);
    o.hello();
    o.ops(op(putPerson('p9')), op(putPerson('p10')));
    const upToDate = new FakeClient(engine, EDITOR);
    upToDate.hello(2);
    expect(upToDate.take()).toEqual([{ t: 'welcome', seq: 2, role: 'editor', userId: EDITOR }]);
    const behind = new FakeClient(engine, EDITOR);
    behind.hello(1);
    expect(behind.take()[1]).toMatchObject({ t: 'ops', ops: [{ seq: 2, type: 'entity.put', value: { id: 'p10' } }] });
    expect(engine.stats.snapshots.hello).toBe(1);
    expect(engine.stats.snapshots['catch-up']).toBe(0);
  });

  it('answers lastSeq ahead of the log or too far behind with a snapshot', () => {
    const { engine } = harness({ limits: { maxCatchUp: 1 } });
    const o = new FakeClient(engine, OWNER);
    o.hello();
    o.ops(op(putPerson('p9')), op(putPerson('p10')));
    const behind = new FakeClient(engine, EDITOR);
    behind.hello(0);
    expect(behind.take()[1]).toMatchObject({ t: 'snapshot', seq: 2 });
    const ahead = new FakeClient(engine, EDITOR);
    ahead.hello(7);
    expect(ahead.take()[1]).toMatchObject({ t: 'snapshot', seq: 2 });
    expect(engine.stats.snapshots['catch-up']).toBe(2);
  });

  it('catches up from log entries the engine no longer holds by asking the loader', () => {
    const { engine, store } = harness({ limits: { historyWindow: 2, maxCatchUp: 2 } });
    const o = new FakeClient(engine, OWNER);
    const e = new FakeClient(engine, EDITOR);
    o.hello();
    e.hello();
    for (let i = 0; i < 6; i++) {
      if (i === 3) e.conn.close();
      o.ops(op(putPerson(`q${i}`)));
    }
    expect(e.seq).toBe(3);
    // Rebuilt from the store with only the head state and no history in memory.
    const rebuilt = new TreeEngine({ state: store.state(), seq: store.seq, loader: store, store, today: () => TODAY, headDay: TODAY, limits: { maxCatchUp: 3 } });
    const again = new FakeClient(rebuilt, EDITOR, undefined, e);
    again.hello(3);
    expect(again.take().map((m) => m.t)).toEqual(['welcome', 'ops']);
    expect(converged(rebuilt, again)).toBe(true);
    expect(again.problems).toEqual([]);
    const far = new FakeClient(rebuilt, EDITOR);
    far.hello(1);
    expect(far.take()[1]).toMatchObject({ t: 'snapshot', seq: 6 });
  });

  it('reads at most the commits a catch-up needs from the loader, never the whole log for a client far behind', () => {
    const initial = initialTree();
    const store = new MemoryTreeStore(initial, 0, TODAY);
    const asked: number[] = [];
    const loader = {
      outcome: (opId: string) => store.outcome(opId),
      commits: (afterSeq: number, toSeq: number) => {
        const r = store.commits(afterSeq, toSeq);
        asked.push(r?.length ?? 0);
        return r;
      },
    };
    const engine = new TreeEngine({ state: initial, seq: 0, headDay: TODAY, store, loader, today: () => TODAY, newId: uuidGen(0x77), limits: { historyWindow: 2, maxCatchUp: 3 } });
    const early = new FakeClient(engine, EDITOR);
    const late = new FakeClient(engine, EDITOR);
    early.hello();
    late.hello();
    for (let i = 0; i < 60; i++) {
      if (i === 1) early.conn.close();
      if (i === 57) late.conn.close();
      engine.submit(op(putPerson(`q${i}`)));
    }
    expect([early.seq, late.seq]).toEqual([1, 57]);
    asked.length = 0;
    // 59 commits behind (maxCatchUp 3): a snapshot. Before the fix, hello asked the loader for
    // commits 1..58 (the whole log outside memory) only to read the day of commit 1.
    const far = new FakeClient(engine, EDITOR, undefined, early);
    far.hello();
    expect(far.take()[1]).toMatchObject({ t: 'snapshot', seq: 60 });
    expect(asked).toEqual([]);
    // 3 behind: caught up with ops, reading only commits it needs (58; 59 and 60 are in memory).
    const near = new FakeClient(engine, EDITOR, undefined, late);
    near.hello();
    expect(near.take().map((m) => m.t)).toEqual(['welcome', 'ops']);
    expect(converged(engine, near)).toBe(true);
    expect(asked.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2);
  });

  it('refuses other protocols and non-members, and closes', () => {
    const { engine } = harness();
    const p = new FakeClient(engine, OWNER);
    p.send({ t: 'hello', protocol: PROTOCOL_VERSION + 1, lastSeq: null, clientId: 'c' });
    expect(p.take()).toEqual([{ t: 'error', code: 'unsupported-protocol', message: expect.any(String) }]);
    expect(p.closedByServer).toBe(true);
    const n = new FakeClient(engine, 'u-stranger');
    n.hello();
    expect(n.take()[0]).toMatchObject({ t: 'error', code: 'forbidden' });
    expect(n.closedByServer).toBe(true);
    n.hello();
    expect(n.take()).toEqual([]);
  });

  it('requires hello before ops and undo, and answers ping', () => {
    const { engine } = harness();
    const s = new FakeClient(engine, OWNER);
    s.send({ t: 'ping' });
    expect(s.take()).toEqual([{ t: 'pong' }]);
    s.undo(uuidGen(1)(), uuidGen(2)());
    expect(s.take()).toEqual([{ t: 'error', code: 'hello-required', message: expect.any(String) }]);
    expect(s.closedByServer).toBe(true);
  });

  it('answers garbage with bad-message and keeps the connection, but closes on oversized frames', () => {
    const { engine } = harness();
    const a = new FakeClient(engine, OWNER);
    a.hello();
    a.take();
    a.conn.receiveRaw('{not json');
    expect(a.take()).toEqual([{ t: 'error', code: 'bad-message', message: expect.any(String) }]);
    expect(a.closedByServer).toBe(false);
    a.conn.receiveRaw(`"${'x'.repeat(1_000_001)}"`);
    expect(a.take()[0]).toMatchObject({ t: 'error', code: 'too-large' });
    expect(a.closedByServer).toBe(true);
  });
});

describe('op pipeline', () => {
  it('applies allowed ops, broadcasts them projected and acks the sender after its own copy', () => {
    const { engine } = harness();
    const a = new FakeClient(engine, OWNER);
    const b = new FakeClient(engine, EDITOR);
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
    expect(engine.seq).toBe(1);
    expect(engine.outcome(o.opId)).toEqual({ kind: 'applied', seq: 1 });
  });

  it('is idempotent by opId and keeps an outcome for its author only', () => {
    const { engine } = harness();
    const a = new FakeClient(engine, OWNER);
    const e = new FakeClient(engine, EDITOR);
    a.hello();
    e.hello();
    const o = op(putPerson('p9'));
    a.ops(o);
    a.take();
    a.ops(o);
    expect(a.take()).toEqual([{ t: 'ack', opId: o.opId, seq: 1 }]);
    e.take();
    e.ops({ ...op(putPerson('p10'), EDITOR), opId: o.opId } as Op);
    expect(e.take()).toEqual([{ t: 'reject', opId: o.opId, code: 'conflict', message: expect.any(String) }]);
    // An actor mismatch is about the sender and is never recorded.
    const theirs = op(putPerson('p11'), OWNER);
    e.ops(theirs);
    expect(e.take()).toEqual([{ t: 'reject', opId: theirs.opId, code: 'forbidden', message: 'actor does not match the connected user' }]);
    expect(engine.outcome(theirs.opId)).toBeUndefined();
    expect(engine.seq).toBe(1);
  });

  it('rejects ops that fail to apply with the OpError code and denied ops as forbidden', () => {
    const { engine, store } = harness();
    const a = new FakeClient(engine, OWNER);
    const v = new FakeClient(engine, VIEWER);
    a.hello();
    v.hello();
    a.take();
    v.take();
    const dup = op(putPerson('p1'));
    a.ops(dup);
    expect(a.take()).toEqual([{ t: 'reject', opId: dup.opId, code: 'already-exists', message: expect.any(String) }]);
    const denied = op(patchPerson('p1', { sex: 'other' }), VIEWER);
    v.ops(denied);
    expect(v.take()).toEqual([{ t: 'reject', opId: denied.opId, code: 'forbidden', message: expect.any(String) }]);
    expect(store.outcomes.get(dup.opId)).toEqual({ actor: OWNER, outcome: { kind: 'rejected', code: 'already-exists', message: expect.any(String) } });
    expect(engine.seq).toBe(0);
  });

  it('refuses an op whose clock is beyond any storable time, so one member cannot push every later timestamp past it', () => {
    const { engine } = harness();
    const a = new FakeClient(engine, OWNER);
    a.hello();
    a.take();
    // A put stores no time of its own, so it applied; then the server's undo (which ticks after the
    // head entry) and every client that observed the entry stamped deletes with an unstorable time.
    // The clock-skew bound refuses it first (a far smaller window than the storable range).
    const far = { ...op(putPerson('p9')), hlc: formatHlc({ time: 9_000_000_000_000_000, counter: 0, node: 'evil' }) } as Op;
    a.ops(far);
    expect(a.take()).toEqual([{ t: 'reject', opId: far.opId, code: 'clock-skew', message: expect.stringMatching(/ahead/) }]);
    expect(engine.seq).toBe(0);
    const ok = op(putPerson('p9'));
    a.ops(ok);
    expect(engine.undo({ opId: ok.opId, undoOpId: '0000000e-0000-4000-8000-000000000001', requester: OWNER })).toEqual({ kind: 'applied', seq: 2 });
    // With the skew bound disabled, core still refuses a time beyond what a Date can hold.
    const lax = harness({ limits: { maxClockSkewMs: Number.POSITIVE_INFINITY } });
    const far2 = { ...op(putPerson('p9')), hlc: formatHlc({ time: 9_000_000_000_000_000, counter: 0, node: 'evil' }) } as Op;
    expect(lax.engine.submit(far2)).toEqual({ kind: 'rejected', code: 'invalid', message: expect.stringMatching(/time/) });
    expect(lax.engine.seq).toBe(0);
  });

  it('rejects projection-only bodies from clients by opId, at any depth, and still processes the rest', () => {
    const { engine } = harness();
    const a = new FakeClient(engine, OWNER);
    a.hello();
    a.take();
    const forget = op({ type: 'batch', ops: [{ type: 'entity.forget', entity: 'name', id: 'n1' }] });
    const good = op(putPerson('p9'));
    a.conn.receiveRaw(JSON.stringify({ t: 'ops', ops: [forget, good] }));
    const msgs = a.take();
    expect(msgs).toContainEqual({ t: 'reject', opId: forget.opId, code: 'invalid', message: expect.any(String) });
    expect(msgs).toContainEqual({ t: 'ack', opId: good.opId, seq: 1 });
    // submit() (no wire) still refuses it through authorize.
    expect(engine.submit(op({ type: 'entity.forget', entity: 'name', id: 'n1' }))).toMatchObject({ kind: 'rejected', code: 'forbidden' });
  });

  it("wraps a contributor's edit in a suggestion authored by them, logged under a server-made opId", () => {
    const { engine, store } = harness();
    const c = new FakeClient(engine, CONTRIB);
    c.hello();
    c.take();
    // Core requires a new person's createdBy to be the op's actor.
    const o = op(putPerson('p9', { createdBy: CONTRIB }), CONTRIB, NOW + 5000);
    c.ops(o);
    const entry = store.log()[0] as SeqOp & { suggestion: { id: string } };
    expect(entry).toMatchObject({
      type: 'suggestion.create',
      actor: CONTRIB,
      hlc: o.hlc,
      seq: 1,
      suggestion: { authorUserId: CONTRIB, ops: [putPerson('p9', { createdBy: CONTRIB })], status: 'pending', createdAt: NOW + 5000 },
    });
    expect(entry.opId).not.toBe(o.opId);
    expect(c.take()).toEqual([
      { t: 'ops', ops: [expect.objectContaining({ type: 'suggestion.create', seq: 1 })] },
      { t: 'suggested', opId: o.opId, suggestionId: entry.suggestion.id },
    ]);
    c.ops(o);
    expect(c.take()).toEqual([{ t: 'suggested', opId: o.opId, suggestionId: entry.suggestion.id }]);
    // Nobody may reuse the wrapper's opId, not even its actor.
    c.ops({ ...op(putPerson('p10', { createdBy: CONTRIB }), CONTRIB), opId: entry.opId } as Op);
    expect(c.take()).toEqual([{ t: 'reject', opId: entry.opId, code: 'conflict', message: expect.any(String) }]);
    expect(engine.outcome(entry.opId)).toBeUndefined();
  });

  it('rejects an op whose log entry could not be broadcast, before applying it', () => {
    const { engine } = harness({ limits: { maxMessageBytes: 400 } });
    const a = new FakeClient(engine, OWNER);
    a.hello();
    a.take();
    const big = op(putName('n9', 'p1', 'x'.repeat(400)));
    a.ops(big);
    expect(a.take()).toEqual([{ t: 'reject', opId: big.opId, code: 'invalid', message: expect.stringContaining('too large') }]);
    expect(engine.seq).toBe(0);
  });

  it('records unexpected exceptions instead of crashing', () => {
    const errors: unknown[] = [];
    const { engine } = harness({ hooks: { onInternalError: (e) => errors.push(e) } });
    const evil = op(putPerson('p9'));
    Object.defineProperty(evil, 'value', {
      enumerable: true,
      get() {
        throw new TypeError('boom');
      },
    });
    expect(engine.submit(evil)).toMatchObject({ kind: 'rejected', code: 'invalid' });
    expect(engine.internalErrors).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('keeps its state and records nothing when the store fails, and tells the connection to retry', () => {
    const store = new MemoryTreeStore(initialTree());
    let fail = true;
    const engine = new TreeEngine({
      state: initialTree(),
      seq: 0,
      today: () => TODAY,
      store: {
        commit: (c: CommitInput) => {
          if (fail) throw new Error('disk full');
          store.commit(c);
        },
        recordOutcome: (id, r) => store.recordOutcome(id, r),
      },
    });
    const a = new FakeClient(engine, OWNER);
    a.hello();
    a.take();
    const o = op(putPerson('p9'));
    a.ops(o);
    expect(a.take()).toEqual([{ t: 'error', code: 'internal', message: expect.any(String) }]);
    expect(a.closedByServer).toBe(true);
    expect(engine.seq).toBe(0);
    expect(engine.state.persons.p9).toBeUndefined();
    expect(engine.outcome(o.opId)).toBeUndefined();
    fail = false;
    const b = new FakeClient(engine, OWNER);
    b.hello(0);
    b.ops(o);
    expect(b.result(o.opId)).toEqual({ t: 'ack', opId: o.opId, seq: 1 });
  });
});

describe('projection per connection', () => {
  it('sends an empty batch under the same envelope to viewers who may not see an op', () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const c = new FakeClient(engine, CONTRIB);
    owner.hello();
    c.hello();
    owner.take();
    c.take();
    const o = op({ type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'contact.email', value: 'x@example.com', sensitivity: 'normal' } });
    owner.ops(o);
    expect(c.take()).toEqual([{ t: 'ops', ops: [{ type: 'batch', ops: [], opId: o.opId, actor: OWNER, hlc: o.hlc, seq: 1 }] }]);
  });

  it('sends fresh snapshots when an op can change visibility', () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const e = new FakeClient(engine, EDITOR);
    owner.hello();
    e.hello();
    owner.take();
    e.take();
    const o = op(patchPerson('p1', { privacy: { names: 'admins' } }));
    owner.ops(o);
    expect(e.take()).toEqual([{ t: 'snapshot', seq: 1, state: engine.projectedState(EDITOR) }]);
    expect(owner.take()).toEqual([
      { t: 'snapshot', seq: 1, state: engine.projectedState(OWNER) },
      { t: 'ack', opId: o.opId, seq: 1 },
    ]);
    expect(engine.stats.snapshots.visibility).toBe(2);
  });

  it("sends a non-editor a deleted name as a tombstone followed by a forget (core's closure), not a snapshot", () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const c = new FakeClient(engine, CONTRIB);
    owner.hello();
    c.hello();
    owner.take();
    c.take();
    owner.ops(op({ type: 'entity.delete', entity: 'name', id: 'n1' }));
    expect(c.take()).toEqual([{ t: 'ops', ops: [expect.objectContaining({ type: 'batch', seq: 1 })] }]);
    expect(c.state?.names.n1).toBeUndefined();
    expect(converged(engine, c)).toBe(true);
    expect(converged(engine, owner)).toBe(true);
    expect(engine.stats.snapshots.mismatch).toBe(0);
  });

  it('announces a place that becomes visible through an event (projectOp gets the state before)', () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const c = new FakeClient(engine, CONTRIB);
    owner.hello();
    c.hello();
    owner.ops(op({ type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'Pune' } }));
    owner.ops(op({ type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'p1', type: 'residence', placeId: 'pl1' } }));
    expect(converged(engine, c)).toBe(true);
    expect(c.problems).toEqual([]);
    expect(engine.stats.snapshots.mismatch + engine.stats.snapshots['apply-failed']).toBe(0);
  });

  it('announces a suggestion un-redacted by a new record with projected ops, not a snapshot', () => {
    // Formerly a core closure gap (the shadow check fell back to a snapshot): a suggestion whose op
    // targets a record that does not exist yet is redacted (hiddenOps) for reviewers; creating the
    // record un-redacts it, and projectOp now re-sends the suggestion. test/fallback.test.ts covers
    // the fallback itself.
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const contrib = new FakeClient(engine, CONTRIB);
    owner.hello();
    contrib.hello();
    contrib.ops(op({ type: 'entity.patch', entity: 'name', id: 'n4', patch: { primary: true } }, CONTRIB));
    expect(owner.state && Object.values(owner.state.suggestions)[0]).toMatchObject({ ops: [], hiddenOps: 1 });
    owner.take();
    owner.ops(op(putName('n4', 'p1', 'Mira')));
    const [msg] = owner.take();
    expect(msg).toMatchObject({ t: 'ops', ops: [{ type: 'batch', seq: 2 }] });
    expect(JSON.stringify(msg)).toContain('"governance.restore"');
    expect(engine.stats.snapshots.mismatch + engine.stats.snapshots['apply-failed']).toBe(0);
    expect(converged(engine, owner) && converged(engine, contrib)).toBe(true);
    expect(owner.problems).toEqual([]);
  });

  it('disconnects members who are removed', () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    const e = new FakeClient(engine, EDITOR);
    owner.hello();
    e.hello();
    owner.take();
    e.take();
    owner.ops(op({ type: 'member.remove', userId: EDITOR }));
    expect(e.take()).toEqual([{ t: 'error', code: 'forbidden', message: expect.any(String) }]);
    expect(e.closedByServer).toBe(true);
  });

  it('chunks long catch-ups', () => {
    const { engine } = harness();
    const owner = new FakeClient(engine, OWNER);
    owner.hello();
    const bodies = Array.from({ length: 450 }, (_, i) => op(putPerson(`q${i}`)));
    owner.ops(...bodies.slice(0, 200));
    owner.ops(...bodies.slice(200, 400));
    owner.ops(...bodies.slice(400));
    const late = new FakeClient(engine, ADMIN);
    late.hello(0);
    const sizes = late.take().filter((m) => m.t === 'ops').map((m) => (m.t === 'ops' ? m.ops.length : 0));
    expect(sizes).toEqual([200, 200, 50]);
  });

  it('sends a snapshot instead of a projected op that outgrows one message', () => {
    const initial = applyOps(
      initialTree(),
      [
        putPerson('c1'),
        putPerson('c2', { privacy: { relationships: 'admins' } }),
        putPerson('c3'),
        { type: 'entity.put', entity: 'parentLink', value: { id: 'l1', childId: 'c1', parentId: 'p1', kind: 'birth' } },
        { type: 'entity.put', entity: 'parentLink', value: { id: 'l2', childId: 'c2', parentId: 'p1', kind: 'birth' } },
        { type: 'entity.put', entity: 'parentLink', value: { id: 'l3', childId: 'c3', parentId: 'p1', kind: 'birth' } },
      ],
      { actor: OWNER, now: NOW },
    ).state;
    const reorder = op({ type: 'siblings.reorder', parentId: 'p1', childIds: ['c3', 'c2', 'c1'] });
    const entryBytes = utf8ByteLength(JSON.stringify({ t: 'ops', ops: [{ ...reorder, seq: 1 }] }));
    const { engine } = harness({ initial, limits: { maxMessageBytes: entryBytes + 10 } });
    const c = new FakeClient(engine, CONTRIB);
    const o = new FakeClient(engine, OWNER);
    c.hello();
    o.hello();
    c.take();
    o.take();
    o.ops(reorder);
    expect(c.take()).toEqual([{ t: 'snapshot', seq: 1, state: engine.projectedState(CONTRIB) }]);
    expect(o.take()[0]).toMatchObject({ t: 'ops', ops: [{ type: 'siblings.reorder', seq: 1 }] });
    expect(engine.stats.snapshots.oversized).toBe(1);
  });
});

describe('server-originated ops', () => {
  it('logs and broadcasts an op the host submits, without authorize, under a server-made opId', () => {
    const { engine, store } = harness();
    const v = new FakeClient(engine, VIEWER);
    v.hello();
    v.take();
    const outcome = engine.submitServerOp({ type: 'member.put', member: { userId: 'u-new', role: 'viewer', joinedAt: NOW } }, { actor: OWNER });
    expect(outcome).toEqual({ kind: 'applied', seq: 1 });
    const entry = store.log()[0] as SeqOp;
    expect(entry).toMatchObject({ type: 'member.put', actor: OWNER, seq: 1 });
    expect(store.outcomes.get(entry.opId)).toEqual({ actor: null, outcome: { kind: 'applied', seq: 1 } });
    // member.put can change visibility: viewers get a snapshot.
    expect(v.take()).toEqual([{ t: 'snapshot', seq: 1, state: engine.projectedState(VIEWER) }]);
    const joined = new FakeClient(engine, 'u-new');
    joined.hello();
    expect(joined.take()[0]).toEqual({ t: 'welcome', seq: 1, role: 'viewer', userId: 'u-new' });
  });

  it('rejects a server op that does not apply, with its OpError code', () => {
    const { engine } = harness();
    expect(engine.submitServerOp(putPerson('p1'), { actor: OWNER })).toMatchObject({ kind: 'rejected', code: 'already-exists' });
    expect(engine.seq).toBe(0);
  });

  it('refuses projection-only bodies from the host too: they would remove records outright on the server', () => {
    const { engine } = harness();
    const forget: OpBody = { type: 'entity.forget', entity: 'name', id: 'n1' };
    expect(engine.submitServerOp(forget, { actor: OWNER })).toMatchObject({ kind: 'rejected', code: 'invalid' });
    expect(engine.submitServerOp({ type: 'batch', ops: [forget] }, { actor: OWNER })).toMatchObject({ kind: 'rejected', code: 'invalid' });
    const copy: OpBody = { type: 'suggestion.create', suggestion: { id: 's1', authorUserId: OWNER, ops: [], hiddenOps: 1, status: 'pending', createdAt: 1 } };
    expect(engine.submitServerOp(copy, { actor: OWNER })).toMatchObject({ kind: 'rejected', code: 'invalid' });
    expect(engine.state.names.n1).toBeDefined();
    expect(engine.seq).toBe(0);
  });

  it('stamps server ops with increasing HLCs from its clock', () => {
    const { engine, store, clock } = harness();
    engine.submitServerOp(putPerson('p9'), { actor: OWNER });
    engine.submitServerOp(putPerson('p10'), { actor: OWNER });
    const [a, b] = store.log();
    expect(a!.hlc < b!.hlc).toBe(true);
    expect(a!.hlc.startsWith(formatHlc({ time: clock.now, counter: 0, node: 'server' }).slice(0, 11))).toBe(true);
  });
});

describe('construction', () => {
  it('validates its inputs', () => {
    expect(() => new TreeEngine({ state: initialTree(), seq: -1 })).toThrow(RangeError);
    const { store } = harness();
    // History must end at the head.
    expect(() => new TreeEngine({ state: initialTree(), seq: 3, history: store.commits(0, 0) ?? [] })).not.toThrow();
  });

  it('uses defaults for clock, day and ids', () => {
    const engine = new TreeEngine({ state: initialTree(), seq: 0 });
    expect(engine.submit(op(putPerson('p9')))).toEqual({ kind: 'applied', seq: 1 });
    expect(engine.projectedState(OWNER).persons.p9).toBeDefined();
  });
});
