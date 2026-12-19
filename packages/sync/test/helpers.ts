import {
  emptyTree,
  applyOps,
  formatHlc,
  projectState,
  type LifeEvent,
  type Name,
  type Op,
  type OpBody,
  type ParentLink,
  type Person,
  type Role,
  type SeqOp,
  type TreeState,
  type Union,
  type UserId,
} from '@ft/core';
import type { ClientMessage, ServerMessage } from '@ft/api-contract';
import { MemoryStorage, SyncClient, type PersistedTree, type SyncEvent, type SyncStorage, type Transport, type TransportStatus } from '../src/index';
import { LoopbackTransport, ReferenceServer, flushAll, type LoopbackOptions, type Today } from '../src/testing';

export const TREE = 'tree-1';
export const NOW = 1_700_000_000_000;
export const TODAY: Today = { year: 2026, month: 12, day: 19 };
export const OWNER = 'u-owner';
export const ADMIN = 'u-admin';
export const EDITOR = 'u-editor';
export const CONTRIB = 'u-contrib';
export const VIEWER = 'u-viewer';

/** Deterministic RFC 4122-shaped UUIDs: `<prefix as 8 hex>-0000-4000-8000-<counter>`. */
export function uuidGen(prefix: number): () => string {
  let n = 0;
  const head = prefix.toString(16).padStart(8, '0').slice(-8);
  return () => `${head}-0000-4000-8000-${(n++).toString(16).padStart(12, '0')}`;
}

/** A clock that moves forward by `step` ms per read. */
export function steppingClock(start = NOW, step = 1000): () => number {
  let t = start;
  return () => (t += step);
}

export const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  sex: 'unknown',
  living: 'living',
  createdBy: OWNER,
  createdAt: NOW,
  ...extra,
});

export const name = (id: string, personId: string, given: string, extra: Partial<Name> = {}): Name => ({
  id,
  personId,
  kind: 'birth',
  script: 'Latn',
  parts: [{ type: 'given', value: given }],
  primary: false,
  ...extra,
});

export const link = (id: string, childId: string, parentId: string, extra: Partial<ParentLink> = {}): ParentLink => ({
  id,
  childId,
  parentId,
  kind: 'birth',
  ...extra,
});

export const union = (id: string, a: string, b: string, extra: Partial<Union> = {}): Union => ({
  id,
  partners: [a, b],
  kind: 'marriage',
  status: 'current',
  ...extra,
});

export const event = (id: string, personId: string, type: LifeEvent['type'], extra: Partial<LifeEvent> = {}): LifeEvent => ({
  id,
  personId,
  type,
  ...extra,
});

export const putPerson = (id: string, extra: Partial<Person> = {}): OpBody => ({ type: 'entity.put', entity: 'person', value: person(id, extra) });
export const putName = (id: string, personId: string, given: string): OpBody => ({
  type: 'entity.put',
  entity: 'name',
  value: name(id, personId, given),
});
export const patchPerson = (id: string, patch: Partial<Omit<Person, 'id'>>): OpBody => ({ type: 'entity.patch', entity: 'person', id, patch });

/** A tree with one member per role and a few people (p1, p2 with names). */
export function initialTree(): TreeState {
  const members: Array<[UserId, Role]> = [
    [ADMIN, 'admin'],
    [EDITOR, 'editor'],
    [CONTRIB, 'contributor'],
    [VIEWER, 'viewer'],
  ];
  const bodies: OpBody[] = [
    ...members.map(([userId, role]): OpBody => ({ type: 'member.put', member: { userId, role, joinedAt: NOW } })),
    putPerson('p1', { sex: 'male' }),
    putPerson('p2', { sex: 'female' }),
    putName('n1', 'p1', 'Ravi'),
    putName('n2', 'p2', 'Asha'),
  ];
  return applyOps(emptyTree({ name: 'Test tree' }, OWNER, NOW, 'Owner'), bodies, { actor: OWNER, now: NOW }).state;
}

export function projected(state: TreeState, user: UserId): TreeState {
  return projectState(state, user, TODAY);
}

/** A hand-made Op (for scripted server messages). */
export function makeOp(body: OpBody, opId: string, actor: UserId = OWNER, time = NOW, node = 'srv'): Op {
  return { ...body, opId, actor, hlc: formatHlc({ time, counter: 0, node }) } as Op;
}

export function seqOp(body: OpBody, opId: string, seq: number, actor: UserId = OWNER, time = NOW): SeqOp {
  return { ...makeOp(body, opId, actor, time), seq } as SeqOp;
}

// ───────────── scripted transport ─────────────

/** A Transport driven by the test: records what the client sends and injects server messages. */
export class ScriptedTransport implements Transport {
  status: TransportStatus = 'closed';
  readonly sent: ClientMessage[] = [];
  connectCalls = 0;
  closeCalls = 0;
  private readonly msgCbs = new Set<(m: ServerMessage) => void>();
  private readonly statusCbs = new Set<(s: TransportStatus) => void>();

  connect(): void {
    this.connectCalls++;
  }

  close(): void {
    this.closeCalls++;
    this.setStatus('closed');
  }

  send(msg: ClientMessage): void {
    if (this.status !== 'open') throw new Error('send while not open');
    this.sent.push(structuredClone(msg));
  }

  onMessage(cb: (m: ServerMessage) => void): () => void {
    this.msgCbs.add(cb);
    return () => this.msgCbs.delete(cb);
  }

