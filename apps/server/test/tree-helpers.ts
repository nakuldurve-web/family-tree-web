/**
 * Helpers for tree tests: creating trees through the API, opening sync
 * WebSockets through the Worker (SELF.fetch with Upgrade), driving a raw socket
 * or a real @ft/sync SyncClient over WebSocketTransport, and reaching into a
 * TreeDO (runInDurableObject) for setup and inspection. All data is fictional.
 */
import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { expect, vi } from 'vitest';
import { formatHlc, type Member, type Op, type OpBody, type Person, type Role, type TreeState } from '@ft/core';
import {
  PROTOCOL_VERSION,
  SnapshotAssembler,
  encodeMessage,
  parseServerMessage,
  syncPath,
  syncProtocols,
  type ClientMessage,
  type RouteRequest,
  type ServerMessage,
} from '@ft/api-contract';
import { MemoryStorage, SyncClient, WebSocketTransport, type SyncStorage, type WebSocketLike } from '@ft/sync';
import type { Outcome, TreeEngine } from '@ft/tree-engine';
import type { TreeDO } from '../src/tree-do';
import { APP_ORIGIN, BASE, call, type SignedIn } from './helpers';

export const WAIT = { timeout: 5000, interval: 5 };

let treeCounter = 0;

/** Creates a tree through the API and returns its id. */
export async function createTree(owner: SignedIn, body: Partial<RouteRequest<'createTree'>> = {}): Promise<string> {
  treeCounter += 1;
  const res = await call('createTree', {
    auth: owner.web,
    body: { name: `Fictional family ${treeCounter}`, packs: ['india'], defaultVariant: 'india/mr', ...body },
  });
  return res.ok().treeId;
}

export function stubOf(treeId: string): DurableObjectStub<TreeDO> {
  return env.TREE.get(env.TREE.idFromName(treeId));
}

/** What tests reach inside a TreeDO (private members, by name). */
export interface DOInternals {
  engine: TreeEngine | null;
  ctx: DurableObjectState;
  /** Commit records read from SQLite through the engine's loader. */
  loaderReads: number;
  flush(force?: boolean): Promise<void>;
  writeMirror(payload: unknown): Promise<void>;
}

export async function inside<R>(treeId: string, fn: (d: DOInternals) => R | Promise<R>): Promise<R> {
  return runInDurableObject(stubOf(treeId), (instance: TreeDO) => fn(instance as unknown as DOInternals));
}

export async function engineOf<R>(treeId: string, fn: (e: TreeEngine) => R): Promise<R> {
  return inside(treeId, (d) => {
    if (!d.engine) throw new Error('tree not initialised');
    return fn(d.engine);
  });
}

/** Adds a member the way an accepted invite will (a server op), then waits for the D1 mirror. */
export async function addMember(treeId: string, user: SignedIn | string, role: Role, extra: Partial<Member> = {}): Promise<Outcome> {
  const userId = typeof user === 'string' ? user : user.user.id;
  const outcome = await engineOf(treeId, (e) =>
    e.submitServerOp({ type: 'member.put', member: { userId, role, joinedAt: Date.now(), ...extra } }, { actor: userId }),
  );
  await inside(treeId, (d) => d.flush());
  return outcome;
}

/** A server op on the tree (for setup), attributed to `actor`. */
export async function serverOp(treeId: string, actor: string, body: OpBody): Promise<Outcome> {
  return engineOf(treeId, (e) => e.submitServerOp(body, { actor }));
}

export async function membershipRow(treeId: string, userId: string) {
  return env.DB.prepare('SELECT role, person_id, updated_seq, removed_at FROM memberships WHERE tree_id = ? AND user_id = ?')
    .bind(treeId, userId)
    .first<{ role: string; person_id: string | null; updated_seq: number; removed_at: number | null }>();
}

