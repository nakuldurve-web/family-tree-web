/**
 * Convergence: 2–4 clients (some sharing a user, i.e. the same visibility)
 * submit random concurrent ops while messages are delivered in random order
 * per connection, lost, or cut off by disconnects, offline periods and
 * restarts from storage. Once the network heals and everything is delivered,
 * every client must hold exactly the server's projection for its user, with
 * an empty queue, and clients of the same user must agree.
 *
 * Convergence alone cannot see lost writes (a client that silently dropped its
 * queue would still converge), so every op a client authored must also have
 * reached the server, and the client must have reported the server's verdict:
 * a 'rejected' / 'suggested' event matching the recorded outcome, and no such
 * event for an applied op. Only a crash may lose ops, and then only those that
 * were not yet persisted; a restart whose first storage read fails must still
 * deliver the stored queue (it is read again before anything is saved over it).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyOps, OpError, type OpBody, type Role, type TreeState, type UserId } from '@ft/core';
import type { SyncEvent } from '../src/index';
import { jsonEqual } from '../src/testing';
import { CONTRIB, EDITOR, NOW, OWNER, TREE, VIEWER, initialTree, network, peer, person, putName, putPerson, type Net, type Peer } from './helpers';

const PERSONS = ['p1', 'p2', 'p3', 'p4'];
const NAMES = ['n1', 'n2', 'n3', 'n4'];
const LINKS = ['l1', 'l2', 'l3'];
const UNIONS = ['u1', 'u2'];
const EVENTS = ['e1', 'e2', 'e3'];
const PLACES = ['pl1', 'pl2'];
const NOTES = ['no1', 'no2'];
const ATTRS = ['a1', 'a2'];

/** initialTree() plus one record of most kinds, so patches and deletes have targets from the start. */
function richTree(): TreeState {
  const bodies: OpBody[] = [
    putPerson('p3'),
    putPerson('p4', { living: 'deceased' }),
    { type: 'entity.put', entity: 'union', value: { id: 'u1', partners: ['p1', 'p2'], kind: 'marriage', status: 'current' } },
    { type: 'entity.put', entity: 'parentLink', value: { id: 'l1', childId: 'p3', parentId: 'p1', kind: 'birth', unionId: 'u1' } },
    { type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'Pune' } },
    { type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'p1', type: 'residence', placeId: 'pl1' } },
    { type: 'entity.put', entity: 'note', value: { id: 'no1', personId: 'p2', body: 'hello', authorUserId: OWNER, createdAt: NOW } },
    { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'custom.village', value: 'Wai', sensitivity: 'normal' } },
    putName('n3', 'p3', 'Kiran'),
  ];
  return applyOps(initialTree(), bodies, { actor: OWNER, now: NOW }).state;
}

type Spec =
  | { k: 'putPerson'; id: string; sex: 'female' | 'male' | 'unknown'; living: 'living' | 'deceased' }
  | { k: 'patchPerson'; id: string; patch: Record<string, unknown>; unset?: readonly string[] }
  | { k: 'delete'; entity: 'person' | 'name' | 'parentLink' | 'union' | 'event' | 'place' | 'note' | 'attribute'; id: string }
  | { k: 'restore'; entity: 'person' | 'name' | 'parentLink' | 'event'; id: string }
  | { k: 'putName'; id: string; personId: string; given: string }
  | { k: 'patchName'; id: string; given: string }
  | { k: 'putLink'; id: string; child: string; parent: string; kind: 'birth' | 'adoptive' }
  | { k: 'putUnion'; id: string; a: string; b: string }
  | { k: 'patchUnion'; id: string; status: 'current' | 'divorced' | 'widowed' }
  | { k: 'putEvent'; id: string; personId: string; type: 'birth' | 'death' | 'residence'; year?: number; placeId?: string }
  | { k: 'putPlace'; id: string; name: string }
  | { k: 'putNote'; id: string; personId: string; audience?: 'admins' | 'members' }
  | { k: 'putAttr'; id: string; personId: string; key: string; sensitivity: 'normal' | 'special' }
  | { k: 'reorder'; parent: string; children: readonly string[] }
  | { k: 'role'; user: UserId; role: Role }
  | { k: 'batch'; specs: readonly Spec[] };

const pick = <T>(xs: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...xs);

