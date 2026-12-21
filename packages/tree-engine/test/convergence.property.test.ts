/**
 * Random multi-user op streams through one engine: after every step, each
 * connected client holds exactly projectState(engine state, its user, today)
 * at the engine's head. Clients disconnect and reconnect with their last seq
 * (catch-up), the projection day moves on (with or without refreshDay), and the
 * engine is evicted and rebuilt from its store with connections restored from
 * their metadata (hibernation).
 *
 * Snapshots are counted by reason. Live snapshots must only come from ops that
 * can change visibility (opAffectsVisibility), day changes or oversized
 * messages; the shadow check must never find a closure failure ('mismatch' /
 * 'apply-failed') now that core's projectOp is closed under apply.
 *
 * Each run also draws the engine's limits: the shadow check mode ('always',
 * 'sample' or 'never': convergence must hold without the check, since it rests
 * on core's closure), per-connection op and rejection budgets (a connection over
 * one is closed with 'rate-limited' and reconnects later), the per-actor cap on
 * stored rejections, and commands that move the history floor, send ops stamped
 * too far ahead of the engine clock, advance the clock (refilling the buckets)
 * and resend earlier ops.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyOps, formatHlc, opAffectsVisibility, type Op, type OpBody, type Role, type TreeState, type UserId } from '@ft/core';
import { MAX_CLOCK_SKEW_MS } from '@ft/api-contract';
import { TreeEngine, bodyOf, type EngineLimits, type SnapshotInfo, type SnapshotReason } from '../src/index';
import { ADMIN, CONTRIB, EDITOR, FakeClient, NOW, OWNER, VIEWER, converged, harness, initialTree, op, person, putName, putPerson, uuidGen } from './helpers';

const PERSONS = ['p1', 'p2', 'p3', 'p4', 'p5'];
const NAMES = ['n1', 'n2', 'n3', 'n4'];
const LINKS = ['l1', 'l2', 'l3'];
const UNIONS = ['u1', 'u2'];
const EVENTS = ['e1', 'e2', 'e3', 'e5'];
const PLACES = ['pl1', 'pl2'];
const NOTES = ['no1', 'no2'];
const ATTRS = ['a1', 'a2'];
const MEDIA = ['m1', 'm2'];
const DAY2 = { year: 2026, month: 12, day: 20 };

/** Members of every role, two with claimed people, a minor who comes of age on DAY2, and one record of most kinds. */
function richTree(): TreeState {
  const bodies: OpBody[] = [
    putPerson('p3'),
    putPerson('p4', { living: 'deceased' }),
    putPerson('p5'),
    { type: 'entity.put', entity: 'event', value: { id: 'e5', personId: 'p5', type: 'birth', date: { parts: { calendar: 'gregorian', year: 2008, month: 12, day: 20 } } } },
    { type: 'entity.put', entity: 'union', value: { id: 'u1', partners: ['p1', 'p2'], kind: 'marriage', status: 'current' } },
    { type: 'entity.put', entity: 'parentLink', value: { id: 'l1', childId: 'p3', parentId: 'p1', kind: 'birth', unionId: 'u1' } },
    { type: 'entity.put', entity: 'place', value: { id: 'pl1', name: 'Pune' } },
    { type: 'entity.put', entity: 'event', value: { id: 'e1', personId: 'p1', type: 'residence', placeId: 'pl1' } },
    { type: 'entity.put', entity: 'note', value: { id: 'no1', personId: 'p2', body: 'hello', authorUserId: OWNER, createdAt: NOW } },
    { type: 'entity.put', entity: 'attribute', value: { id: 'a1', personId: 'p1', key: 'custom.village', value: 'Wai', sensitivity: 'normal' } },
    putName('n3', 'p3', 'Kiran'),
    { type: 'claim.request', claim: { id: 'c1', personId: 'p3', userId: CONTRIB, status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id: 'c1', status: 'approved' },
    { type: 'claim.request', claim: { id: 'c2', personId: 'p2', userId: VIEWER, status: 'pending', requestedAt: NOW } },
    { type: 'claim.decide', id: 'c2', status: 'approved' },
  ];
  return applyOps(initialTree(), bodies, { actor: OWNER, now: NOW }).state;
}

type Spec =
  | { k: 'putPerson'; id: string; living: 'living' | 'deceased' }
  | { k: 'patchPerson'; id: string; patch: Record<string, unknown> }
  | { k: 'delete'; entity: 'person' | 'name' | 'parentLink' | 'union' | 'event' | 'place' | 'note' | 'attribute' | 'media'; id: string }
  | { k: 'restore'; entity: 'person' | 'name' | 'parentLink' | 'event' | 'union'; id: string }
  | { k: 'putName'; id: string; personId: string }
  | { k: 'patchName'; id: string; given: string }
  | { k: 'putLink'; id: string; child: string; parent: string }
  | { k: 'putUnion'; id: string; a: string; b: string }
  | { k: 'putEvent'; id: string; personId: string; type: 'birth' | 'death' | 'residence'; placeId?: string; unionId?: string }
  | { k: 'patchEvent'; id: string; placeId: string }
  | { k: 'putPlace'; id: string; name: string }
  | { k: 'putNote'; id: string; personId: string; audience?: 'admins' | 'members' | 'self' }
  | { k: 'putAttr'; id: string; personId: string; key: string; group?: 'contact' | 'notes' }
  | { k: 'putMedia'; id: string; personIds: readonly string[]; audience?: 'admins' | 'members' }
  | { k: 'reorder'; parent: string; children: readonly string[] }
  | { k: 'merge'; keep: string; merge: string }
  | { k: 'role'; user: UserId; role: Role }
  | { k: 'settings'; name: string }
  | { k: 'batch'; specs: readonly Spec[] };

const pick = <T>(xs: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...xs);

const leafSpec: fc.Arbitrary<Spec> = fc.oneof(
  fc.record({ k: fc.constant('putPerson' as const), id: pick(['p6', 'p7']), living: pick(['living', 'deceased'] as const) }),
  fc.record({
    k: fc.constant('patchPerson' as const),
    id: pick(PERSONS),
    patch: fc.oneof(
      fc.record({ sex: pick(['female', 'male', 'other']) }),
      fc.record({ living: pick(['living', 'deceased']) }),
      fc.record({ privacy: fc.record({ names: pick(['admins', 'members', 'self']) }) }),
      fc.constant({ placeholder: true }),
    ),
  }),
  fc.record({ k: fc.constant('delete' as const), entity: pick(['person', 'name', 'parentLink', 'union', 'event', 'place', 'note', 'attribute', 'media'] as const), id: pick([...PERSONS, ...NAMES, ...LINKS, ...UNIONS, ...EVENTS, ...PLACES, ...NOTES, ...ATTRS, ...MEDIA]) }),
  fc.record({ k: fc.constant('restore' as const), entity: pick(['person', 'name', 'parentLink', 'event', 'union'] as const), id: pick([...PERSONS, ...NAMES, ...LINKS, ...EVENTS, ...UNIONS]) }),
  fc.record({ k: fc.constant('putName' as const), id: pick(NAMES), personId: pick(PERSONS) }),
  fc.record({ k: fc.constant('patchName' as const), id: pick(NAMES), given: pick(['Raj', 'Uma']) }),
  fc.record({ k: fc.constant('putLink' as const), id: pick(LINKS), child: pick(PERSONS), parent: pick(PERSONS) }),
  fc.record({ k: fc.constant('putUnion' as const), id: pick(UNIONS), a: pick(PERSONS), b: pick(PERSONS) }),
  fc.record(
    { k: fc.constant('putEvent' as const), id: pick(EVENTS), personId: pick(PERSONS), type: pick(['birth', 'death', 'residence'] as const), placeId: pick(PLACES) },
    { requiredKeys: ['k', 'id', 'personId', 'type'] },
  ),
  fc.record({ k: fc.constant('patchEvent' as const), id: pick(EVENTS), placeId: pick(PLACES) }),
  fc.record({ k: fc.constant('putPlace' as const), id: pick(PLACES), name: pick(['Pune', 'Nagpur']) }),
  fc.record({ k: fc.constant('putNote' as const), id: pick(NOTES), personId: pick(PERSONS), audience: pick(['admins', 'members', 'self'] as const) }, { requiredKeys: ['k', 'id', 'personId'] }),
  fc.record({ k: fc.constant('putAttr' as const), id: pick(ATTRS), personId: pick(PERSONS), key: pick(['contact.email', 'custom.village']), group: pick(['contact', 'notes'] as const) }, { requiredKeys: ['k', 'id', 'personId', 'key'] }),
  fc.record({ k: fc.constant('putMedia' as const), id: pick(MEDIA), personIds: fc.subarray(PERSONS, { minLength: 1, maxLength: 2 }), audience: pick(['admins', 'members'] as const) }, { requiredKeys: ['k', 'id', 'personIds'] }),
  fc.record({ k: fc.constant('reorder' as const), parent: pick(PERSONS), children: fc.shuffledSubarray(PERSONS) }),
  fc.record({ k: fc.constant('merge' as const), keep: pick(PERSONS), merge: pick(PERSONS) }),
  fc.record({ k: fc.constant('role' as const), user: pick([EDITOR, CONTRIB, VIEWER]), role: pick(['editor', 'contributor', 'viewer'] as const) }),
  fc.record({ k: fc.constant('settings' as const), name: pick(['A', 'B']) }),
);

const specArb: fc.Arbitrary<Spec> = fc.oneof(
  { weight: 8, arbitrary: leafSpec },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('batch' as const), specs: fc.array(leafSpec, { minLength: 1, maxLength: 3 }) }) },
);

