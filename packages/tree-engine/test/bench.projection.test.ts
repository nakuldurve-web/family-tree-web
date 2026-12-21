/**
 * Projection cost per commit on a 5,000-person tree with 20 connections (opt-in:
 * ENGINE_BENCH=1; ENGINE_BENCH_MODES=always,sample,sample:0.01,never,legacy-true,...).
 * Two shapes: 20 different members with one socket each, and 5 members with 4
 * sockets each (the shared per-(user, day) projection helps the second), plus a
 * baseline with no sockets. Each mode is measured as the mean wall time of
 * `engine.submit` for a plain patch, which includes broadcasting to every connection.
 *
 * Measured (Linux container, Node 22, ms per commit; 20x1 / 5x4 / none):
 * - before (engine at c313a05, verifyProjection true by default): 1140 / 1201 / 4.5
 *   (legacy false: 31 / 28 / 3.2);
 * - after, 'always': 1181 / 266 / 3.2; 'sample' at 5% (the default): 91 / 9.8 / 3.2;
 *   'sample' at 1%: 53 / 10.6 / 3.6; 'never': 28 / 10.3 / 4.0.
 * One projectState of this tree costs about 57 ms, so the check dominates whenever it runs.
 *
 * All people are fictional (generated names).
 */
import { describe, expect, it } from 'vitest';
import { applyOps, emptyTree, type OpBody, type Role, type TreeState, type UserId } from '@ft/core';
import { TreeEngine, type EngineLimits } from '../src/index';
import { PROTOCOL_VERSION, type ServerMessage } from '@ft/api-contract';
import { NOW, OWNER, TODAY, op, uuidGen } from './helpers';

const BENCH = process.env.ENGINE_BENCH === '1';
const PEOPLE = 5000;

function bigTree(users: Array<[UserId, Role]>): TreeState {
  const bodies: OpBody[] = users.filter(([u]) => u !== OWNER).map(([userId, role]): OpBody => ({ type: 'member.put', member: { userId, role, joinedAt: NOW } }));
  for (let i = 0; i < PEOPLE; i++) {
    const p = `p-${i}`;
    bodies.push({ type: 'entity.put', entity: 'person', value: { id: p, sex: i % 2 ? 'male' : 'female', living: i < 4000 ? 'deceased' : 'living', createdBy: OWNER, createdAt: NOW } });
    bodies.push({ type: 'entity.put', entity: 'name', value: { id: `n-${i}`, personId: p, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: `Fictional${i}` }, { type: 'surname', value: `Family${i % 97}` }], primary: true } });
    bodies.push({ type: 'entity.put', entity: 'event', value: { id: `e-${i}`, personId: p, type: 'birth', date: { parts: { calendar: 'gregorian', year: 1850 + Math.floor(i / 30), month: 1 + (i % 12), day: 1 + (i % 28) } } } });
    if (i > 0) bodies.push({ type: 'entity.put', entity: 'parentLink', value: { id: `l-${i}`, childId: p, parentId: `p-${Math.floor((i - 1) / 2)}`, kind: 'birth' } });
  }
  return applyOps(emptyTree({ name: 'Bench tree' }, OWNER, NOW, 'Owner'), bodies, { actor: OWNER, now: NOW }).state;
}

const ROLES: Role[] = ['admin', 'editor', 'contributor', 'viewer'];

/**
 * Mean wall time of one commit (a plain patch by the owner) with `sockets` connected, each with a
 * sink that only encodes what it is sent (as a host does before writing to the socket): the cost
 * measured is the engine's own, not a client's. A FakeClient per socket would add every client's
 * apply of each op to its own 5,000-person copy to the timing.
 */
function measure(state: TreeState, sockets: UserId[], verify: Partial<EngineLimits> | { legacy: boolean }, commits = 10): { msPerCommit: number; projectedOps: number; snapshots: number; mismatches: number } {
  const engine = new TreeEngine({
    state,
    seq: 0,
    headDay: TODAY,
    today: () => TODAY,
    now: () => NOW + 10_000_000,
    newId: uuidGen(0xbe7c),
    random: lcg(7),
    ...('legacy' in verify ? { verifyProjection: verify.legacy } : { limits: verify }),
  });
  let bytes = 0;
  const sink = { send: (m: ServerMessage, raw?: string) => void (bytes += (raw ?? JSON.stringify(m)).length) };
  for (const [i, u] of sockets.entries()) engine.connect(u, sink, { connId: `bench-${i}` }).receive({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq: null, clientId: `c-${i}` });
  // Warm-up commit (fills each connection's shadow).
  engine.submit(op({ type: 'entity.patch', entity: 'person', id: 'p-4999', patch: { sex: 'unknown' } }, OWNER));
  const t0 = performance.now();
  for (let i = 0; i < commits; i++) {
    const outcome = engine.submit(op({ type: 'entity.patch', entity: 'person', id: `p-${4000 + i}`, patch: { sex: i % 2 ? 'male' : 'other' } }, OWNER));
    expect(outcome.kind).toBe('applied');
  }
  const ms = (performance.now() - t0) / commits;
  if (sockets.length > 0) expect(bytes).toBeGreaterThan(0);
  expect(engine.internalErrors).toEqual([]);
  const snapshots = Object.values(engine.stats.snapshots).reduce((a, b) => a + b, 0);
  return { msPerCommit: Math.round(ms * 10) / 10, projectedOps: engine.stats.ops, snapshots, mismatches: engine.stats.snapshots.mismatch };
}

/** A deterministic random() so sampled runs are repeatable. */
function lcg(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

describe.skipIf(!BENCH)('projection cost (benchmark)', () => {
  it('5,000 people, 20 connections', () => {
    const distinct: Array<[UserId, Role]> = [[OWNER, 'owner'], ...Array.from({ length: 19 }, (_, i): [UserId, Role] => [`u-bench-${i}`, ROLES[i % ROLES.length] as Role])];
    const state = bigTree(distinct);
    const twentyUsers = distinct.map(([u]) => u);
    const fiveUsers = Array.from({ length: 20 }, (_, i) => twentyUsers[i % 5] as UserId);
    const modes: Array<[string, Partial<EngineLimits> | { legacy: boolean }]> = (process.env.ENGINE_BENCH_MODES ?? 'always,sample,never')
      .split(',')
      .map((m): [string, Partial<EngineLimits> | { legacy: boolean }] => {
        if (m === 'legacy-true') return [m, { legacy: true }];
        if (m === 'legacy-false') return [m, { legacy: false }];
        const [mode, rate] = m.split(':');
        return [m, { verifyProjection: mode as never, ...(rate ? { verifySampleRate: Number(rate) } : {}) } as Partial<EngineLimits>];
      });
    const rows: Record<string, unknown> = {};
    for (const [label, verify] of modes) {
      rows[`${label} / 20 users x 1 socket`] = measure(state, twentyUsers, verify);
      rows[`${label} / 5 users x 4 sockets`] = measure(state, fiveUsers, verify);
      rows[`${label} / no sockets`] = measure(state, [], verify);
    }
    console.log(JSON.stringify(rows, null, 2));
  }, 600_000);
});