const leafSpec: fc.Arbitrary<Spec> = fc.oneof(
  fc.record({ k: fc.constant('putPerson' as const), id: pick(PERSONS), sex: pick(['female', 'male', 'unknown'] as const), living: pick(['living', 'deceased'] as const) }),
  fc.record({
    k: fc.constant('patchPerson' as const),
    id: pick(PERSONS),
    patch: fc.oneof(
      fc.record({ sex: pick(['female', 'male', 'other']) }),
      fc.record({ living: pick(['living', 'deceased', 'unknown']) }),
      fc.record({ privacy: fc.record({ names: pick(['admins', 'members', 'self']) }) }),
      fc.constant({ placeholder: true }),
    ),
  }),
  fc.record({ k: fc.constant('patchPerson' as const), id: pick(PERSONS), patch: fc.constant({}), unset: fc.constant(['privacy']) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('person' as const), id: pick(PERSONS) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('name' as const), id: pick(NAMES) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('parentLink' as const), id: pick(LINKS) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('union' as const), id: pick(UNIONS) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('event' as const), id: pick(EVENTS) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('place' as const), id: pick(PLACES) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('note' as const), id: pick(NOTES) }),
  fc.record({ k: fc.constant('delete' as const), entity: fc.constant('attribute' as const), id: pick(ATTRS) }),
  fc.record({ k: fc.constant('restore' as const), entity: pick(['person', 'name', 'parentLink', 'event'] as const), id: pick([...PERSONS, ...NAMES, ...LINKS, ...EVENTS]) }),
  fc.record({ k: fc.constant('putName' as const), id: pick(NAMES), personId: pick(PERSONS), given: pick(['Ravi', 'Asha', 'Mira']) }),
  fc.record({ k: fc.constant('patchName' as const), id: pick(NAMES), given: pick(['Raj', 'Uma']) }),
  fc.record({ k: fc.constant('putLink' as const), id: pick(LINKS), child: pick(PERSONS), parent: pick(PERSONS), kind: pick(['birth', 'adoptive'] as const) }),
  fc.record({ k: fc.constant('putUnion' as const), id: pick(UNIONS), a: pick(PERSONS), b: pick(PERSONS) }),
  fc.record({ k: fc.constant('patchUnion' as const), id: pick(UNIONS), status: pick(['current', 'divorced', 'widowed'] as const) }),
  fc.record(
    {
      k: fc.constant('putEvent' as const),
      id: pick(EVENTS),
      personId: pick(PERSONS),
      type: pick(['birth', 'death', 'residence'] as const),
      year: pick([1950, 2015]),
      placeId: pick(PLACES),
    },
    { requiredKeys: ['k', 'id', 'personId', 'type'] },
  ),
  fc.record({ k: fc.constant('putPlace' as const), id: pick(PLACES), name: pick(['Pune', 'Nagpur']) }),
  fc.record({ k: fc.constant('putNote' as const), id: pick(NOTES), personId: pick(PERSONS), audience: pick(['admins', 'members'] as const) }, { requiredKeys: ['k', 'id', 'personId'] }),
  fc.record({ k: fc.constant('putAttr' as const), id: pick(ATTRS), personId: pick(PERSONS), key: pick(['contact.email', 'custom.village']), sensitivity: pick(['normal', 'special'] as const) }),
  fc.record({ k: fc.constant('reorder' as const), parent: pick(PERSONS), children: fc.shuffledSubarray(PERSONS) }),
  fc.record({ k: fc.constant('role' as const), user: pick([EDITOR, CONTRIB, VIEWER]), role: pick(['editor', 'contributor', 'viewer'] as const) }),
);

const specArb: fc.Arbitrary<Spec> = fc.oneof(
  { weight: 8, arbitrary: leafSpec },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('batch' as const), specs: fc.array(leafSpec, { minLength: 1, maxLength: 3 }) }) },
);