  onStatus(cb: (s: TransportStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => this.statusCbs.delete(cb);
  }

  setStatus(s: TransportStatus): void {
    this.status = s;
    for (const cb of [...this.statusCbs]) cb(s);
  }

  emit(msg: ServerMessage): void {
    for (const cb of [...this.msgCbs]) cb(msg);
  }

  /** Sent messages of one kind. */
  sentOf<T extends ClientMessage['t']>(t: T): Array<Extract<ClientMessage, { t: T }>> {
    return this.sent.filter((m): m is Extract<ClientMessage, { t: T }> => m.t === t);
  }

  clearSent(): void {
    this.sent.length = 0;
  }
}

export interface ScriptedSetup {
  client: SyncClient;
  transport: ScriptedTransport;
  storage: MemoryStorage;
  events: SyncEvent[];
}

export async function scripted(opts: { user?: UserId; storage?: MemoryStorage; open?: boolean } = {}): Promise<ScriptedSetup> {
  const transport = new ScriptedTransport();
  const storage = opts.storage ?? new MemoryStorage();
  const client = new SyncClient({
    treeId: TREE,
    userId: opts.user ?? OWNER,
    nodeId: 'dev-1',
    storage,
    transport,
    now: steppingClock(),
    newOpId: uuidGen(1),
  });
  const events: SyncEvent[] = [];
  client.subscribe((e) => events.push(e));
  await client.start();
  if (opts.open ?? true) transport.setStatus('open');
  return { client, transport, storage, events };
}

/** Delivers a snapshot of `state` at `seq` through a scripted transport. */
export function sendSnapshot(t: ScriptedTransport, state: TreeState, seq: number): void {
  t.emit({ t: 'snapshot', seq, state });
}

// ───────────── loopback setups ─────────────

export interface Peer {
  user: UserId;
  client: SyncClient;
  transport: LoopbackTransport;
  /** The device's store; it outlives client instances (restarts). */
  storage: MemoryStorage;
  events: SyncEvent[];
  /**
   * Simulates the app being killed: the client stops and can never write to the
   * store again, so whatever it had not saved yet is lost (a plain stop() keeps
   * its scheduled saves running, which a dead process could not do).
   */
  crash(): void;
}

/** One client instance's access to the device store; a crash cuts it off. */
class InstanceStorage implements SyncStorage {
  alive = true;
  constructor(
    private readonly inner: MemoryStorage,
    /** Number of load() calls that fail (a transient read error) before reads work. */
    private failLoads = 0,
  ) {}

  async load(treeId: string): Promise<PersistedTree | null> {
    if (this.failLoads > 0) {
      this.failLoads--;
      throw new Error('transient read error');
    }
    return this.inner.load(treeId);
  }

  async save(treeId: string, data: PersistedTree): Promise<void> {
    if (this.alive) await this.inner.save(treeId, data);
  }
}

export interface Net {
  server: ReferenceServer;
  peers: Peer[];
  flush(): void;
}

let deviceCounter = 0;

export async function network(
  users: UserId[],
  opts: { initial?: TreeState; loopback?: Partial<LoopbackOptions> } = {},
): Promise<Net> {
  const server = new ReferenceServer({ today: TODAY, newId: uuidGen(0xfffffff0) });
  server.createTree(TREE, opts.initial ?? initialTree());
  const peers: Peer[] = [];
  for (const [i, user] of users.entries()) {
    peers.push(await peer(server, user, i + 1, { loopback: opts.loopback }));
  }
  const net: Net = {
    server,
    peers,
    flush: () => {
      flushAll(net.peers.map((p) => p.transport));
    },
  };
  return net;
}

export async function peer(
  server: ReferenceServer,
  user: UserId,
  index: number,
  opts: { storage?: MemoryStorage; transport?: LoopbackTransport; loopback?: Partial<LoopbackOptions>; start?: boolean; failLoads?: number } = {},
): Promise<Peer> {
  const transport = opts.transport ?? new LoopbackTransport(server, { treeId: TREE, userId: user, ...opts.loopback });
  const storage = opts.storage ?? new MemoryStorage();
  const access = new InstanceStorage(storage, opts.failLoads);
  const device = ++deviceCounter;
  const client = new SyncClient({
    treeId: TREE,
    userId: user,
    nodeId: `dev-${index}-${device}`,
    storage: access,
    transport,
    now: steppingClock(NOW, 1000 + index),
    newOpId: uuidGen(device),
  });
  const events: SyncEvent[] = [];
  client.subscribe((e) => events.push(e));
  if (opts.start ?? true) await client.start();
  const crash = (): void => {
    access.alive = false;
    client.stop();
  };
  return { user, client, transport, storage, events, crash };
}

// ───────────── sized ops ─────────────

const noteOf = (id: string, chars: number): OpBody => ({
  type: 'entity.put',
  entity: 'note',
  value: { id, personId: 'p1', body: 'x'.repeat(chars), authorUserId: OWNER, createdAt: NOW },
});

/**
 * A batch of note puts whose size, as measured by `measure`, is exactly `target`
 * bytes (note bodies are ASCII, so one character is one byte; MAX_STRING caps
 * each body at 10,000).
 */
export function batchOfSize(target: number, measure: (body: OpBody) => number): OpBody {
  const ops: OpBody[] = [];
  const batch = (extra: OpBody[]): OpBody => ({ type: 'batch', ops: [...ops, ...extra] });
  while (measure(batch([noteOf(`big${ops.length}`, 10_000), noteOf('last', 0)])) <= target) ops.push(noteOf(`big${ops.length}`, 10_000));
  const rest = target - measure(batch([noteOf('last', 0)]));
  if (rest < 0 || rest > 10_000) throw new Error(`cannot build a batch of ${target} bytes`);
  const out = batch([noteOf('last', rest)]);
  if (measure(out) !== target) throw new Error('batchOfSize miscounted');
  return out;
}
