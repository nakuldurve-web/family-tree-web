/**
 * Property: a TreeDO that is evicted at random points behaves exactly like an
 * engine that never is. Random streams of ops (by an owner, an editor and a
 * viewer: applied, refused, failing to apply, privacy changes that force
 * snapshots, deletes and restores, renames), resends of earlier ops, opIds
 * reused by someone else, and undo/redo requests are sent over real sync
 * sockets; between steps the object may be evicted. A reference TreeEngine
 * (in memory, never evicted, same policy and clock) receives the same stream.
 * After every step the replies must match; at every eviction and at the end the
 * state, the head seq and every outcome must match, and passive SyncClients
 * whose sockets hibernated through it all must hold exactly their projection.
 * Fictional data; fixed seeds, so failures reproduce.
 */
import { evictDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { formatHlc, type Op, type OpBody } from '@ft/core';
import { MemoryTreeStore, TreeEngine, jsonEqual, type Outcome, type Today } from '@ft/tree-engine';
import { checkPolicy } from '../src/tree/policy';
import { PLAN_LIMITS } from '../src/tree/types';
import { WAKE_HISTORY } from '../src/tree/store';
import { advanceTime, freezeTime, restoreTime, signIn, type SignedIn } from './helpers';
import { RawSocket, addMember, createTree, engineOf, liveClient, projectedFor, settled, stubOf, type LiveClient } from './tree-helpers';

afterEach(() => restoreTime());

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const utcDay = (ms: number): Today => {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

type Reply = { kind: 'applied'; seq: number } | { kind: 'rejected'; code: string } | { kind: 'suggested' };

function normal(o: Outcome): Reply {
  if (o.kind === 'applied') return { kind: 'applied', seq: o.seq };
  if (o.kind === 'rejected') return { kind: 'rejected', code: o.code };
  return { kind: 'suggested' };
}

/** Messages of each socket already taken by `reply`. */
const taken = new WeakMap<RawSocket, number>();

/**
 * The next reply to `opId` on `sock`. Polls with real timers: vi.waitFor (which
 * RawSocket.next uses) advances the frozen clock on every poll, so the reference
 * would see a later clock than the TreeDO did when it stamped an undo.
 */
async function reply(sock: RawSocket, opId: string): Promise<Reply> {
  const deadline = performance.now() + 5000;
  for (;;) {
    for (let i = taken.get(sock) ?? 0; i < sock.messages.length; i++) {
      const m = sock.messages[i];
      if (m && (m.t === 'ack' || m.t === 'reject' || m.t === 'suggested') && m.opId === opId) {
        taken.set(sock, i + 1);
        if (m.t === 'ack') return { kind: 'applied', seq: m.seq };
        if (m.t === 'reject') return { kind: 'rejected', code: m.code };
        return { kind: 'suggested' };
      }
    }
    if (performance.now() > deadline) throw new Error(`no reply to ${opId}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

interface Sent {
  op: Op;
  by: SignedIn;
}

async function runStream(seed: number, steps: number): Promise<{ evictions: number; applied: number; rejected: number; snapshots: number }> {
  freezeTime(Date.UTC(2034, 0, 1 + seed, 9));
  const rand = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const owner = await signIn();
  const editor = await signIn();
  const viewer = await signIn();
  const id = await createTree(owner);
  await addMember(id, editor, 'editor');
  await addMember(id, viewer, 'viewer');

  // The reference: same state, same policy, same clock; never evicted.
  const start = await engineOf(id, (e) => ({ state: JSON.parse(JSON.stringify(e.state)) as typeof e.state, seq: e.seq }));
  const today = () => utcDay(Date.now());
  const rules = { treeId: id, upload: () => undefined, purged: () => false, departed: () => false, today };
  const ref = new TreeEngine({
    state: start.state,
    seq: start.seq,
    headDay: today(),
    store: new MemoryTreeStore(start.state, start.seq, today()),
    now: () => Date.now(),
    today,
    hooks: { policy: (p) => checkPolicy(p, PLAN_LIMITS.free, rules) },
  });

  const actors = [owner, editor, viewer];
  const sockets = new Map<string, RawSocket>();
  for (const a of actors) {
    const s = await RawSocket.open(id, a);
    await s.hello();
    sockets.set(a.user.id, s);
  }
  // Passive observers: their sockets hibernate through every eviction.
  const observers: Array<{ who: SignedIn; c: LiveClient }> = [];
  for (const who of [editor, viewer]) {
    const c = await liveClient(id, who);
    await settled(c);
    observers.push({ who, c });
  }

  const sent: Sent[] = [];
  const opIds = new Set<string>();
  const appliedOps: string[] = [];
  let n = 0;
  let evictions = 0;
  let applied = 0;
  let rejected = 0;

  const compareState = async (where: string) => {
    const dobj = await engineOf(id, (e) => ({ state: e.state, seq: e.seq, outcomes: [...opIds].map((o) => [o, e.outcome(o)] as const) }));
    expect(dobj.seq, where).toBe(ref.seq);
    expect(jsonEqual(dobj.state, ref.state), `${where}: state`).toBe(true);
    for (const [o, out] of dobj.outcomes) expect(out, `${where}: outcome of ${o}`).toEqual(ref.outcome(o));
  };

  const body = (actor: SignedIn): OpBody => {
    n += 1;
    const persons = Object.values(ref.state.persons);
    const live = persons.filter((p) => p.deletedAt === undefined);
    const deleted = persons.filter((p) => p.deletedAt !== undefined);
    const r = rand();
    if (r < 0.25 || live.length === 0) {
      return { type: 'entity.put', entity: 'person', value: { id: `p-${seed}-${n}`, sex: pick(['female', 'male', 'unknown'] as const), living: 'living', createdBy: actor.user.id, createdAt: Date.now() } };
    }
    const target = pick(live).id;
    if (r < 0.37) {
      return { type: 'entity.put', entity: 'name', value: { id: `n-${seed}-${n}`, personId: target, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: `Fictional ${n}` }], primary: rand() < 0.5 } };
    }
    if (r < 0.47) return { type: 'entity.put', entity: 'note', value: { id: `note-${seed}-${n}`, personId: target, body: `A fictional story ${n}.`, authorUserId: actor.user.id, createdAt: Date.now() } };
    if (r < 0.6) return { type: 'entity.patch', entity: 'person', id: target, patch: { sex: pick(['female', 'male', 'unknown'] as const) } };
    if (r < 0.68) return { type: 'entity.patch', entity: 'person', id: target, patch: { privacy: { names: pick(['members', 'admins', 'editors'] as const) } } };
    if (r < 0.76) return { type: 'entity.delete', entity: 'person', id: target };
    if (r < 0.82 && deleted.length > 0) return { type: 'entity.restore', entity: 'person', id: pick(deleted).id };
    if (r < 0.88) return { type: 'settings.patch', patch: { name: `Fictional family ${n}` } };
    return { type: 'entity.patch', entity: 'person', id: `missing-${n}`, patch: { sex: 'male' } };
  };

  const record = (o: Reply, opId: string) => {
    if (o.kind === 'applied') {
      applied += 1;
      appliedOps.push(opId);
    } else if (o.kind === 'rejected') rejected += 1;
  };

  for (let step = 0; step < steps; step++) {
    advanceTime(1000 + Math.floor(rand() * 5000));
    const r = rand();
    if (r < 0.6 || sent.length === 0) {
      // A new op.
      const by = pick(actors);
      const op = { ...body(by), opId: crypto.randomUUID(), actor: by.user.id, hlc: formatHlc({ time: Date.now(), counter: 0, node: `dev-${by.user.id.slice(0, 6)}` }) } as Op;
      sockets.get(by.user.id)?.send({ t: 'ops', ops: [op] });
      const got = await reply(sockets.get(by.user.id) as RawSocket, op.opId);
      const want = normal(ref.submit(op));
      expect(got, `step ${step}: ${op.type}`).toEqual(want);
      sent.push({ op, by });
      opIds.add(op.opId);
      record(got, op.opId);
    } else if (r < 0.72) {
      // The same op again from its author: the original outcome.
      const { op, by } = pick(sent);
      sockets.get(by.user.id)?.send({ t: 'ops', ops: [op] });
      expect(await reply(sockets.get(by.user.id) as RawSocket, op.opId), `step ${step}: resend`).toEqual(normal(ref.submit(op)));
    } else if (r < 0.78) {
      // Someone else reuses an opId.
      const { op, by } = pick(sent);
      const other = pick(actors.filter((a) => a !== by));
      const forged = { ...body(other), opId: op.opId, actor: other.user.id, hlc: formatHlc({ time: Date.now(), counter: 0, node: 'other' }) } as Op;
      sockets.get(other.user.id)?.send({ t: 'ops', ops: [forged] });
      const got = await reply(sockets.get(other.user.id) as RawSocket, op.opId);
      expect(got, `step ${step}: reused opId`).toEqual(normal(ref.submit(forged)));
      expect(got).toEqual({ kind: 'rejected', code: 'conflict' });
    } else {
      // Undo (or redo) of an earlier applied op, by anyone.
      if (appliedOps.length === 0) continue;
      const target = rand() < 0.7 ? (appliedOps[appliedOps.length - 1 - Math.floor(rand() * Math.min(5, appliedOps.length))] as string) : pick(appliedOps);
      const by = pick(actors);
      const undoOpId = crypto.randomUUID();
      sockets.get(by.user.id)?.send({ t: 'undo', opId: target, undoOpId });
      const got = await reply(sockets.get(by.user.id) as RawSocket, undoOpId);
      expect(got, `step ${step}: undo`).toEqual(normal(ref.undo({ opId: target, undoOpId, requester: by.user.id })));
      opIds.add(undoOpId);
      record(got, undoOpId);
    }
    if (rand() < 0.15) {
      await compareState(`before eviction at step ${step}`);
      await evictDurableObject(stubOf(id));
      evictions += 1;
    }
  }

  await compareState('end of stream');
  for (const { who, c } of observers) {
    await settled(c, ref.seq);
    expect(jsonEqual(c.client.confirmed, ref.projectedState(who.user.id)), `observer ${who === editor ? 'editor' : 'viewer'}`).toBe(true);
    expect(jsonEqual(c.client.confirmed, await projectedFor(id, who.user.id))).toBe(true);
  }

  // A fresh load reproduces everything, and the oldest op of the stream (beyond the
  // in-memory history when the stream was long) can still be undone exactly like the reference.
  await evictDurableObject(stubOf(id));
  evictions += 1;
  await compareState('after a final eviction');
  const oldest = appliedOps[0];
  if (oldest !== undefined) {
    const undoOpId = crypto.randomUUID();
    advanceTime(1000);
    sockets.get(owner.user.id)?.send({ t: 'undo', opId: oldest, undoOpId });
    expect(await reply(sockets.get(owner.user.id) as RawSocket, undoOpId), 'undo of the oldest op').toEqual(normal(ref.undo({ opId: oldest, undoOpId, requester: owner.user.id })));
    opIds.add(undoOpId);
    await compareState('after undoing the oldest op');
  }
  const snapshots = Object.values(await engineOf(id, (e) => e.stats.snapshots)).reduce((a, b) => a + b, 0);
  for (const s of sockets.values()) s.close();
  for (const { c } of observers) c.stop();
  return { evictions, applied, rejected, snapshots };
}

describe('eviction at random points (property)', () => {
  for (const seed of [11, 29, 47]) {
    it(`behaves like a never-evicted engine (seed ${seed})`, async () => {
      const stats = await runStream(seed, WAKE_HISTORY + 28);
      // The stream really exercised what it claims to.
      expect(stats.evictions).toBeGreaterThanOrEqual(3);
      expect(stats.applied).toBeGreaterThan(WAKE_HISTORY / 2);
      expect(stats.rejected).toBeGreaterThan(0);
    }, 60_000);
  }
});