function build(spec: Spec, actor: UserId): OpBody {
  switch (spec.k) {
    case 'putPerson':
      return { type: 'entity.put', entity: 'person', value: person(spec.id, { living: spec.living, createdBy: actor }) };
    case 'patchPerson':
      return { type: 'entity.patch', entity: 'person', id: spec.id, patch: spec.patch } as OpBody;
    case 'delete':
      return { type: 'entity.delete', entity: spec.entity, id: spec.id };
    case 'restore':
      return { type: 'entity.restore', entity: spec.entity, id: spec.id };
    case 'putName':
      return putName(spec.id, spec.personId, 'Mira');
    case 'patchName':
      return { type: 'entity.patch', entity: 'name', id: spec.id, patch: { parts: [{ type: 'given', value: spec.given }] } };
    case 'putLink':
      return { type: 'entity.put', entity: 'parentLink', value: { id: spec.id, childId: spec.child, parentId: spec.parent, kind: 'birth' } };
    case 'putUnion':
      return { type: 'entity.put', entity: 'union', value: { id: spec.id, partners: [spec.a, spec.b], kind: 'marriage', status: 'current' } };
    case 'putEvent':
      return {
        type: 'entity.put',
        entity: 'event',
        value: {
          id: spec.id,
          personId: spec.personId,
          type: spec.type,
          ...(spec.type !== 'residence' ? { date: { parts: { calendar: 'gregorian', year: 2015 } } } : {}),
          ...(spec.placeId !== undefined ? { placeId: spec.placeId } : {}),
        },
      };
    case 'patchEvent':
      return { type: 'entity.patch', entity: 'event', id: spec.id, patch: { placeId: spec.placeId } };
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
        value: { id: spec.id, personId: spec.personId, key: spec.key, value: 'x', sensitivity: 'normal', ...(spec.group ? { group: spec.group } : {}) },
      };
    case 'putMedia':
      return {
        type: 'entity.put',
        entity: 'media',
        value: {
          id: spec.id,
          kind: 'photo',
          storageKey: `k/${spec.id}`,
          mime: 'image/jpeg',
          bytes: 10,
          personIds: [...spec.personIds],
          uploadedBy: actor,
          createdAt: NOW,
          ...(spec.audience ? { audience: spec.audience } : {}),
        },
      };
    case 'reorder':
      return { type: 'siblings.reorder', parentId: spec.parent, childIds: [...spec.children] };
    case 'merge':
      return { type: 'person.merge', keepId: spec.keep, mergeId: spec.merge };
    case 'role':
      return { type: 'member.patch', userId: spec.user, patch: { role: spec.role } };
    case 'settings':
      return { type: 'settings.patch', patch: { name: spec.name } };
    case 'batch':
      return { type: 'batch', ops: spec.specs.map((s) => build(s, actor)) };
  }
}

