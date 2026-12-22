/**
 * The TreeDO runs its engine with the abuse limits of the sync protocol and
 * the history its plan allows:
 * - ops stamped too far ahead of the server clock are refused 'clock-skew';
 * - each socket has an op budget and a rejection budget (error 'rate-limited',
 *   close 4429), and stored rejections are capped per actor in SQLite;
 * - the projection shadow check samples instead of running on every op;
 * - the free plan keeps 30 days of history and undo (pruned from the alarm),
 *   the family plan all of it (plan §6.4).
 * All data is fictional.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { formatHlc, type Op } from '@ft/core';
import { MAX_CLOCK_SKEW_MS, SYNC_MAX_OPS_PER_MINUTE, SYNC_MAX_REJECTED_PER_MINUTE, syncCloseCode, type ServerMessage } from '@ft/api-contract';
import type { EngineLimits, TreeEngine } from '@ft/tree-engine';
import { ENGINE_LIMITS, MAX_REJECTIONS_PER_ACTOR, PLAN_LIMITS } from '../src/tree/types';
import type { SqlTreeStore } from '../src/tree/store';
import { freezeTime, restoreTime, signIn } from './helpers';
import { addMember, createTree, engineOf, inside, RawSocket, rawOp, stubOf } from './tree-helpers';

afterEach(() => restoreTime());

const DAY = 24 * 3600_000;

const personOp = (actor: string, id = `p-${crypto.randomUUID()}`): Op =>
  rawOp({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: actor, createdAt: Date.now() } }, actor);

const answerTo = (opId: string) => (m: ServerMessage) => (m.t === 'ack' || m.t === 'reject' || m.t === 'suggested') && m.opId === opId;

async function storeOf<R>(treeId: string, fn: (s: SqlTreeStore) => R): Promise<R> {
  return inside(treeId, (d) => fn((d as unknown as { store: SqlTreeStore }).store));
}

describe('engine limits', () => {
  it('runs the engine with the configured limits', async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const limits = await engineOf(id, (e) => (e as unknown as { limits: EngineLimits }).limits);
    expect(limits).toMatchObject(ENGINE_LIMITS);
    expect(ENGINE_LIMITS).toMatchObject({
      maxClockSkewMs: MAX_CLOCK_SKEW_MS,
      maxOpsPerMinute: SYNC_MAX_OPS_PER_MINUTE,
      maxRejectedPerMinute: SYNC_MAX_REJECTED_PER_MINUTE,
      maxRejectionsPerActor: MAX_REJECTIONS_PER_ACTOR,
      verifyProjection: 'sample',
    });
    expect(ENGINE_LIMITS.verifySampleRate).toBeGreaterThan(0);
    expect(ENGINE_LIMITS.verifySampleRate).toBeLessThanOrEqual(0.05);
  });

  it("refuses an op stamped too far ahead of the server's clock, and accepts small and backward skews", async () => {
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    const at = (op: Op, time: number): Op => ({ ...op, hlc: formatHlc({ time, counter: 0, node: 'skewed' }) });
    const ahead = at(personOp(owner.user.id), Date.now() + MAX_CLOCK_SKEW_MS + 60_000);
    sock.send({ t: 'ops', ops: [ahead] });
    expect(await sock.next(answerTo(ahead.opId))).toMatchObject({ t: 'reject', code: 'clock-skew' });
    const slightly = at(personOp(owner.user.id), Date.now() + MAX_CLOCK_SKEW_MS - 60_000);
    sock.send({ t: 'ops', ops: [slightly] });
    expect(await sock.next(answerTo(slightly.opId))).toMatchObject({ t: 'ack' });
    const behind = at(personOp(owner.user.id), Date.UTC(2001, 0, 1));
    sock.send({ t: 'ops', ops: [behind] });
    expect(await sock.next(answerTo(behind.opId))).toMatchObject({ t: 'ack' });
    sock.close();
  });

  it('closes a socket that sends more ops than its budget, without processing the excess', async () => {
    // The budget refills as time passes, so a slow run would let extra ops through: hold the clock still.
    freezeTime(Date.now());
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner);
    await sock.hello();
    // Resends of one op are answered from its stored outcome: cheap, but each counts.
    const op = personOp(owner.user.id);
    for (let sent = 0; sent <= SYNC_MAX_OPS_PER_MINUTE; sent += 200) sock.send({ t: 'ops', ops: Array.from({ length: 200 }, () => op) });
    expect(await sock.next((m) => m.t === 'error')).toMatchObject({ t: 'error', code: 'rate-limited' });
    expect((await sock.waitClosed()).code).toBe(syncCloseCode('rate-limited'));
    expect(sock.messages.filter((m) => m.t === 'ack').length).toBe(SYNC_MAX_OPS_PER_MINUTE);
  });

  it('closes a socket that collects too many rejections', async () => {
    // The budget refills as time passes, so a slow run would let extra ops through: hold the clock still.
    freezeTime(Date.now());
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const sock = await RawSocket.open(id, viewer);
    await sock.hello();
    // A viewer may not add people: each op is a new rejection.
    const ops = Array.from({ length: SYNC_MAX_REJECTED_PER_MINUTE + 5 }, () => personOp(viewer.user.id));
    sock.send({ t: 'ops', ops });
    expect(await sock.next((m) => m.t === 'error')).toMatchObject({ t: 'error', code: 'rate-limited' });
    expect(sock.messages.filter((m) => m.t === 'reject').length).toBe(SYNC_MAX_REJECTED_PER_MINUTE);
    const stored = await storeOf(id, (s) => s.rejectionCount(viewer.user.id));
    expect(stored).toBe(SYNC_MAX_REJECTED_PER_MINUTE);
  });

  it('keeps at most the newest rejections of each actor in SQLite, and every applied outcome', async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const id = await createTree(owner);
    await addMember(id, viewer, 'viewer');
    const sock = await RawSocket.open(id, viewer);
    await sock.hello();
    const rejected = Array.from({ length: 6 }, () => personOp(viewer.user.id));
    sock.send({ t: 'ops', ops: rejected });
    for (const op of rejected) await sock.next(answerTo(op.opId));
    sock.close();
    const r = await storeOf(id, (s) => {
      const before = s.rejectionCount(viewer.user.id);
      s.pruneRejections(viewer.user.id, 2);
      return { before, after: s.rejectionCount(viewer.user.id), newest: rejected.slice(-2).map((o) => s.outcome(o.opId)?.outcome.kind), oldest: s.outcome(rejected[0]!.opId) };
    });
    expect(r).toEqual({ before: 6, after: 2, newest: ['rejected', 'rejected'], oldest: undefined });
    // Applied outcomes are never pruned.
    const applied = await engineOf(id, (e) => e.submitServerOp({ type: 'settings.patch', patch: { name: 'Fictional pruned' } }, { actor: owner.user.id }));
    expect(applied.kind).toBe('applied');
    expect(await storeOf(id, (s) => s.pruneRejections(owner.user.id, 0))).toBeUndefined();
  });
});

describe('history by plan', () => {
  async function seed(): Promise<{ id: string; owner: Awaited<ReturnType<typeof signIn>>; old: Op; t0: number }> {
    const t0 = freezeTime(Date.UTC(2030, 0, 10, 12));
    const owner = await signIn();
    const id = await createTree(owner);
    const sock = await RawSocket.open(id, owner, { as: 'native' });
    await sock.hello();
    const old = personOp(owner.user.id, 'p-old');
    sock.send({ t: 'ops', ops: [old] });
    expect(await sock.next(answerTo(old.opId))).toMatchObject({ t: 'ack' });
    sock.close();
    return { id, owner, old, t0 };
  }

  it('the free plan keeps 30 days: older commits are pruned at the alarm and can no longer be undone', async () => {
    expect(PLAN_LIMITS.free.historyDays).toBe(30);
    const { id, owner, old, t0 } = await seed();
    const oldSeq = await engineOf(id, (e) => e.seq);
    // A month and more later, a new op; the daily alarm then prunes what is older than 30 days.
    freezeTime(t0 + 31 * DAY);
    const owner2 = await signIn(owner.email);
    const sock = await RawSocket.open(id, owner2, { as: 'native' });
    await sock.hello();
    const recent = personOp(owner.user.id, 'p-recent');
    sock.send({ t: 'ops', ops: [recent] });
    expect(await sock.next(answerTo(recent.opId))).toMatchObject({ t: 'ack' });
    sock.close();
    freezeTime(t0 + 32 * DAY);
    await runDurableObjectAlarm(stubOf(id));

    const floor = await engineOf(id, (e) => e.historyFloor);
    expect(floor).toBeGreaterThanOrEqual(oldSeq);
    expect(await storeOf(id, (s) => s.meta().historyFloor)).toBe(floor);
    expect(await storeOf(id, (s) => s.commitCount())).toBeLessThanOrEqual((await engineOf(id, (e) => e.seq)) - floor + 1);
    // The floor survives the object being rebuilt.
    await evictDurableObject(stubOf(id));
    expect(await engineOf(id, (e) => e.historyFloor)).toBe(floor);

    const owner3 = await signIn(owner.email);
    const s2 = await RawSocket.open(id, owner3, { as: 'native' });
    await s2.hello();
    const undoOld = crypto.randomUUID();
    s2.send({ t: 'undo', opId: old.opId, undoOpId: undoOld });
    expect(await s2.next(answerTo(undoOld))).toMatchObject({ t: 'reject', code: 'not-found' });
    // The recent op can still be undone, and a resend of the old op still gets its answer.
    const undoRecent = crypto.randomUUID();
    s2.send({ t: 'undo', opId: recent.opId, undoOpId: undoRecent });
    expect(await s2.next(answerTo(undoRecent))).toMatchObject({ t: 'ack' });
    s2.send({ t: 'ops', ops: [old] });
    expect(await s2.next(answerTo(old.opId))).toMatchObject({ t: 'ack', seq: oldSeq });
    s2.close();
    // A client holding a state from before the floor gets a snapshot.
    const s3 = await RawSocket.open(id, owner3, { as: 'native' });
    const { state } = await s3.hello(1);
    expect(state?.persons['p-recent']?.deletedAt).toBeDefined(); // undone above
    expect(state?.persons['p-old']).toBeDefined();
    s3.close();
  });

  it('the family plan keeps all history', async () => {
    expect(PLAN_LIMITS.family.historyDays).toBeNull();
    const { id, owner, old, t0 } = await seed();
    expect(await stubOf(id).setPlan('family')).toBe(true);
    const before = await storeOf(id, (s) => s.commitCount());
    freezeTime(t0 + 400 * DAY);
    await runDurableObjectAlarm(stubOf(id));
    expect(await engineOf(id, (e: TreeEngine) => e.historyFloor)).toBe(0);
    expect(await storeOf(id, (s) => s.commitCount())).toBe(before);
    const again = await signIn(owner.email);
    const sock = await RawSocket.open(id, again, { as: 'native' });
    await sock.hello();
    const undo = crypto.randomUUID();
    sock.send({ t: 'undo', opId: old.opId, undoOpId: undo });
    expect(await sock.next(answerTo(undo))).toMatchObject({ t: 'ack' });
    sock.close();
  });
});
