/**
 * History pruning: the host moves the history floor (by seq, or by the day the
 * commits were made) and the store drops the commit records below it. Clients
 * behind the floor get a snapshot; ops at or below it can no longer be undone.
 */
import { describe, expect, it } from 'vitest';
import type { Op } from '@ft/core';
import { MemoryTreeStore, TreeEngine, type CommitInput, type CommitRecord, type OutcomeRecord, type SnapshotInfo, type Today } from '../src/index';
import { EDITOR, FakeClient, NOW, OWNER, TODAY, converged, harness, initialTree, op, putPerson, uuidGen } from './helpers';

const DAY2: Today = { year: 2026, month: 12, day: 20 };
const DAY3: Today = { year: 2026, month: 12, day: 21 };

/** Six commits by the owner (p10..p15), returning their ops. */
function sixCommits(h: ReturnType<typeof harness>): Op[] {
  const ops = Array.from({ length: 6 }, (_, i) => op(putPerson(`p${10 + i}`)));
  for (const o of ops) expect(h.engine.submit(o)).toMatchObject({ kind: 'applied' });
  return ops;
}

const undoIds = uuidGen(0x4157);

describe('history floor', () => {
  it('starts at 0 and moves up to a seq, never down and never past the head', () => {
    const h = harness();
    expect(h.engine.historyFloor).toBe(0);
    sixCommits(h);
    expect(h.engine.pruneHistory({ seq: 3 })).toBe(3);
    expect(h.engine.historyFloor).toBe(3);
    expect(h.engine.pruneHistory({ seq: 1 })).toBe(3);
    expect(h.engine.pruneHistory({ seq: 99 })).toBe(6);
    expect(() => h.engine.pruneHistory({ seq: -1 })).toThrow(RangeError);
    expect(() => h.engine.pruneHistory({ seq: 2.5 })).toThrow(RangeError);
  });

  it('asks the store to drop the commits below the floor and keeps the rest loadable', () => {
    const h = harness();
    sixCommits(h);
    h.engine.pruneHistory({ seq: 3 });
    expect(h.store.historyFloor).toBe(3);
    expect(h.store.commits(1, 6)).toBeUndefined();
    expect(h.store.commits(2, 6)?.map((c) => c.entry.seq)).toEqual([3, 4, 5, 6]);
    expect(h.store.log().map((e) => e.seq)).toEqual([3, 4, 5, 6]);
    expect(h.store.engineOptions().historyFloor).toBe(3);
  });

  it('catches up a client at or above the floor with ops and sends a snapshot to one behind it', () => {
    const infos: SnapshotInfo[] = [];
    const h = harness({ hooks: { onSnapshot: (i) => infos.push(i) } });
    const early = new FakeClient(h.engine, EDITOR);
    early.hello();
    sixCommits(h);
    h.engine.pruneHistory({ seq: 3 });
    // Only what is sent matters here, not the (empty) local copies of these clients.
    const behind = new FakeClient(h.engine, EDITOR);
    behind.hello(2);
    expect(behind.take().map((m) => m.t)).toEqual(['welcome', 'snapshot']);
    expect(infos.at(-1)).toMatchObject({ reason: 'catch-up', userId: EDITOR });
    const lagging = new FakeClient(h.engine, EDITOR);
    lagging.hello(3);
    const got = lagging.take();
    expect(got.map((m) => m.t)).toEqual(['welcome', 'ops']);
    expect(got[1]).toMatchObject({ t: 'ops', ops: [{ seq: 4 }, { seq: 5 }, { seq: 6 }] });
    // A live connection is unaffected.
    expect(converged(h.engine, early)).toBe(true);
  });

  it('answers not-found to an undo of an op at or below the floor and still undoes ops above it', () => {
    const h = harness();
    const ops = sixCommits(h);
    h.engine.pruneHistory({ seq: 3 });
    expect(h.engine.undo({ opId: ops[2]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    expect(h.engine.undo({ opId: ops[0]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    expect(h.engine.undo({ opId: ops[5]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'applied', seq: 7 });
    // Resends still get their outcome: pruning history keeps outcomes (and their opIds stay taken).
    expect(h.engine.submit(ops[0]!)).toEqual({ kind: 'applied', seq: 1 });
  });

  it('enforces the floor even when the store keeps the records (no pruneHistory method)', () => {
    const records: CommitRecord[] = [];
    const outcomes = new Map<string, OutcomeRecord>();
    const store = {
      commit: (c: CommitInput) => {
        records.push(c);
        for (const o of c.outcomes) outcomes.set(o.opId, o.record);
      },
      recordOutcome: (id: string, r: OutcomeRecord) => void outcomes.set(id, r),
    };
    const loader = {
      outcome: (id: string) => outcomes.get(id),
      commits: (after: number, to: number) => records.slice(after, to),
    };
    const engine = new TreeEngine({ state: initialTree(), seq: 0, headDay: TODAY, store, loader, today: () => TODAY, now: () => NOW + 10_000_000, limits: { historyWindow: 2, maxCatchUp: 2 } });
    const ops = Array.from({ length: 6 }, (_, i) => op(putPerson(`p${20 + i}`)));
    for (const o of ops) engine.submit(o);
    expect(engine.pruneHistory({ seq: 5 })).toBe(5);
    expect(engine.undo({ opId: ops[4]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    const c = new FakeClient(engine, OWNER);
    c.hello(4);
    expect(c.take()[1]).toMatchObject({ t: 'snapshot', seq: 6 });
  });

  it('survives a rebuild: the floor comes back through the options', () => {
    const h = harness();
    const ops = sixCommits(h);
    h.engine.pruneHistory({ seq: 4 });
    const rebuilt = new TreeEngine({ ...h.store.engineOptions(), store: h.store, loader: h.store, today: () => TODAY, now: () => NOW + 10_000_000 });
    expect(rebuilt.historyFloor).toBe(4);
    expect(rebuilt.undo({ opId: ops[3]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    const behind = new FakeClient(rebuilt, OWNER);
    behind.hello(3);
    expect(behind.take()[1]).toMatchObject({ t: 'snapshot' });
    const ok = new FakeClient(rebuilt, OWNER);
    ok.hello(4);
    expect(ok.take()[1]).toMatchObject({ t: 'ops', ops: [{ seq: 5 }, { seq: 6 }] });
    expect(() => new TreeEngine({ state: initialTree(), seq: 2, historyFloor: 3 })).toThrow(RangeError);
    expect(() => new TreeEngine({ state: initialTree(), seq: 2, historyFloor: -1 })).toThrow(RangeError);
  });

  it('finds the floor from commit days: everything committed before a day', () => {
    const h = harness({ limits: { historyWindow: 2, maxCatchUp: 2 } });
    const ops: Op[] = [];
    for (const [day, n] of [[TODAY, 3], [DAY2, 4], [DAY3, 2]] as const) {
      h.clock.day = day;
      for (let i = 0; i < n; i++) {
        const o = op(putPerson(`q${ops.length}`));
        ops.push(o);
        h.engine.submit(o);
      }
    }
    // Commits 1-3 on TODAY, 4-7 on DAY2, 8-9 on DAY3; only the last two are in memory.
    expect(h.engine.pruneHistory({ beforeDay: TODAY })).toBe(0);
    expect(h.engine.pruneHistory({ beforeDay: DAY2 })).toBe(3);
    expect(h.engine.undo({ opId: ops[2]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    expect(h.engine.pruneHistory({ beforeDay: DAY3 })).toBe(7);
    // A day after the head's prunes everything: the head itself can no longer be undone.
    expect(h.engine.pruneHistory({ beforeDay: { year: 2027, month: 1, day: 1 } })).toBe(9);
    expect(h.engine.undo({ opId: ops[8]!.opId, undoOpId: undoIds(), requester: OWNER })).toMatchObject({ kind: 'rejected', code: 'not-found' });
    // A client at the head needs nothing; the next commit reaches it live.
    const c = new FakeClient(h.engine, OWNER);
    c.hello();
    c.take();
    h.engine.submit(op(putPerson('after')));
    expect(c.take()).toEqual([{ t: 'ops', ops: [expect.objectContaining({ seq: 10 })] }]);
  });

  it('leaves the floor unchanged when the store fails, and rethrows', () => {
    const store = new MemoryTreeStore(initialTree(), 0, TODAY);
    const h = harness({ store, loader: store });
    sixCommits(h);
    store.pruneHistory = () => {
      throw new Error('disk full');
    };
    expect(() => h.engine.pruneHistory({ seq: 3 })).toThrow('disk full');
    expect(h.engine.historyFloor).toBe(0);
  });

  it('keeps clients converged through hibernation after a prune', () => {
    const h = harness();
    const owner = new FakeClient(h.engine, OWNER);
    const editor = new FakeClient(h.engine, EDITOR);
    owner.hello();
    editor.hello();
    sixCommits(h);
    editor.conn.close();
    h.engine.submit(op(putPerson('p30')));
    h.engine.pruneHistory({ seq: 7 });
    const rebuilt = new TreeEngine({ ...h.store.engineOptions(), store: h.store, loader: h.store, today: () => TODAY, now: () => NOW + 10_000_000 });
    const woken = owner.rehydrate(rebuilt);
    const back = new FakeClient(rebuilt, EDITOR, undefined, editor);
    back.hello();
    rebuilt.submit(op(putPerson('p31')));
    expect(converged(rebuilt, woken) && converged(rebuilt, back)).toBe(true);
    expect([...woken.problems, ...back.problems]).toEqual([]);
  });
});