const USERS = [OWNER, ADMIN, EDITOR, CONTRIB, VIEWER];

type Cmd =
  | { c: 'submit'; who: number; spec: Spec }
  | { c: 'undo'; who: number; pick: number }
  | { c: 'decide'; who: number; pick: number; status: 'approved' | 'rejected' }
  | { c: 'disconnect'; who: number }
  | { c: 'reconnect'; who: number }
  | { c: 'day'; refresh: boolean }
  | { c: 'hibernate' }
  | { c: 'prune'; pick: number }
  | { c: 'skewed'; who: number; spec: Spec; aheadBy: number }
  | { c: 'tick'; ms: number }
  | { c: 'resend'; who: number; pick: number };

const who = fc.nat({ max: USERS.length - 1 });
const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 12, arbitrary: fc.record({ c: fc.constant('submit' as const), who, spec: specArb }) },
  { weight: 3, arbitrary: fc.record({ c: fc.constant('undo' as const), who, pick: fc.nat() }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('decide' as const), who, pick: fc.nat(), status: pick(['approved', 'rejected'] as const) }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('disconnect' as const), who }) },
  { weight: 2, arbitrary: fc.record({ c: fc.constant('reconnect' as const), who }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('day' as const), refresh: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('hibernate' as const) }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('prune' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('skewed' as const), who, spec: specArb, aheadBy: fc.integer({ min: 1, max: 10 * 365 * 86_400_000 }) }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('tick' as const), ms: fc.integer({ min: 0, max: 120_000 }) }) },
  { weight: 1, arbitrary: fc.record({ c: fc.constant('resend' as const), who, pick: fc.nat() }) },
);