function build(spec: Spec, actor: UserId): OpBody {
  switch (spec.k) {
    case 'putPerson':
      return { type: 'entity.put', entity: 'person', value: person(spec.id, { sex: spec.sex, living: spec.living, createdBy: actor }) };
    case 'patchPerson':
      return { type: 'entity.patch', entity: 'person', id: spec.id, patch: spec.patch, ...(spec.unset ? { unset: [...spec.unset] } : {}) } as OpBody;
    case 'delete':
      return { type: 'entity.delete', entity: spec.entity, id: spec.id };
    case 'restore':
      return { type: 'entity.restore', entity: spec.entity, id: spec.id };
    case 'putName':
      return {
        type: 'entity.put',
        entity: 'name',
        value: { id: spec.id, personId: spec.personId, kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: spec.given }], primary: false },
      };
    case 'patchName':
      return { type: 'entity.patch', entity: 'name', id: spec.id, patch: { parts: [{ type: 'given', value: spec.given }] } };
    case 'putLink':
      return { type: 'entity.put', entity: 'parentLink', value: { id: spec.id, childId: spec.child, parentId: spec.parent, kind: spec.kind } };
    case 'putUnion':
      return { type: 'entity.put', entity: 'union', value: { id: spec.id, partners: [spec.a, spec.b], kind: 'marriage', status: 'current' } };
    case 'patchUnion':
      return { type: 'entity.patch', entity: 'union', id: spec.id, patch: { status: spec.status } };
    case 'putEvent':
      return {
        type: 'entity.put',
        entity: 'event',
        value: {
          id: spec.id,
          personId: spec.personId,
          type: spec.type,
          ...(spec.year !== undefined ? { date: { parts: { calendar: 'gregorian', year: spec.year } } } : {}),
          ...(spec.placeId !== undefined ? { placeId: spec.placeId } : {}),
        },
      };
    case 'putPlace':
      return { type: 'entity.put', entity: 'place', value: { id: spec.id, name: spec.name } };
    case 'putNote':
      return {
        type: 'entity.put',
        entity: 'note',
        value: { id: spec.id, personId: spec.personId, body: 'note', authorUserId: actor, createdAt: NOW, ...(spec.audience ? { audience: spec.audience } : {}) },
      };
    case 'putAttr':
      return {
        type: 'entity.put',
        entity: 'attribute',
        value: {
          id: spec.id,
          personId: spec.personId,
          key: spec.key,
          value: 'x',
          sensitivity: spec.sensitivity,
          ...(spec.sensitivity === 'special' ? { consent: { grantedBy: actor, at: NOW } } : {}),
        },
      };
    case 'reorder':
      return { type: 'siblings.reorder', parentId: spec.parent, childIds: [...spec.children] };
    case 'role':
      return { type: 'member.patch', userId: spec.user, patch: { role: spec.role } };
    case 'batch':
      return { type: 'batch', ops: spec.specs.map((s) => build(s, actor)) };
  }
}

type Cmd =
  | { c: 'submit'; who: number; spec: Spec }
  | { c: 'undo'; who: number; pick: number }
  | { c: 'decide'; who: number; pick: number; status: 'approved' | 'rejected' }
  | { c: 'toServer'; who: number; n: number }
  | { c: 'toClient'; who: number; n: number }
  | { c: 'disconnect'; who: number }
  | { c: 'offline'; who: number }
  | { c: 'online'; who: number }
  | { c: 'drop'; who: number }
  /**
   * flush: clean shutdown; stop: stop() and an immediate new instance; crash: the app is
   * killed; flaky: like stop, but the new instance's first storage read fails.
   */
  | { c: 'restart'; who: number; mode: 'flush' | 'stop' | 'crash' | 'flaky' };

const who = fc.nat({ max: 3 });
const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 10, arbitrary: fc.record({ c: fc.constant('submit' as const), who, spec: specArb }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('undo' as const), who, pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('decide' as const), who, pick: fc.nat(), status: pick(['approved', 'rejected'] as const) }) },
  { weight: 6, arbitrary: fc.record({ c: fc.constant('toServer' as const), who, n: fc.integer({ min: 1, max: 3 }) }) },
  { weight: 6, arbitrary: fc.record({ c: fc.constant('toClient' as const), who, n: fc.integer({ min: 1, max: 4 }) }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('disconnect' as const), who }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('offline' as const), who }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('online' as const), who }) },
  { weight: 3, arbitrary: fc.record({ c: fc.constant('drop' as const), who }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('restart' as const), who, mode: pick(['flush', 'stop', 'crash', 'flaky'] as const) }) },
);

/** SYNC_RUNS raises the number of runs for soak testing. */
const RUNS = Number(process.env.SYNC_RUNS ?? 150);

const warmArb = fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) });

const usersArb = fc.array(pick([OWNER, OWNER, EDITOR, CONTRIB, VIEWER]), { minLength: 2, maxLength: 4 });

interface Tally {
  submitted: number;
  failedLocally: number;
  rejected: number;
  suggested: number;
  /** Local failure reasons by OpError code (to keep the generators honest). */
  codes: Record<string, number>;
}