/** An op as a raw client would send it (fresh opId, HLC from the wall clock). */
export function rawOp(body: OpBody, actor: string, opId: string = crypto.randomUUID()): Op {
  return { ...body, opId, actor, hlc: formatHlc({ time: Date.now(), counter: 0, node: 'raw' }) } as Op;
}

// ───────────── WebSocket upgrades ─────────────

export interface UpgradeOptions {
  /** 'web' (cookie + app Origin, default), 'native' (bearer subprotocol, no Origin) or none. */
  as?: 'web' | 'native' | 'none';
  /** Override the Origin header (null: none). */
  origin?: string | null;
  /** Override the offered subprotocols (null: none). */
  protocols?: string[] | null;
  headers?: Record<string, string>;
  /** Extra query string. */
  query?: string;
}

export function syncUrl(treeId: string, query = ''): string {
  return `${BASE}${syncPath(treeId)}${query}`;
}

export function upgradeHeaders(who: SignedIn | null, opts: UpgradeOptions = {}): Record<string, string> {
  const as = who ? (opts.as ?? 'web') : 'none';
  const headers: Record<string, string> = { Upgrade: 'websocket' };
  if (as === 'web' && who) {
    headers.Cookie = who.cookie;
    headers.Origin = APP_ORIGIN;
    headers['Sec-WebSocket-Protocol'] = syncProtocols().join(', ');
  } else if (as === 'native' && who) {
    headers['Sec-WebSocket-Protocol'] = syncProtocols(who.token).join(', ');
  }
  if (opts.origin === null) delete headers.Origin;
  else if (opts.origin !== undefined) headers.Origin = opts.origin;
  if (opts.protocols === null) delete headers['Sec-WebSocket-Protocol'];
  else if (opts.protocols !== undefined) headers['Sec-WebSocket-Protocol'] = opts.protocols.join(', ');
  return { ...headers, ...opts.headers };
}

/** The raw upgrade response (101 with a webSocket, or an error). */
export async function upgrade(treeId: string, who: SignedIn | null, opts: UpgradeOptions = {}): Promise<Response> {
  return SELF.fetch(syncUrl(treeId, opts.query), { headers: upgradeHeaders(who, opts) });
}

/** A sync socket driven message by message. */
export class RawSocket {
  readonly frames: string[] = [];
  readonly messages: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  private cursor = 0;

  private constructor(
    readonly ws: WebSocket,
    readonly response: Response,
  ) {
    ws.addEventListener('message', (e) => {
      const text = typeof e.data === 'string' ? e.data : '<binary>';
      this.frames.push(text);
      const r = parseServerMessage(text);
      if (!r.ok) throw new Error(`server sent an invalid frame: ${r.error.message}`);
      this.messages.push(r.msg);
    });
    ws.addEventListener('close', (e) => {
      this.closed = { code: e.code, reason: e.reason };
    });
    ws.accept();
  }