type Config = Pick<EngineLimits, 'verifyProjection' | 'verifySampleRate' | 'maxOpsPerMinute' | 'maxRejectedPerMinute' | 'maxRejectionsPerActor'> & { seed: number };

/** The engine limits of one run (Infinity: no limit). */
const configArb: fc.Arbitrary<Config> = fc.record({
  verifyProjection: pick(['always', 'sample', 'never'] as const),
  verifySampleRate: pick([0.1, 0.5]),
  maxOpsPerMinute: pick([Number.POSITIVE_INFINITY, 4, 12]),
  maxRejectedPerMinute: pick([Number.POSITIVE_INFINITY, 2, 6]),
  maxRejectionsPerActor: pick([Number.POSITIVE_INFINITY, 1, 3]),
  seed: fc.integer(),
});

/** A deterministic random() for verification sampling. */
function lcg(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

const RUNS = Number(process.env.ENGINE_RUNS ?? 120);
/** ENGINE_STRICT=1 fails (and shrinks) on the first closure failure instead of counting it. */
const STRICT = process.env.ENGINE_STRICT === '1';
/** ENGINE_DRY_RUN=1 rejects suggestions that do not apply when made (fewer suggestions that name records created later). */
const DRY_RUN = process.env.ENGINE_DRY_RUN === '1';

const dayKey = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

describe('engine convergence (property)', () => {
  it('keeps every connection converged to projectState, with snapshots only where they are expected', () => {
    const totals: Record<string, number> = {};
    let opsSent = 0;
    let commits = 0;
    const errors: Record<string, number> = {};
    const unexpected: string[] = [];
    fc.assert(
      fc.property(configArb, fc.array(cmdArb, { minLength: 1, maxLength: 40, size: 'max' }), ({ seed, ...limits }, cmds) => {
        const infos: SnapshotInfo[] = [];
        const hooks = { onSnapshot: (i: SnapshotInfo) => infos.push(i) };
        const random = lcg(seed);
        const h = harness({ initial: richTree(), hooks, rejectInapplicableSuggestions: DRY_RUN, limits, random });
        // Rejections each connection caused to be stored, against its budget: a full bucket when it
        // was opened (or restored) plus the refill since.
        const opened = new Map<FakeClient, number>();
        const recorded = new Map<FakeClient, number>();
        let active: FakeClient | null = null;
        const born = (c: FakeClient): FakeClient => {
          opened.set(c, h.clock.now);
          return c;
        };
        const recordOutcome = h.store.recordOutcome.bind(h.store);
        h.store.recordOutcome = (id, r) => {
          if (active && r.actor !== null) recorded.set(active, (recorded.get(active) ?? 0) + 1);
          recordOutcome(id, r);
        };
        let engine: TreeEngine = h.engine;
        let clients: Array<FakeClient | null> = USERS.map((u) => {
          const c = born(new FakeClient(engine, u));
          c.hello();
          return c;
        });
        /** Last copies of disconnected clients (they reconnect with their seq). */
        const offline: Array<FakeClient | null> = USERS.map(() => null);
        const mine: string[][] = USERS.map(() => []);
        /** Every op each user sent, to resend later. */
        const sent: Op[][] = USERS.map(() => []);
        const undoIds = uuidGen(0x1234);
        const skewIds = uuidGen(0x5c3e);
        const fail = (msg: string): never => {
          throw new Error(`${msg}\nlimits: ${JSON.stringify(limits)}\ncommands: ${JSON.stringify(cmds)}`);
        };
        /** The reply `c` got to `id`; none only when the server closed the connection instead (a spent budget). */
        const replyOf = (c: FakeClient, id: string): ReturnType<FakeClient['result']> => {
          const r = c.result(id);
          if (!r && !c.closedByServer) fail(`${c.userId} got no reply to ${id}`);
          if (!r) {
            const last = c.inbox.at(-1);
            if (last?.t !== 'error') fail(`${c.userId} was closed without an error`);
          }
          return r;
        };
        for (const cmd of cmds) {
          switch (cmd.c) {
            case 'submit': {
              const c = (active = clients[cmd.who] ?? null);
              if (!c || c.closedByServer) break;
              const o = op(build(cmd.spec, c.userId), c.userId);
              c.ops(o);
              mine[cmd.who]?.push(o.opId);
              sent[cmd.who]?.push(o);
              replyOf(c, o.opId);
              break;
            }
            case 'skewed': {
              const c = (active = clients[cmd.who] ?? null);
              if (!c || c.closedByServer) break;
              const time = h.clock.now + MAX_CLOCK_SKEW_MS + cmd.aheadBy;
              const o = { ...build(cmd.spec, c.userId), opId: skewIds(), actor: c.userId, hlc: formatHlc({ time, counter: 0, node: 'fast-clock' }) } as Op;
              const head = engine.seq;
              c.ops(o);
              const r = replyOf(c, o.opId);
              if (r && !(r.t === 'reject' && r.code === 'clock-skew')) fail(`an op ${MAX_CLOCK_SKEW_MS + cmd.aheadBy} ms ahead got ${JSON.stringify(r)}`);
              if (engine.seq !== head) fail('an op stamped too far ahead was committed');
              break;
            }
            case 'resend': {
              const c = (active = clients[cmd.who] ?? null);
              const ops = sent[cmd.who] ?? [];
              const o = ops[cmd.pick % Math.max(ops.length, 1)];
              if (!c || c.closedByServer || !o) break;
              const before = c.result(o.opId);
              c.ops(o);
              const r = replyOf(c, o.opId);
              // Applied and suggested outcomes are never pruned: a resend gets the same answer.
              if (r && before && before.t !== 'reject' && JSON.stringify(r) !== JSON.stringify(before)) {
                fail(`resend of ${o.opId} got ${JSON.stringify(r)} after ${JSON.stringify(before)}`);
              }
              break;
            }
            case 'prune': {
              const floor = engine.historyFloor;
              const target = floor + (cmd.pick % (engine.seq - floor + 1));
              if (engine.pruneHistory({ seq: target }) !== target) fail(`pruneHistory did not move the floor to ${target}`);
              const first = h.store.log()[0];
              if (first && first.seq < target) fail(`the store kept commit ${first.seq} below the floor ${target}`);
              break;
            }
            case 'tick': {
              h.clock.now += cmd.ms;
              break;
            }
            case 'undo': {
              const c = (active = clients[cmd.who] ?? null);
              const ids = mine[cmd.who] ?? [];
              const target = ids[cmd.pick % Math.max(ids.length, 1)];
              if (!c || c.closedByServer || !target) break;
              const prior = engine.outcome(target);
              const behindFloor = prior !== undefined && prior.kind !== 'rejected' && prior.seq <= engine.historyFloor;
              const u = undoIds();
              c.undo(target, u);
              mine[cmd.who]?.push(u);
              const r = replyOf(c, u);
              if (r && behindFloor && !(r.t === 'reject' && r.code === 'not-found')) fail(`undo of an op at or below the history floor got ${JSON.stringify(r)}`);
              break;
            }
            case 'decide': {
              const c = (active = clients[cmd.who] ?? null);
              if (!c || c.closedByServer || !c.state) break;
              const open = Object.values(c.state.suggestions).filter((s) => s.status === 'pending');
              const s = open[cmd.pick % Math.max(open.length, 1)];
              if (s) c.ops(op({ type: 'suggestion.decide', id: s.id, status: cmd.status }, c.userId));
              break;
            }
            case 'disconnect': {
              const c = (active = clients[cmd.who] ?? null);
              if (!c) break;
              c.conn.close();
              offline[cmd.who] = c;
              clients[cmd.who] = null;
              break;
            }
            case 'reconnect': {
              const prev = offline[cmd.who] ?? clients[cmd.who];
              if (!prev) break;
              clients[cmd.who]?.conn.close();
              const c = born(new FakeClient(engine, prev.userId, undefined, prev));
              c.hello();
              clients[cmd.who] = c;
              offline[cmd.who] = null;
              break;
            }
            case 'day': {
              h.clock.day = DAY2;
              if (cmd.refresh) engine.refreshDay();
              break;
            }
            case 'hibernate': {
              engine = new TreeEngine({
                ...h.store.engineOptions(1000),
                store: h.store,
                loader: h.store,
                today: () => h.clock.day,
                now: () => h.clock.now,
                newId: uuidGen(0xd0d0),
                hooks,
                rejectInapplicableSuggestions: DRY_RUN,
                limits,
                random,
              });
              const woken = engine;
              clients = clients.map((c) => (c && !c.closedByServer ? born(c.rehydrate(woken)) : c));
              break;
            }
          }
          if (engine.internalErrors.length) fail(`internal error: ${String(engine.internalErrors[0])}`);
          if (active) {
            const minutes = 1 + (h.clock.now - (opened.get(active) ?? h.clock.now)) / 60_000;
            const budget = limits.maxRejectedPerMinute * minutes;
            if ((recorded.get(active) ?? 0) > budget + 1e-9) fail(`${active.userId}'s connection stored ${recorded.get(active)} rejections, over its budget of ${budget}`);
            // Every op or undo answered was admitted from the op bucket.
            const answered = active.inbox.filter((m) => m.t === 'ack' || m.t === 'reject' || m.t === 'suggested').length;
            if (answered > limits.maxOpsPerMinute * minutes + 1e-9) fail(`${active.userId}'s connection had ${answered} ops answered, over its budget`);
          }
          active = null;
          if (limits.maxRejectionsPerActor !== Number.POSITIVE_INFINITY) {
            const perActor = new Map<string, number>();
            for (const r of h.store.outcomes.values()) if (r.actor !== null && r.outcome.kind === 'rejected') perActor.set(r.actor, (perActor.get(r.actor) ?? 0) + 1);
            for (const [actor, n] of perActor) if (n > limits.maxRejectionsPerActor) fail(`${actor} has ${n} stored rejections`);
          }
          if (STRICT) {
            const closure = infos.find((i) => i.reason === 'mismatch' || i.reason === 'apply-failed');
            if (closure) fail(`${closure.reason} for ${closure.userId} at ${JSON.stringify(closure.entry)}`);
          }
          for (const c of clients) {
            if (!c || c.closedByServer) continue;
            if (c.problems.length) fail(`${c.userId}: ${c.problems.join('; ')}`);
            // A client whose state the engine has not touched since a day change may still hold the old day's copy.
            const today = h.clock.day;
            if (c.lastMeta?.day === dayKey(today)) {
              if (!converged(engine, c, today)) fail(`${c.userId} diverged at seq ${engine.seq} (client seq ${c.seq})`);
            } else if (c.seq !== engine.seq) fail(`${c.userId} is behind: ${c.seq} < ${engine.seq}`);
          }
        }
        // At the end, after a day refresh, everyone connected is converged.
        engine.refreshDay();
        for (const c of clients) if (c && !c.closedByServer && !converged(engine, c, h.clock.day)) fail(`${c.userId} not converged at the end`);
        for (const i of infos) {
          totals[i.reason] = (totals[i.reason] ?? 0) + 1;
          if (i.reason === 'visibility' && i.entry && !opAffectsVisibility(bodyOf(i.entry))) unexpected.push(`visibility snapshot for ${i.entry.type}`);
          if (i.reason === 'mismatch' || i.reason === 'apply-failed') unexpected.push(`${i.reason} for ${i.userId} at entry ${JSON.stringify(i.entry)}`);
        }
        opsSent += engine.stats.ops;
        commits += h.store.seq;
        for (const c of [...clients, ...offline]) {
          const err = c?.inbox.find((m) => m.t === 'error');
          if (err?.t === 'error') errors[err.code] = (errors[err.code] ?? 0) + 1;
        }
      }),
      { numRuns: RUNS },
    );
    if (process.env.ENGINE_TALLY) console.log({ totals, opsSent, commits, errors });
    // The budgets are drawn small often enough that some connections run out.
    expect(errors['rate-limited'] ?? 0).toBeGreaterThan(0);
    expect(unexpected.slice(0, 5).join('\n')).toBe('');
    expect(commits).toBeGreaterThan(RUNS * 2);
    expect(opsSent).toBeGreaterThan(commits);
    const reasons: SnapshotReason[] = ['visibility', 'catch-up', 'hello'];
    for (const r of reasons) expect(totals[r] ?? 0).toBeGreaterThan(0);
  }, 300_000);
});
