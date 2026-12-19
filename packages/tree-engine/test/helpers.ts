import {
  applyOp,
  applyOps,
  emptyTree,
  formatHlc,
  parseHlc,
  projectState,
  type Name,
  type Op,
  type OpBody,
  type Person,
  type Role,
  type SeqOp,
  type TreeState,
  type UserId,
} from '@ft/core';
import {
  PROTOCOL_VERSION,
  SnapshotAssembler,
  encodeMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from '@ft/api-contract';
import {
  MemoryTreeStore,
  TreeEngine,
  bodyOf,
  jsonEqual,
  type ConnectionMeta,
  type EngineConnection,
  type Today,
  type TreeEngineOptions,
} from '../src/index';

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

export const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  sex: 'unknown',
  living: 'living',
  createdBy: OWNER,
  createdAt: NOW,
  ...extra,
});

export const name = (id: string, personId: string, given: string): Name => ({
  id,
  personId,
  kind: 'birth',
  script: 'Latn',
  parts: [{ type: 'given', value: given }],
  primary: false,
});

export const putPerson = (id: string, extra: Partial<Person> = {}): OpBody => ({ type: 'entity.put', entity: 'person', value: person(id, extra) });
export const putName = (id: string, personId: string, given: string): OpBody => ({ type: 'entity.put', entity: 'name', value: name(id, personId, given) });
export const patchPerson = (id: string, patch: Partial<Omit<Person, 'id'>>): OpBody => ({ type: 'entity.patch', entity: 'person', id, patch });
export const putNote = (id: string, personId: string, body: string, author: UserId = OWNER): OpBody => ({
  type: 'entity.put',
  entity: 'note',
  value: { id, personId, body, authorUserId: author, createdAt: NOW },
});

/** A tree with one member per role and two people with names (p1 "Ravi", p2 "Asha"). */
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

let opCounter = 0;
const opIds = uuidGen(0xabc);

/** An op authored by `actor` at `time` (unique opId). */
export function op(body: OpBody, actor: UserId = OWNER, time = NOW + ++opCounter): Op {
  return { ...body, opId: opIds(), actor, hlc: formatHlc({ time, counter: 0, node: `n-${actor}` }) } as Op;
}

export function contextOfOp(o: Op): { actor: UserId; now: number } {
  return { actor: o.actor, now: parseHlc(o.hlc).time };
}

export interface Harness {
  engine: TreeEngine;
  store: MemoryTreeStore;
  clock: { day: Today; now: number };
}

/** An engine over a recording MemoryTreeStore, with a controllable day and clock. */
export function harness(opts: Partial<TreeEngineOptions> & { initial?: TreeState } = {}): Harness {
  const initial = opts.initial ?? initialTree();
  const clock = { day: TODAY, now: NOW + 10_000_000 };
  const store = new MemoryTreeStore(initial, 0, clock.day);
  const engine = new TreeEngine({
    state: initial,
    seq: 0,
    headDay: clock.day,
    store,
    loader: store,
    today: () => clock.day,
    now: () => clock.now,
    newId: uuidGen(0xdef),
    ...opts,
  });
  return { engine, store, clock };
}

/**
 * A client as the engine sees it over the wire: every message is encoded and
 * parsed with the wire contract, chunked snapshots are assembled, and ops are
 * applied to the local copy with core. `problems` collects anything that would
 * break a real client (gaps, ops that do not apply, assembly errors).
 */
export class FakeClient {
  state: TreeState | null = null;
  seq = 0;
  role: Role | null = null;
  readonly inbox: ServerMessage[] = [];
  readonly problems: string[] = [];
  readonly results = new Map<string, ServerMessage>();
  closedByServer = false;
  lastMeta: ConnectionMeta | null = null;
  conn: EngineConnection;
  private readonly assembler = new SnapshotAssembler();