async function run(users: UserId[], cmds: Cmd[], tally: Tally, warm: boolean): Promise<void> {
  const net: Net = await network(users, { initial: richTree() });
  // Warm runs start synced; cold runs make edits on top of the empty placeholder before the first snapshot.
  if (warm) net.flush();
  const mine: string[][] = users.map(() => []);
  /** Author slot of every op a client accepted. */
  const authored = new Map<string, number>();
  /** Ops a crash (restart without flush) may have lost before they were persisted. */
  const maybeLost = new Set<string>();
  /** Events of client instances replaced by restarts, per slot. */
  const archived: SyncEvent[][] = users.map(() => []);
  const at = (i: number): [Peer, number] => {
    const idx = i % net.peers.length;
    return [net.peers[idx] as Peer, idx];
  };
  const submit = (p: Peer, idx: number, body: OpBody | (() => ReturnType<Peer['client']['undo']>)): void => {
    try {
      const op = typeof body === 'function' ? body() : p.client.submit(body);
      if (op) {
        mine[idx]?.push(op.opId);
        authored.set(op.opId, idx);
        tally.submitted++;
      }
    } catch (err) {
      if (!(err instanceof OpError)) throw err;
      tally.failedLocally++;
      const key = process.env.SYNC_TALLY ? `${err.code}: ${err.message.replace(/[pnlue][a-z]?\d/g, '#')}` : err.code;
      tally.codes[key] = (tally.codes[key] ?? 0) + 1;
    }
  };

  for (const cmd of cmds) {
    const [p, idx] = at(cmd.who);
    switch (cmd.c) {
      case 'submit':
        submit(p, idx, build(cmd.spec, p.user));
        break;
      case 'undo': {
        const ids = mine[idx] ?? [];
        const target = ids[cmd.pick % Math.max(ids.length, 1)];
        if (target) submit(p, idx, () => p.client.undo(target));
        break;
      }
      case 'decide': {
        const open = Object.values(p.client.state.suggestions).filter((s) => s.status === 'pending');
        const s = open[cmd.pick % Math.max(open.length, 1)];
        if (s) submit(p, idx, { type: 'suggestion.decide', id: s.id, status: cmd.status });
        break;
      }
      case 'toServer':
        p.transport.deliverToServer(cmd.n);
        break;
      case 'toClient':
        p.transport.deliverToClient(cmd.n);
        break;
      case 'disconnect':
        p.transport.disconnect();
        break;
      case 'offline':
        p.transport.setOnline(false);
        break;
      case 'online':
        p.transport.setOnline(true);
        break;
      case 'drop':
        p.transport.dropToClient(1);
        break;
      case 'restart': {
        if (cmd.mode === 'flush') await p.client.flush();
        if (cmd.mode === 'crash') p.crash();
        else p.client.stop();
        const queued = p.client.pending.map((o) => o.opId);
        archived[idx]?.push(...p.events);
        const next = await peer(net.server, p.user, idx + 1, { storage: p.storage, transport: p.transport, failLoads: cmd.mode === 'flaky' ? 1 : 0 });
        net.peers[idx] = next;
        // A flaky restart starts empty; its stored queue is merged on the next save (checked at the end).
        if (cmd.mode === 'flaky') break;
        const restored = new Set(next.client.pending.map((o) => o.opId));
        const lost = queued.filter((id) => !restored.has(id));
        // Only a crash may lose ops: after stop() the old instance's last save lands before the new one loads.
        if (cmd.mode !== 'crash') expect(lost).toEqual([]);
        for (const id of lost) maybeLost.add(id);
        break;
      }
    }
  }

  // Heal the network: everyone online and deliver everything. After lost messages a
  // fresh connection is needed (see knownLimitations: a dropped reject or ack is only
  // recovered by the resend after the next hello); without drops it must not be.
  for (const p of net.peers) p.transport.setOnline(true);
  if (cmds.some((c) => c.c === 'drop')) for (const p of net.peers) p.transport.disconnect();
  // Saves run asynchronously and can send ops (a stored queue merged after a failed read).
  for (let round = 0; ; round++) {
    net.flush();
    await Promise.all(net.peers.map((p) => p.client.flush()));
    if (net.peers.every((p) => p.transport.idle)) break;
    expect(round).toBeLessThan(10);
  }

  const head = net.server.seq(TREE);
  expect(net.server.internalErrors).toEqual([]);
  for (const p of net.peers) {
    expect(p.client.status).toBe('open');
    expect(p.client.pending).toEqual([]);
    expect(p.client.seq).toBe(head);
    expect(jsonEqual(p.client.confirmed, net.server.projectedState(TREE, p.user))).toBe(true);
    expect(p.client.state).toBe(p.client.confirmed);
    // The shadow check means confirmed ops always apply on the client. The only expected
    // errors are the injected read failures (and the save they hold back) of flaky restarts.
    const injected = (e: SyncEvent): boolean => e.type === 'error' && e.code === 'storage' && /transient read error|not overwritten/.test(e.message);
    expect(p.events.filter((e) => e.type === 'error' && !injected(e))).toEqual([]);
    tally.rejected += p.events.filter((e) => e.type === 'rejected').length;
    tally.suggested += p.events.filter((e) => e.type === 'suggested').length;
  }
  for (const a of net.peers) {
    for (const b of net.peers) {
      if (a !== b && a.user === b.user) expect(jsonEqual(a.client.confirmed, b.client.confirmed)).toBe(true);
    }
  }
  // Every logged op was applied exactly once.
  const ids = net.server.log(TREE).map((o) => o.opId);
  expect(new Set(ids).size).toBe(ids.length);

  // No lost writes, and every verdict reached its author.
  const eventsOf = (slot: number): SyncEvent[] => [...(archived[slot] ?? []), ...(net.peers[slot]?.events ?? [])];
  for (const [opId, slot] of authored) {
    const outcome = net.server.outcome(TREE, opId);
    if (maybeLost.has(opId)) continue;
    expect(outcome, `op ${opId} never reached the server`).toBeDefined();
    const events = eventsOf(slot);
    if (outcome?.kind === 'rejected') {
      expect(events.some((e) => e.type === 'rejected' && e.op.opId === opId && e.code === outcome.code), `rejection of ${opId} not reported`).toBe(true);
    }
    if (outcome?.kind === 'suggested') {
      expect(events.some((e) => e.type === 'suggested' && e.op.opId === opId && e.suggestionId === outcome.suggestionId), `suggestion ${opId} not reported`).toBe(true);
    }
  }
  for (const slot of users.keys()) {
    for (const e of eventsOf(slot)) {
      if (e.type === 'rejected') expect(net.server.outcome(TREE, e.op.opId)).toMatchObject({ kind: 'rejected', code: e.code });
      if (e.type === 'suggested') expect(net.server.outcome(TREE, e.op.opId)).toMatchObject({ kind: 'suggested', suggestionId: e.suggestionId });
    }
  }
}