  static async open(treeId: string, who: SignedIn, opts: UpgradeOptions = {}): Promise<RawSocket> {
    const res = await upgrade(treeId, who, opts);
    if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade refused: ${res.status} ${await res.text()}`);
    return new RawSocket(res.webSocket, res);
  }

  /** Wraps a 101 response (e.g. from the TreeDO's sync endpoint called directly). */
  static fromResponse(res: Response): RawSocket {
    if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade refused: ${res.status}`);
    return new RawSocket(res.webSocket, res);
  }

  send(msg: ClientMessage): void {
    const enc = encodeMessage(msg);
    if (!enc.ok) throw new Error(enc.message);
    this.ws.send(enc.raw);
  }

  /** The next message (after those already taken) matching `pred`. */
  async next(pred: (m: ServerMessage) => boolean = () => true, timeout = 5000): Promise<ServerMessage> {
    let found: ServerMessage | undefined;
    await vi.waitFor(
      () => {
        for (let i = this.cursor; i < this.messages.length; i++) {
          const m = this.messages[i] as ServerMessage;
          if (pred(m)) {
            found = m;
            this.cursor = i + 1;
            return;
          }
        }
        throw new Error(`no matching message yet (have ${this.messages.map((m) => m.t).join(',')})`);
      },
      { timeout, interval: 5 },
    );
    return found as ServerMessage;
  }

  /** Sends hello and returns the welcome and the (assembled) snapshot or the ops that followed. */
  async hello(lastSeq: number | null = null, clientId = 'raw-client'): Promise<{ welcome: Extract<ServerMessage, { t: 'welcome' }>; state?: TreeState; seq: number }> {
    this.send({ t: 'hello', protocol: PROTOCOL_VERSION, lastSeq, clientId });
    const welcome = (await this.next((m) => m.t === 'welcome' || m.t === 'error')) as Extract<ServerMessage, { t: 'welcome' }>;
    if ((welcome as ServerMessage).t === 'error') throw new Error(`hello refused: ${JSON.stringify(welcome)}`);
    if (lastSeq !== null && lastSeq === welcome.seq) return { welcome, seq: welcome.seq };
    const assembler = new SnapshotAssembler();
    for (;;) {
      const m = await this.next();
      if (m.t === 'ops') {
        const last = m.ops[m.ops.length - 1];
        if (last && last.seq >= welcome.seq) return { welcome, seq: last.seq };
        continue;
      }
      const step = assembler.push(m);
      if (step.status === 'pending') continue;
      if (step.status === 'error') throw new Error(`snapshot: ${step.error.message}`);
      if (step.msg.t === 'snapshot') return { welcome, state: step.msg.state, seq: step.msg.seq };
    }
  }

  async waitClosed(timeout = 5000): Promise<{ code: number; reason: string }> {
    await vi.waitFor(() => expect(this.closed).not.toBeNull(), { timeout, interval: 5 });
    return this.closed as { code: number; reason: string };
  }

  close(): void {
    try {
      this.ws.close(1000, 'done');
    } catch {
      // already closed
    }
  }
}

// ───────────── SyncClient over real WebSockets ─────────────

export interface LiveClient {
  client: SyncClient;
  transport: WebSocketTransport;
  /** Every frame the client's sockets received, in order. */
  frames: string[];
  /** Upgrade attempts made. */
  sockets: WebSocket[];
  stop(): void;
}

let nodeCounter = 0;