  constructor(
    engine: TreeEngine,
    readonly userId: UserId,
    restoreFrom?: ConnectionMeta,
    copyFrom?: Pick<FakeClient, 'state' | 'seq' | 'role'>,
  ) {
    if (copyFrom) {
      this.state = copyFrom.state;
      this.seq = copyFrom.seq;
      this.role = copyFrom.role;
    }
    const sink = {
      send: (msg: ServerMessage, raw?: string) => this.deliver(msg, raw),
      close: () => {
        this.closedByServer = true;
      },
      meta: (m: ConnectionMeta) => {
        this.lastMeta = structuredClone(m);
      },
    };
    this.conn = restoreFrom ? engine.restore(restoreFrom, sink) : engine.connect(userId, sink);
    if (restoreFrom) this.lastMeta = structuredClone(restoreFrom);
  }

  /** Re-attaches this client to `engine` (a rebuilt one) from its last metadata, as after hibernation. */
  rehydrate(engine: TreeEngine): FakeClient {
    if (!this.lastMeta) throw new Error('no metadata to restore');
    return new FakeClient(engine, this.userId, this.lastMeta, this);
  }

  send(msg: ClientMessage): void {
    const enc = encodeMessage(msg);
    if (!enc.ok) throw new Error(`client message too large: ${enc.message}`);
    this.conn.receiveRaw(enc.raw);
  }

  hello(lastSeq: number | null = this.state ? this.seq : null): void {
    this.send({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq, clientId: `c-${this.userId}` });
  }

  ops(...ops: Op[]): void {
    this.send({ t: 'ops', ops });
  }

  undo(opId: string, undoOpId: string): void {
    this.send({ t: 'undo', opId, undoOpId });
  }

  take(): ServerMessage[] {
    return this.inbox.splice(0);
  }

  /** The reply (ack / suggested / reject) to an op or undo id. */
  result(opId: string): ServerMessage | undefined {
    return this.results.get(opId);
  }

  private deliver(msg: ServerMessage, raw?: string): void {
    const enc = encodeMessage(msg);
    if (!enc.ok) {
      this.problems.push(`server message too large: ${enc.message}`);
      return;
    }
    if (raw !== undefined && raw !== enc.raw) this.problems.push('raw text does not match the message');
    const parsed = parseServerMessage(enc.raw);
    if (!parsed.ok) {
      this.problems.push(`unparseable server message: ${parsed.error.message}`);
      return;
    }
    const m = parsed.msg;
    this.inbox.push(m);
    const step = this.assembler.push(m);
    if (step.status === 'pending') return;
    if (step.status === 'error') {
      this.problems.push(`snapshot assembly: ${step.error.code} ${step.error.message}`);
      return;
    }
    const full = step.msg;
    switch (full.t) {
      case 'welcome':
        this.role = full.role;
        return;
      case 'snapshot':
        this.state = full.state;
        this.seq = full.seq;
        return;
      case 'ops':
        for (const o of full.ops) this.apply(o);
        return;
      case 'ack':
      case 'reject':
      case 'suggested':
        this.results.set(full.opId, full);
        return;
      default:
        return;
    }
  }

  private apply(o: SeqOp): void {
    if (!this.state) {
      this.problems.push(`op ${o.seq} before any snapshot`);
      return;
    }
    if (o.seq !== this.seq + 1) {
      this.problems.push(`gap: got ${o.seq} after ${this.seq}`);
      return;
    }
    try {
      this.state = applyOp(this.state, bodyOf(o), contextOfOp(o)).state;
      this.seq = o.seq;
    } catch (err) {
      this.problems.push(`op ${o.seq} (${o.type}) does not apply: ${(err as Error).message}`);
    }
  }
}

/** Whether the client holds exactly its projection of the engine's head. */
export function converged(engine: TreeEngine, c: FakeClient, today: Today = TODAY): boolean {
  return c.seq === engine.seq && c.state !== null && jsonEqual(c.state, projectState(engine.state, c.userId, today));
}

export { jsonEqual };