describe('convergence', () => {
  it('clients converge to the server projection under random ops, delivery orders and faults', async () => {
    const tally: Tally = { submitted: 0, failedLocally: 0, rejected: 0, suggested: 0, codes: {} };
    await fc.assert(
      fc.asyncProperty(usersArb, fc.array(cmdArb, { minLength: 1, maxLength: 60, size: 'max' }), warmArb, fc.boolean(), async (users, cmds, warm, drops) => {
        await run(users, drops ? cmds : cmds.filter((c) => c.c !== 'drop'), tally, warm);
      }),
      { numRuns: RUNS },
    );
    if (process.env.SYNC_TALLY) console.log(tally);
    // The generators must actually exercise the interesting paths.
    expect(tally.submitted).toBeGreaterThan(250);
    expect(tally.rejected).toBeGreaterThan(0);
    expect(tally.suggested).toBeGreaterThan(0);
  }, 120_000);

  it('converges in a dense scenario with many concurrent edits on few records', async () => {
    const tally: Tally = { submitted: 0, failedLocally: 0, rejected: 0, suggested: 0, codes: {} };
    const dense = fc.array(
      fc.oneof(
        { weight: 6, arbitrary: fc.record({ c: fc.constant('submit' as const), who, spec: leafSpec }) },
        { weight: 3, arbitrary: fc.record({ c: fc.constant('toServer' as const), who, n: fc.integer({ min: 1, max: 2 }) }) },
        { weight: 3, arbitrary: fc.record({ c: fc.constant('toClient' as const), who, n: fc.integer({ min: 1, max: 2 }) }) },
      ) as fc.Arbitrary<Cmd>,
      { minLength: 20, maxLength: 80, size: 'max' },
    );
    await fc.assert(
      fc.asyncProperty(fc.constant<UserId[]>([OWNER, EDITOR, OWNER, CONTRIB]), dense, async (users, cmds) => {
        await run(users, cmds, tally, true);
      }),
      { numRuns: Math.max(10, Math.round(RUNS / 4)) },
    );
  }, 120_000);
});