/** A real SyncClient for `who`, connected through the Worker with WebSocketTransport. */
export async function liveClient(
  treeId: string,
  who: SignedIn,
  opts: { as?: 'web' | 'native'; storage?: SyncStorage; start?: boolean } = {},
): Promise<LiveClient> {
  nodeCounter += 1;
  const frames: string[] = [];
  const sockets: WebSocket[] = [];
  const as = opts.as ?? 'web';
  const transport = new WebSocketTransport({
    url: syncUrl(treeId).replace(/^http/, 'ws'),
    protocols: as === 'native' ? syncProtocols(who.token) : syncProtocols(),
    createSocket: async (_url, protocols) => {
      const headers = upgradeHeaders(who, { as, protocols });
      const res = await SELF.fetch(syncUrl(treeId), { headers });
      if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade refused: ${res.status} ${await res.text()}`);
      const ws = res.webSocket;
      sockets.push(ws);
      ws.addEventListener('message', (e) => {
        frames.push(typeof e.data === 'string' ? e.data : '<binary>');
      });
      ws.accept();
      return ws as unknown as WebSocketLike;
    },
    reconnect: { initialDelayMs: 20, maxDelayMs: 200 },
    pingIntervalMs: 0,
  });
  const client = new SyncClient({
    treeId,
    userId: who.user.id,
    nodeId: `node-${nodeCounter}`,
    storage: opts.storage ?? new MemoryStorage(),
    transport,
  });
  if (opts.start !== false) await client.start();
  return { client, transport, frames, sockets, stop: () => client.stop() };
}

/** Waits until a live client is open, synced and has nothing pending. */
export async function settled(c: LiveClient, seq?: number): Promise<void> {
  await vi.waitFor(() => {
    expect(c.client.status).toBe('open');
    expect(c.client.synced).toBe(true);
    expect(c.client.pending).toEqual([]);
    if (seq !== undefined) expect(c.client.seq).toBe(seq);
  }, WAIT);
}

export async function headSeq(treeId: string): Promise<number> {
  return engineOf(treeId, (e) => e.seq);
}

export async function projectedFor(treeId: string, userId: string): Promise<TreeState> {
  return engineOf(treeId, (e) => e.projectedState(userId));
}

/** UTF-8 bytes of a frame. */
export function frameBytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

// ───────────── people and audit (stage 3) ─────────────

export interface PersonSpec {
  given?: string;
  surname?: string;
  /** A birth event in this year (a recent year makes a minor). */
  birthYear?: number;
  privacy?: Person['privacy'];
  placeholder?: boolean;
  living?: Person['living'];
}

/** Adds a fictional person (with a name and, optionally, a birth event) as one server op by `actor`. */
export async function addPerson(treeId: string, actor: string, id: string, spec: PersonSpec = {}): Promise<Outcome> {
  const now = Date.now();
  const ops: OpBody[] = [
    {
      type: 'entity.put',
      entity: 'person',
      value: {
        id,
        sex: 'female',
        living: spec.living ?? 'living',
        createdBy: actor,
        createdAt: now,
        ...(spec.privacy ? { privacy: spec.privacy } : {}),
        ...(spec.placeholder ? { placeholder: true } : {}),
      },
    },
  ];
  if (spec.given !== undefined || spec.surname !== undefined) {
    const parts = [
      ...(spec.given !== undefined ? [{ type: 'given' as const, value: spec.given }] : []),
      ...(spec.surname !== undefined ? [{ type: 'surname' as const, value: spec.surname }] : []),
    ];
    ops.push({ type: 'entity.put', entity: 'name', value: { id: `${id}-name`, personId: id, kind: 'birth', script: 'Latn', parts, primary: true } });
  }
  if (spec.birthYear !== undefined) {
    ops.push({ type: 'entity.put', entity: 'event', value: { id: `${id}-birth`, personId: id, type: 'birth', date: { parts: { calendar: 'gregorian', year: spec.birthYear, month: 1, day: 1 } } } });
  }
  return serverOp(treeId, actor, { type: 'batch', ops });
}

export interface AuditRow {
  at: number;
  actor_user_id: string | null;
  tree_id: string | null;
  action: string;
  detail_json: string;
}

/** Audit rows of an action (optionally for one tree), oldest first. */
export async function auditRows(action: string, treeId?: string): Promise<AuditRow[]> {
  const sql = treeId === undefined ? 'SELECT at, actor_user_id, tree_id, action, detail_json FROM audit_log WHERE action = ? ORDER BY id' : 'SELECT at, actor_user_id, tree_id, action, detail_json FROM audit_log WHERE action = ? AND tree_id = ? ORDER BY id';
  const stmt = env.DB.prepare(sql);
  const r = await (treeId === undefined ? stmt.bind(action) : stmt.bind(action, treeId)).all<AuditRow>();
  return r.results;
}

/** Commit sources and actors of a tree's op log, in seq order. */
export async function commitLog(treeId: string): Promise<{ seq: number; source: string; actor: string | null; type: string }[]> {
  return inside(treeId, (d) =>
    d.ctx.storage.sql
      .exec<{ seq: number; source: string; actor: string | null; json: string }>('SELECT seq, source, actor, json FROM commits ORDER BY seq')
      .toArray()
      .map((r) => ({ seq: r.seq, source: r.source, actor: r.actor, type: r.json ? (JSON.parse(r.json) as { entry: { type: string } }).entry.type : '?' })),
  );
}
