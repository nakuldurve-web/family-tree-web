/**
 * TreeDO: the Durable Object that owns one tree (named by the tree id). It
 * hosts a TreeEngine over its SQLite storage (src/tree/store.ts) and serves:
 * - sync WebSockets (fetch at DO_SYNC_URL, from the Worker's sync route only,
 *   with the authenticated user in INTERNAL_USER_HEADER), with the Hibernation
 *   API: each socket's ConnectionMeta is its attachment and is restored into
 *   the engine whenever the object wakes;
 * - RPC from the Worker: init, summary, roleOf, setPlan, exportFor, destroy;
 *   invites (inviteCheck, invitePreview, memberStatus, acceptInvite), media
 *   (mediaReserve, mediaUploadBegin/End, mediaFor) and account deletion
 *   (removeUser). Changes they make are server ops (engine.submitServerOp):
 *   logged, broadcast and mirrored like any other commit;
 * - the alarm: the daily projection refresh, backup and media cleanup, retries
 *   of D1 mirror writes (the outbox), and finishing a deletion;
 * - account deletions that missed the tree: account deletion finds trees
 *   through the D1 memberships mirror, which can lag the tree. A mirror write
 *   that finds a member's account deleted, or the daily check, takes them out
 *   exactly as removeUser would (see deletedAccounts in tree/mirror.ts).
 *
 * A Durable Object that was never initialised (or whose tree was deleted)
 * holds no tables, refuses sockets with not-found and answers RPCs with null.
 */
import { DurableObject } from 'cloudflare:workers';
import { activeMember, authorize, emptyTree, type MediaItem, type Member, type OpBody, type Role, type TreeState } from '@ft/core';
import { MAX_NAME, mediaStorageKey, PLANS, SYNC_PING_TEXT, SYNC_PONG_TEXT, syncCloseCode, type ImportOrderResponse, type ImportRecords, type Plan, type WsErrorCode } from '@ft/api-contract';
import { TreeEngine, type ConnectionMeta, type ConnectionSink, type EngineConnection, type Outcome, type Today } from '@ft/tree-engine';
import { SESSION_MAX_AGE_MS } from './auth/policy';
import type { Env } from './env';
import { ApiError, errorResponse } from './http/errors';
import { backupPrefix, deletePrefix, isRestorableBackup, mediaPrefix, writeBackup, type StoredBackup } from './tree/backup';
import { inviteeLabel, nodeProblem } from './tree/invite-view';
import {
  expiredDeletions,
  heldBySuggestion,
  MAX_OPEN_UPLOADS_PER_USER,
  MediaUploads,
  pendingSuggestionMedia,
  thumbIdOf,
  UPLOAD_URL_TTL_MS,
} from './tree/media-store';
import { planErasure, releasedBy, type ErasurePlan } from './tree/erasure';
import { importOrderGroups, planImport } from './tree/import';
import { deletedAccounts, initialPayload, writeMirrorPayload, type MirrorPayload } from './tree/mirror';
import { nameRulesFor } from './tree/names';
import { checkPolicy, EXTERNAL_KEY_PREFIX, mediaBytes, ownMediaId, type PolicyRules } from './tree/policy';
import { dayKey, SqlTreeStore, WAKE_HISTORY, type TreeMeta } from './tree/store';
import {
  completeLimits,
  ENGINE_LIMITS,
  INTERNAL_SESSION_EXPIRES_HEADER,
  INTERNAL_SESSION_HEADER,
  INTERNAL_USER_HEADER,
  PLAN_LIMITS,
  EDITING_ROLES,
  refusal,
  TREE_NOT_FOUND_MESSAGE,
  type AcceptInviteRpc,
  type ImportRpcResult,
  type InitResult,
  type InvitePreviewRpc,
  type MediaAccessRpc,
  type MediaReserveRpc,
  type PlanLimits,
  type RpcResult,
  type TreeInit,
  type TreeSummaryRpc,
} from './tree/types';

/** Largest frame sent to a client (the engine keeps to MAX_MESSAGE_BYTES; this is the last guard). */
export const MAX_FRAME_BYTES = 1024 * 1024;
/** The role a node invite falls back to at the editor limit (the highest role that does not count). */
export const NODE_INVITE_FALLBACK_ROLE: Role = 'contributor';
/** Open sync sockets per member, and in all. */
export const MAX_SOCKETS_PER_USER = 16;
export const MAX_SOCKETS = 2000;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Mirror retries back off from 2 s, doubling, up to an hour. */
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = HOUR;

const encoder = new TextEncoder();

function utcDay(ms: number): Today {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** A fixed offset under an hour per tree, so trees' daily work does not all start at midnight. */
export function dailyJitter(treeId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < treeId.length; i++) h = Math.imul(h ^ treeId.charCodeAt(i), 0x01000193) >>> 0;
  return h % HOUR;
}

/** The next daily run after `now`: the next UTC midnight plus the tree's jitter. */
export function nextDailyRun(now: number, treeId: string): number {
  return Math.floor(now / DAY) * DAY + DAY + dailyJitter(treeId);
}

export function retryDelay(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, Math.min(attempts - 1, 20)));
}

const notFound = (): Response => errorResponse(new ApiError('not-found', TREE_NOT_FOUND_MESSAGE));

/** Projections kept for media URL checks (a gallery asks for many URLs at the same seq). */
const PROJECTION_CACHE_SIZE = 4;
/** Keys per R2 bulk delete. */
const R2_DELETE_BATCH = 1000;

const isAdmin = (m: Member | undefined): boolean => m !== undefined && (m.role === 'owner' || m.role === 'admin');

/** The session a sync socket was opened with: its id (SHA-256 of the token) and when it expires. */
interface SocketSession {
  sid: string;
  exp: number;
}

/** A socket's attachment: the engine's ConnectionMeta plus its session (sockets from older code lack it). */
type SocketAttachment = ConnectionMeta & { sid?: string; sexp?: number };

function sessionFromAttachment(a: unknown): SocketSession | undefined {
  if (typeof a !== 'object' || a === null) return undefined;
  const { sid, sexp } = a as { sid?: unknown; sexp?: unknown };
  return typeof sid === 'string' && typeof sexp === 'number' && Number.isFinite(sexp) ? { sid, exp: sexp } : undefined;
}

/** Sockets per D1 lookup of their sessions at the alarm. */
const SESSION_CHECK_BATCH = 100;

function describe(o: Outcome): string {
  return o.kind === 'rejected' ? `${o.code}: ${o.message}` : o.kind;
}

export class TreeDO extends DurableObject<Env> {
  private engine: TreeEngine | null = null;
  private store: SqlTreeStore | null = null;
  private treeId: string | null = null;
  private plan: PlanLimits = PLAN_LIMITS.free;
  private media: MediaUploads | null = null;
  private nextDailyAt = 0;
  /** Recent projections by user, for media URL checks (valid for one seq and day). */
  private readonly projections = new Map<string, { seq: number; day: string; state: TreeState }>();
  private readonly sockets = new Map<WebSocket, EngineConnection>();
  /** The last error code sent on each socket: decides its close code. */
  private readonly lastError = new WeakMap<WebSocket, WsErrorCode>();
  /** The session each socket was opened with (also in its attachment, to survive hibernation). */
  private readonly socketSessions = new WeakMap<WebSocket, SocketSession>();
  private flushing: Promise<void> | null = null;
  /**
   * Members whose accounts D1 says were deleted though they are not recorded
   * as departed here (the deletion missed this tree because its mirror
   * lagged): taken out by the flush once the outbox is drained.
   */
  private readonly deletedAccounts = new Set<string>();

  /** Commit records the engine read from SQLite beyond its in-memory history (diagnostics, tests). */
  private get loaderReads(): number {
    return this.store?.loaderReads ?? 0;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(SYNC_PING_TEXT, SYNC_PONG_TEXT));
    void ctx.blockConcurrencyWhile(async () => {
      this.load();
    });
  }

  // ───────────── loading ─────────────

  private load(): void {
    if (!SqlTreeStore.exists(this.ctx.storage)) {
      this.closeAll('not-found', 'no such tree');
      return;
    }
    const store = SqlTreeStore.open(this.ctx.storage);
    const meta = store.meta();
    this.store = store;
    this.treeId = meta.treeId;
    this.plan = completeLimits(meta.plan);
    this.media = new MediaUploads(this.ctx.storage.sql);
    this.nextDailyAt = meta.nextDailyAt;
    if (meta.status !== 'active') {
      // A deletion in progress: the alarm finishes it.
      this.closeAll('not-found', 'this tree was deleted');
      return;
    }
    this.engine = this.makeEngine(store, meta);
    for (const ws of this.ctx.getWebSockets()) this.restoreSocket(ws);
    if (store.outboxDueAt() !== undefined) this.kick();
  }

  private makeEngine(store: SqlTreeStore, meta: TreeMeta): TreeEngine {
    const rules: PolicyRules = {
      treeId: meta.treeId,
      upload: (id) => this.media?.get(id),
      purged: (id) => this.media?.isPurged(id) ?? false,
      departed: (userId) => store.isDeparted(userId),
      today: () => utcDay(Date.now()),
    };
    return new TreeEngine({
      state: store.state(),
      seq: meta.seq,
      ...(meta.headDay ? { headDay: meta.headDay } : {}),
      historyFloor: Math.min(meta.historyFloor, meta.seq),
      history: store.lastCommits(WAKE_HISTORY),
      limits: { ...ENGINE_LIMITS },
      loader: store,
      store,
      // Read the clock at each call (never a captured Date.now), so a replaced Date is honoured.
      now: () => Date.now(),
      today: () => utcDay(Date.now()),
      hooks: {
        policy: (p) => checkPolicy(p, this.plan, rules),
        onGovernanceChange: () => this.kick(),
        onInternalError: (err) => console.error(`[tree ${this.treeId}] engine internal error:`, err),
      },
    });
  }

  /** Re-attaches a hibernated socket to the engine; closes it when that is impossible. */
  private restoreSocket(ws: WebSocket): EngineConnection | undefined {
    const engine = this.engine;
    if (!engine) {
      this.refuse(ws, 'not-found', 'no such tree');
      return undefined;
    }
    let conn: EngineConnection;
    try {
      const attachment: unknown = ws.deserializeAttachment();
      const session = sessionFromAttachment(attachment);
      if (session) this.socketSessions.set(ws, session);
      if (this.sessionEnded(ws)) {
        this.signOut(ws, 'your session has ended; sign in again');
        return undefined;
      }
      conn = engine.restore(attachment as ConnectionMeta, this.sinkFor(ws));
    } catch (err) {
      console.error(`[tree ${this.treeId}] could not restore a socket:`, err);
      this.refuse(ws, 'bad-message', 'the connection could not be restored; reconnect');
      return undefined;
    }
    if (conn.closed) return undefined;
    this.sockets.set(ws, conn);
    return conn;
  }

  // ───────────── sockets ─────────────

  private sinkFor(ws: WebSocket): ConnectionSink {
    return {
      send: (msg, raw) => {
        if (msg.t !== 'error' && this.sessionEnded(ws)) {
          // Nothing more reaches a socket whose session has expired.
          this.signOut(ws, 'your session has expired; sign in again');
          return;
        }
        const text = raw ?? JSON.stringify(msg);
        if (text.length * 3 > MAX_FRAME_BYTES && encoder.encode(text).length > MAX_FRAME_BYTES) {
          console.error(`[tree ${this.treeId}] refused to send a ${msg.t} frame over ${MAX_FRAME_BYTES} bytes`);
          const conn = this.sockets.get(ws);
          this.sockets.delete(ws);
          conn?.close();
          this.refuse(ws, 'internal', 'the server could not send a message; reconnect');
          return;
        }
        if (msg.t === 'error') this.lastError.set(ws, msg.code);
        try {
          ws.send(text);
        } catch {
          // The socket is already closing; its close event drops the connection.
        }
      },
      close: () => {
        this.sockets.delete(ws);
        const code = this.lastError.get(ws);
        try {
          ws.close(syncCloseCode(code), code ?? 'closed');
        } catch {
          // already closed
        }
      },
      meta: (m) => {
        try {
          ws.serializeAttachment(this.attachmentOf(ws, m));
        } catch (err) {
          console.error(`[tree ${this.treeId}] could not store a socket's state:`, err);
        }
      },
    };
  }

  /** The attachment to store for a socket: the engine's metadata and the socket's session. */
  private attachmentOf(ws: WebSocket, meta: ConnectionMeta): SocketAttachment {
    const session = this.socketSessions.get(ws);
    return session ? { ...meta, sid: session.sid, sexp: session.exp } : meta;
  }

  /** True when the socket's session has expired (by the expiry last known for it). */
  private sessionEnded(ws: WebSocket): boolean {
    const session = this.socketSessions.get(ws);
    return session !== undefined && Date.now() >= session.exp;
  }

  /** Closes a socket whose session ended (logout, expiry, account deletion): `error` 'unauthorized' first. */
  private signOut(ws: WebSocket, message: string): void {
    const conn = this.sockets.get(ws);
    this.sockets.delete(ws);
    conn?.close();
    this.refuse(ws, 'unauthorized', message);
  }

  /** Sends an error frame and closes the socket with its close code. */
  private refuse(ws: WebSocket, code: WsErrorCode, message: string): void {
    this.lastError.set(ws, code);
    try {
      ws.send(JSON.stringify({ t: 'error', code, message }));
      ws.close(syncCloseCode(code), code);
    } catch {
      // already closed
    }
  }

  private closeAll(code: WsErrorCode, message: string): void {
    for (const ws of this.ctx.getWebSockets()) this.refuse(ws, code, message);
    for (const conn of this.sockets.values()) conn.close();
    this.sockets.clear();
  }

  private connectionOf(ws: WebSocket): EngineConnection | undefined {
    const conn = this.sockets.get(ws);
    if (conn && !conn.closed) return conn;
    if (conn) {
      this.sockets.delete(ws);
      return undefined;
    }
    return this.restoreSocket(ws);
  }

  override async fetch(req: Request): Promise<Response> {
    if (new URL(req.url).pathname !== '/sync') return notFound();
    const userId = req.headers.get(INTERNAL_USER_HEADER);
    const engine = this.engine;
    if (!engine || !userId) return notFound();
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return errorResponse(new ApiError('bad-request', 'expected a WebSocket upgrade'));
    // Members only: everyone else gets the same answer as for a missing tree.
    if (!activeMember(engine.state, userId)) return notFound();
    const tag = `u:${userId}`;
    if (this.ctx.getWebSockets(tag).length >= MAX_SOCKETS_PER_USER) {
      return errorResponse(new ApiError('rate-limited', `at most ${MAX_SOCKETS_PER_USER} open connections per member`, { headers: { 'Retry-After': '10' } }));
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return errorResponse(new ApiError('unavailable', 'this tree has too many open connections', { headers: { 'Retry-After': '30' } }));
    const sid = req.headers.get(INTERNAL_SESSION_HEADER);
    const exp = Number(req.headers.get(INTERNAL_SESSION_EXPIRES_HEADER));
    if (!sid || !Number.isFinite(exp)) return errorResponse(new ApiError('bad-request', 'the handshake carried no session'));
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [tag]);
    this.socketSessions.set(server, { sid, exp });
    const conn = engine.connect(userId, this.sinkFor(server));
    this.sockets.set(server, conn);
    server.serializeAttachment(this.attachmentOf(server, conn.meta));
    // The Worker authenticated the handshake, but a logout may have ended the session (and closed
    // its sockets, none yet here) before this request arrived. The socket is registered first, so a
    // closeSessions arriving during this lookup finds it, and a logout that ran before it is seen.
    await this.checkNewSocketSession(server, sid);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Looks a new socket's session up in D1 and closes the socket (error 'unauthorized') when it
   * is gone or expired; otherwise records its current expiry. A failed lookup leaves the socket
   * open (logged): the alarm checks every socket's session again.
   */
  private async checkNewSocketSession(ws: WebSocket, sid: string): Promise<void> {
    let row: { expires_at: number; created_at: number } | null;
    try {
      row = await this.env.DB.prepare('SELECT expires_at, created_at FROM sessions WHERE id = ?1').bind(sid).first<{ expires_at: number; created_at: number }>();
    } catch (err) {
      console.error(`[tree ${this.treeId}] could not check a new socket's session:`, err);
      return;
    }
    const exp = row ? Math.min(row.expires_at, row.created_at + SESSION_MAX_AGE_MS) : undefined;
    if (exp === undefined || exp <= Date.now()) {
      if (this.sockets.has(ws)) this.signOut(ws, 'your session has ended; sign in again');
      return;
    }
    if (!this.sockets.has(ws) || this.socketSessions.get(ws)?.exp === exp) return;
    this.socketSessions.set(ws, { sid, exp });
    const conn = this.sockets.get(ws);
    try {
      if (conn) ws.serializeAttachment(this.attachmentOf(ws, conn.meta));
    } catch (err) {
      console.error(`[tree ${this.treeId}] could not store a socket's session expiry:`, err);
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const conn = this.connectionOf(ws);
    if (!conn) return;
    if (this.sessionEnded(ws)) {
      // The frame is not processed: the client signs in again and resends it.
      this.signOut(ws, 'your session has expired; sign in again');
      return;
    }
    if (typeof message !== 'string') {
      this.sockets.delete(ws);
      conn.close();
      this.refuse(ws, 'bad-message', 'binary frames are not supported');
      return;
    }
    try {
      conn.receiveRaw(message);
    } catch (err) {
      console.error(`[tree ${this.treeId}] error while handling a frame:`, err);
      this.sockets.delete(ws);
      conn.close();
      this.refuse(ws, 'internal', 'internal error; reconnect');
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.dropSocket(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // already closed (or the runtime answered the close itself)
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.dropSocket(ws);
  }

  private dropSocket(ws: WebSocket): void {
    const conn = this.sockets.get(ws);
    this.sockets.delete(ws);
    conn?.close();
  }

  // ───────────── D1 mirror (outbox) ─────────────

  /** Starts a flush in the background (after a governance commit) and keeps the alarm right. */
  private kick(): void {
    this.ctx.waitUntil(
      this.flush()
        .then(() => this.scheduleAlarm())
        .catch((err: unknown) => console.error(`[tree ${this.treeId}] mirror flush failed:`, err)),
    );
  }

  /**
   * Writes outbox rows to D1 in order, one at a time, deleting each once
   * written; stops at the first failure (backing that row off). Without
   * `force`, a row waiting for its retry time stops the flush (the alarm retries it).
   * Once the outbox is drained, members the writes found to be deleted
   * accounts are taken out of the tree (and that removal is flushed too).
   */
  private flush(force = false): Promise<void> {
    if (this.flushing) return force ? this.flushing.then(() => this.flush(true)) : this.flushing;
    const run = async (): Promise<void> => {
      await null;
      try {
        for (;;) {
          const store = this.store;
          if (!store || !this.engine) return;
          const row = store.nextOutbox();
          if (!row) {
            if (this.deletedAccounts.size === 0) return;
            await this.removeDeletedAccounts();
            continue;
          }
          if (!force && row.attempts > 0 && row.nextAttemptAt > Date.now()) return;
          let deleted: string[] | void;
          try {
            deleted = await this.writeMirror(row.payload);
          } catch (err) {
            if (this.store !== store) return;
            const attempts = row.attempts + 1;
            store.outboxFailed(row.id, attempts, Date.now() + retryDelay(attempts));
            console.error(`[tree ${this.treeId}] mirror write of seq ${row.payload.seq} failed (attempt ${attempts}):`, err);
            await this.scheduleAlarm();
            return;
          }
          if (this.store !== store) return;
          store.deleteOutbox(row.id);
          if (deleted && deleted.length > 0) {
            const departed = store.departedUsers();
            for (const userId of deleted) if (!departed.has(userId)) this.deletedAccounts.add(userId);
          }
        }
      } finally {
        this.flushing = null;
      }
    };
    this.flushing = run();
    return this.flushing;
  }

  /**
   * One mirror write to D1 (a method, so tests can simulate an outage). Returns
   * the payload's members whose accounts were deleted.
   */
  private async writeMirror(payload: MirrorPayload): Promise<string[] | void> {
    if (!this.treeId) throw new Error('tree not initialised');
    return writeMirrorPayload(this.env.DB, this.treeId, payload);
  }

  /**
   * Takes out of the tree the members queued in deletedAccounts, exactly as
   * account deletion would have (removeUser). Called by the flush, which then
   * writes the removals to D1.
   */
  private async removeDeletedAccounts(): Promise<void> {
    const ids = [...this.deletedAccounts];
    this.deletedAccounts.clear();
    for (const userId of ids) {
      if (!this.engine || !this.store || this.store.isDeparted(userId)) continue;
      const r = this.takeOut(userId);
      if (!r.ok) {
        console.error(`[tree ${this.treeId}] a member's account was deleted but they could not be taken out of the tree (${r.code}: ${r.message})`);
        continue;
      }
      console.warn(`[tree ${this.treeId}] took out a member whose account deletion had not reached this tree`);
      if (r.changed) await this.purgeErasedMedia(r.media);
    }
  }

  /** Daily: queues members whose accounts were deleted without the tree hearing of it (see deletedAccounts). */
  private async findDeletedAccounts(): Promise<void> {
    const engine = this.engine;
    const store = this.store;
    if (!engine || !store) return;
    const departed = store.departedUsers();
    const candidates = Object.keys(engine.state.members).filter((u) => !departed.has(u));
    for (const userId of await deletedAccounts(this.env.DB, candidates)) this.deletedAccounts.add(userId);
  }

  /** Sets the alarm to the earliest of the daily run and the next outbox retry. */
  private async scheduleAlarm(): Promise<void> {
    const store = this.store;
    if (!store || !this.engine) return;
    const due = store.outboxDueAt();
    const target = due === undefined ? this.nextDailyAt : Math.min(this.nextDailyAt, due);
    if ((await this.ctx.storage.getAlarm()) !== target) await this.ctx.storage.setAlarm(target);
  }

  // ───────────── alarm ─────────────

  override async alarm(): Promise<void> {
    if (!SqlTreeStore.exists(this.ctx.storage)) return;
    const store = this.store ?? SqlTreeStore.open(this.ctx.storage);
    const meta = store.meta();
    if (meta.status !== 'active' || (await this.deletedInDirectory(meta.treeId))) {
      try {
        await this.destroy();
      } catch (err) {
        console.error(`[tree ${meta.treeId}] deletion failed; retrying:`, err);
      }
      return;
    }
    if (!this.engine) {
      console.error(`[tree ${meta.treeId}] alarm without a loaded engine; retrying in an hour`);
      await this.ctx.storage.setAlarm(Date.now() + HOUR);
      return;
    }
    try {
      await this.checkSocketSessions();
    } catch (err) {
      console.error(`[tree ${meta.treeId}] socket session check failed:`, err);
    }
    try {
      const now = Date.now();
      if (now >= this.nextDailyAt) await this.daily(now);
      await this.flush(true);
    } catch (err) {
      console.error(`[tree ${meta.treeId}] alarm failed:`, err);
    } finally {
      await this.scheduleAlarm();
    }
  }

  /**
   * Keeps the history the plan allows (PlanLimits.historyDays; null keeps all): the engine's
   * floor moves to the last commit made before that many days ago, older commits are deleted
   * (SqlTreeStore.pruneHistory) and can no longer be undone.
   */
  private pruneHistory(engine: TreeEngine, now: number): void {
    const days = this.plan.historyDays;
    if (days === null) return;
    engine.pruneHistory({ beforeDay: utcDay(now - days * DAY) });
  }

  /** True when the tree directory says the tree was deleted (a deletion whose cleanup did not finish). */
  private async deletedInDirectory(treeId: string): Promise<boolean> {
    try {
      const row = await this.env.DB.prepare('SELECT status FROM trees WHERE id = ?').bind(treeId).first<{ status: string }>();
      return row?.status === 'deleted';
    } catch (err) {
      console.error(`[tree ${treeId}] could not read the tree directory:`, err);
      return false;
    }
  }

  /**
   * The daily work: refresh projections for the new day, back up, clean up
   * media and look for members whose account deletion missed this tree (the
   * flush after the alarm takes them out). A failed step is retried in an hour.
   */
  private async daily(now: number): Promise<void> {
    const engine = this.engine;
    const store = this.store;
    const treeId = this.treeId;
    if (!engine || !store || !treeId) return;
    let next = nextDailyRun(now, treeId);
    try {
      engine.refreshDay();
    } catch (err) {
      console.error(`[tree ${treeId}] refreshDay failed:`, err);
    }
    try {
      this.pruneHistory(engine, now);
    } catch (err) {
      console.error(`[tree ${treeId}] history pruning failed:`, err);
    }
    try {
      await writeBackup(this.env.MEDIA, { treeId, seq: engine.seq, takenAt: now, state: engine.state, server: store.serverRecords(this.plan) });
    } catch (err) {
      console.error(`[tree ${treeId}] backup failed:`, err);
      next = now + HOUR;
    }
    if (this.engine !== engine) {
      // The tree was deleted while the backup was being written: its deletion may already have
      // emptied the backup folder, so remove what this run wrote (nothing of a deleted tree stays).
      try {
        await deletePrefix(this.env.MEDIA, backupPrefix(treeId));
      } catch (err) {
        console.error(`[tree ${treeId}] could not delete the backup of a tree deleted while it was written:`, err);
      }
      return;
    }
    try {
      await this.findDeletedAccounts();
    } catch (err) {
      console.error(`[tree ${treeId}] deleted-account check failed:`, err);
      next = now + HOUR;
    }
    try {
      await this.cleanMedia(now);
    } catch (err) {
      console.error(`[tree ${treeId}] media cleanup failed:`, err);
      next = now + HOUR;
    }
    if (this.store !== store) return;
    this.nextDailyAt = next;
    store.setNextDailyAt(next);
  }

  // ───────────── RPC ─────────────

  /**
   * Creates the tree (idempotent for the same tree id). Nothing else works before it.
   * Expected refusals are results, not exceptions (RPC exceptions lose their type).
   */
  async init(t: TreeInit): Promise<InitResult> {
    if (SqlTreeStore.exists(this.ctx.storage)) {
      const meta = (this.store ?? SqlTreeStore.open(this.ctx.storage)).meta();
      if (meta.treeId !== t.treeId || meta.status !== 'active') return { ok: false, error: 'this Durable Object holds another tree' };
      return { ok: true, created: false };
    }
    if (!(PLANS as readonly string[]).includes(t.plan)) return { ok: false, error: `unknown plan ${String(t.plan)}` };
    const state: TreeState = emptyTree(
      {
        name: t.name,
        packs: [...t.packs],
        defaultVariant: t.defaultVariant,
        createdAt: t.now,
        ...(t.referenceLocation ? { referenceLocation: t.referenceLocation } : {}),
      },
      t.ownerUserId,
      t.now,
      t.ownerName,
    );
    const nextDailyAt = nextDailyRun(t.now, t.treeId);
    const store = SqlTreeStore.create(this.ctx.storage, {
      treeId: t.treeId,
      state,
      plan: PLAN_LIMITS[t.plan],
      headDay: utcDay(t.now),
      createdAt: t.now,
      nextDailyAt,
      outbox: [initialPayload(Object.values(state.members), t.now)],
    });
    this.store = store;
    this.treeId = t.treeId;
    this.plan = PLAN_LIMITS[t.plan];
    this.media = new MediaUploads(this.ctx.storage.sql);
    this.nextDailyAt = nextDailyAt;
    this.engine = this.makeEngine(store, store.meta());
    await this.flush(true);
    await this.scheduleAlarm();
    return { ok: true, created: true };
  }

  /**
   * Operator tool (no route calls it): recreates a tree from a nightly backup
   * (tree/backup.ts, versions 1 and 2) in this Durable Object, which must hold
   * no tree, as `target.treeId` (the name the object is reached by; its
   * directory row must exist, as createTree writes it first). The state, the
   * server's own records and the plan come back; the op log does not, so
   * nothing from before the restore can be undone and clients get a snapshot.
   * The head continues from max(backup seq, target.seq): when restoring in
   * place, pass D1's highest mirror seq for the tree so no seq goes backwards.
   * Under a new tree id the media files are copied into the new tree's folder
   * and the records point at them (storage keys name the tree); upload URLs
   * still open in the backup are dropped (they name the old tree).
   */
  async restoreBackup(backup: StoredBackup, target: { treeId: string; now: number; seq?: number }): Promise<InitResult> {
    if (SqlTreeStore.exists(this.ctx.storage)) return { ok: false, error: 'this Durable Object already holds a tree' };
    if (!isRestorableBackup(backup)) return { ok: false, error: 'not a tree backup this server can restore' };
    const server = backup.server;
    const plan = server ? completeLimits(server.plan) : PLAN_LIMITS.free;
    let state = backup.state;
    let uploads = server?.mediaUploads ?? [];
    if (target.treeId !== backup.treeId) {
      const oldKey = (mediaId: string): string | null => {
        try {
          return mediaStorageKey(backup.treeId, mediaId);
        } catch {
          return null;
        }
      };
      const purged = new Set((server?.mediaPurged ?? []).map((m) => m.mediaId));
      uploads = uploads.filter((u) => u.status === 'uploaded' || u.status === 'recorded');
      const copy = new Set(uploads.filter((u) => u.status === 'uploaded').map((u) => u.mediaId));
      const media: TreeState['media'] = {};
      for (const [mediaId, m] of Object.entries(state.media)) {
        const own = oldKey(mediaId) === m.storageKey;
        let value = own ? { ...m, storageKey: mediaStorageKey(target.treeId, mediaId) } : m;
        // A thumbnail is a file of its own under the old tree's folder: copied and re-pointed too.
        const thumbId = m.thumb ? ownMediaId(backup.treeId, m.thumb.storageKey) : null;
        if (m.thumb && thumbId) {
          value = { ...value, thumb: { ...m.thumb, storageKey: mediaStorageKey(target.treeId, thumbId) } };
          if (!purged.has(thumbId)) copy.add(thumbId);
        }
        Object.defineProperty(media, mediaId, { value, enumerable: true, writable: true, configurable: true });
        if (own && !purged.has(mediaId)) copy.add(mediaId);
      }
      for (const mediaId of copy) {
        const from = oldKey(mediaId);
        const obj = from === null ? null : await this.env.MEDIA.get(from);
        if (!obj) continue; // never uploaded, or already gone
        const fixed = new FixedLengthStream(obj.size);
        await Promise.all([obj.body.pipeTo(fixed.writable), this.env.MEDIA.put(mediaStorageKey(target.treeId, mediaId), fixed.readable, { httpMetadata: obj.httpMetadata ?? {} })]);
      }
      state = { ...state, media };
    }
    // The copies took awaits: refuse if another restore or init got here first.
    if (SqlTreeStore.exists(this.ctx.storage)) return { ok: false, error: 'this Durable Object already holds a tree' };
    const seq = Math.max(backup.seq, target.seq ?? 0);
    const nextDailyAt = nextDailyRun(target.now, target.treeId);
    const store = SqlTreeStore.create(this.ctx.storage, {
      treeId: target.treeId,
      state,
      plan,
      seq,
      createdAt: target.now,
      nextDailyAt,
      outbox: [initialPayload(Object.values(state.members), target.now, seq)],
      ...(server ? { server: { ...server, mediaUploads: uploads } } : {}),
    });
    this.store = store;
    this.treeId = target.treeId;
    this.plan = plan;
    this.media = new MediaUploads(this.ctx.storage.sql);
    this.nextDailyAt = nextDailyAt;
    this.engine = this.makeEngine(store, store.meta());
    await this.flush(true);
    await this.scheduleAlarm();
    return { ok: true, created: true };
  }

  /** The tree as `userId` sees it in lists; null for non-members (and missing trees). */
  async summary(userId: string): Promise<TreeSummaryRpc | null> {
    const engine = this.engine;
    if (!engine || !this.treeId) return null;
    const m = activeMember(engine.state, userId);
    if (!m) return null;
    const memberCount = Object.values(engine.state.members).filter((x) => x.removedAt === undefined).length;
    return { id: this.treeId, name: engine.state.settings.name, role: m.role, plan: this.plan.plan, memberCount };
  }

  /**
   * Closes `userId`'s sync sockets that were opened by one of `sessionIds`
   * (null: all of their sockets), with `error` 'unauthorized': the sessions
   * ended (logout, logout-all, account deletion). A socket whose session is
   * unknown is closed too. Returns the number of sockets closed.
   */
  async closeSessions(userId: string, sessionIds: string[] | null): Promise<number> {
    const ids = sessionIds === null ? null : new Set(sessionIds);
    let closed = 0;
    for (const ws of this.ctx.getWebSockets(`u:${userId}`)) {
      if (ids !== null) {
        const session = this.sessionOfSocket(ws);
        if (session && !ids.has(session.sid)) continue;
      }
      this.signOut(ws, 'you were signed out; sign in again');
      closed++;
    }
    return closed;
  }

  /** The session of a socket, from memory or its attachment. */
  private sessionOfSocket(ws: WebSocket): SocketSession | undefined {
    let session = this.socketSessions.get(ws);
    if (!session) {
      try {
        session = sessionFromAttachment(ws.deserializeAttachment());
      } catch {
        session = undefined;
      }
      if (session) this.socketSessions.set(ws, session);
    }
    return session;
  }

  /**
   * At each alarm: looks up the session of every open socket in D1 and closes
   * the sockets whose session is gone (logged out while the memberships mirror
   * lagged, swept, the account deleted) or expired; a session renewed since the
   * socket opened gets its new expiry. Sockets made by code older than session
   * tracking have no session and are left alone (a deployment closes them anyway).
   */
  private async checkSocketSessions(): Promise<void> {
    const now = Date.now();
    const bySid = new Map<string, WebSocket[]>();
    for (const ws of this.ctx.getWebSockets()) {
      const session = this.sessionOfSocket(ws);
      if (!session) continue;
      const list = bySid.get(session.sid);
      if (list) list.push(ws);
      else bySid.set(session.sid, [ws]);
    }
    const sids = [...bySid.keys()];
    for (let i = 0; i < sids.length; i += SESSION_CHECK_BATCH) {
      const batch = sids.slice(i, i + SESSION_CHECK_BATCH);
      const rows = await this.env.DB.prepare('SELECT id, expires_at, created_at FROM sessions WHERE id IN (SELECT value FROM json_each(?1))')
        .bind(JSON.stringify(batch))
        .all<{ id: string; expires_at: number; created_at: number }>();
      const found = new Map(rows.results.map((r) => [r.id, Math.min(r.expires_at, r.created_at + SESSION_MAX_AGE_MS)]));
      for (const sid of batch) {
        const exp = found.get(sid);
        for (const ws of bySid.get(sid) ?? []) {
          if (exp === undefined || exp <= now) {
            this.signOut(ws, 'your session has ended; sign in again');
            continue;
          }
          const known = this.socketSessions.get(ws);
          if (known?.exp === exp) continue;
          this.socketSessions.set(ws, { sid, exp });
          try {
            ws.serializeAttachment({ ...(ws.deserializeAttachment() as ConnectionMeta), sid, sexp: exp });
          } catch (err) {
            console.error(`[tree ${this.treeId}] could not store a socket's session expiry:`, err);
          }
        }
      }
    }
  }

  async roleOf(userId: string): Promise<Role | null> {
    const engine = this.engine;
    return (engine && activeMember(engine.state, userId)?.role) ?? null;
  }

  /**
   * Changes the plan whose limits the policy enforces (billing, stage 4) and the
   * directory's copy. Nothing is removed on a downgrade. False when there is no tree.
   */
  async setPlan(plan: Plan): Promise<boolean> {
    const limits = Object.prototype.hasOwnProperty.call(PLAN_LIMITS, plan) ? PLAN_LIMITS[plan] : undefined;
    if (!this.engine || !this.store || !this.treeId || !limits) return false;
    this.store.setPlan(limits);
    this.plan = limits;
    await this.env.DB.prepare("UPDATE trees SET plan = ? WHERE id = ? AND status <> 'deleted'").bind(plan, this.treeId).run();
    return true;
  }

  /** The tree as `userId` may see it (their projection); null for non-members. */
  async exportFor(userId: string): Promise<TreeState | null> {
    const engine = this.engine;
    if (!engine || !activeMember(engine.state, userId)) return null;
    return engine.projectedState(userId);
  }

  /**
   * Loads the records of a family file into this tree (the importTree route).
   * Only the owner may, only into an empty tree (tree/import.ts plans and
   * checks everything first). The records go in as server ops by the owner,
   * in order, each broadcast to connected clients like any commit. Nothing is
   * logged about the records. If the engine refused a batch after earlier ones
   * were committed (the plan's dry run makes that a storage failure, in
   * practice), the committed ones are undone and the import is refused: the
   * tree then holds their deleted records, so it can no longer take an import.
   */
  async importRecords(userId: string, records: ImportRecords): Promise<ImportRpcResult> {
    const engine = this.engine;
    if (!engine) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    const m = activeMember(engine.state, userId);
    if (!m) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    if (m.role !== 'owner') return refusal('forbidden', 'only the owner of the tree can import a family file');
    const plan = planImport(engine.state, records, userId, Date.now());
    if (!plan.ok) return { ok: false, code: plan.code, message: plan.message, ...(plan.issues ? { issues: plan.issues } : {}) };
    const done: string[] = [];
    for (const body of plan.batches) {
      const opId = crypto.randomUUID();
      let out: Outcome;
      try {
        out = engine.submitServerOp(body, { actor: userId, opId });
      } catch (err) {
        console.error(`[tree ${this.treeId}] import: storing part ${done.length + 1} of ${plan.batches.length} failed:`, err instanceof Error ? err.message : 'error');
        out = { kind: 'rejected', code: 'invalid', message: 'storage failed' };
      }
      if (out.kind === 'applied') {
        done.push(opId);
        continue;
      }
      // Codes only: a rejection message names records by id, never their contents.
      console.error(`[tree ${this.treeId}] import: part ${done.length + 1} of ${plan.batches.length} was refused (${out.kind === 'rejected' ? out.code : out.kind}); undoing ${done.length}`);
      for (const undone of done.reverse()) {
        try {
          const u = engine.undo({ opId: undone, undoOpId: crypto.randomUUID(), requester: userId });
          if (u.kind !== 'applied') console.error(`[tree ${this.treeId}] import: could not undo a part (${u.kind === 'rejected' ? u.code : u.kind})`);
        } catch (err) {
          console.error(`[tree ${this.treeId}] import: could not undo a part:`, err instanceof Error ? err.message : 'error');
        }
      }
      this.projections.clear();
      return refusal('unavailable', 'the import stopped part-way and was undone; create a new tree and import the file again');
    }
    this.projections.clear();
    await this.flush();
    return { ok: true, counts: plan.counts, seq: engine.seq, commits: plan.batches.length };
  }

  /**
   * The order the imported file listed each parent's children in (the importOrder route), for
   * those who can edit: only children and parents still linked and visible to them.
   */
  async importOrder(userId: string): Promise<RpcResult<ImportOrderResponse>> {
    const engine = this.engine;
    const m = engine && activeMember(engine.state, userId);
    if (!engine || !this.store || !m) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    if (!EDITING_ROLES.has(m.role)) return refusal('forbidden', 'only those who can edit the tree can reorder it');
    const seen = engine.projectedState(userId);
    return { ok: true, groups: importOrderGroups(this.store.importedLinks(), seen) };
  }

  /**
   * Gives an active member the display name of their account (updateMe): a
   * member.patch server op attributed to them, which every member receives.
   * Nothing happens when the name is already that, or for a former member
   * (removed members and deleted accounts keep what they have). Not-found
   * when there is no tree.
   */
  async renameMember(userId: string, displayName: string): Promise<RpcResult<{ changed: boolean }>> {
    const engine = this.engine;
    const store = this.store;
    if (!engine || !store) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    const m = activeMember(engine.state, userId);
    const name = displayName.trim().slice(0, MAX_NAME);
    if (!m || name === '' || m.displayName === name || store.isDeparted(userId)) return { ok: true, changed: false };
    const out = engine.submitServerOp({ type: 'member.patch', userId, patch: { displayName: name } }, { actor: userId });
    if (out.kind === 'rejected') return refusal('conflict', `could not rename the member: ${out.message}`);
    await this.flush();
    return { ok: true, changed: true };
  }

  // ───────────── invites ─────────────

  /**
   * May `userId` create an invite (an active admin or the owner), and can
   * `personId` (if given) be its node? Non-members get the missing-tree answer.
   */
  async inviteCheck(userId: string, personId: string | null): Promise<RpcResult> {
    const engine = this.engine;
    const m = engine ? activeMember(engine.state, userId) : undefined;
    if (!engine || !m) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    if (!isAdmin(m)) return refusal('forbidden', 'only the owner and admins can invite people');
    if (personId !== null) {
      const problem = nodeProblem(engine.state, personId, utcDay(Date.now()));
      if (problem) return refusal(problem.code, problem.message, problem.code === 'validation-failed' ? 'personId' : undefined);
    }
    return { ok: true };
  }

  /**
   * What an invite's landing page may show: the tree name, the inviter's name
   * and (for a live invite with a node) the node's label as a new member with
   * the invited role would see it. Null when there is no tree.
   */
  async invitePreview(q: { role: Role; personId: string | null; createdBy: string; expired: boolean }): Promise<InvitePreviewRpc | null> {
    const engine = this.engine;
    if (!engine) return null;
    const state = engine.state;
    const inviter = Object.prototype.hasOwnProperty.call(state.members, q.createdBy) ? state.members[q.createdBy] : undefined;
    const label = q.personId !== null && !q.expired ? inviteeLabel(state, q.personId, q.role, utcDay(Date.now()), nameRulesFor(state.settings)) : undefined;
    return { treeName: state.settings.name, inviterName: inviter?.displayName ?? null, personLabel: label ?? null };
  }

  /** Whether `userId` is an active member, and their open claim on `personId` (pending or approved) if any. Null when there is no tree. */
  async memberStatus(userId: string, personId: string | null): Promise<{ member: boolean; claimId: string | null } | null> {
    const engine = this.engine;
    if (!engine) return null;
    const member = activeMember(engine.state, userId) !== undefined;
    return { member, claimId: member ? this.openClaim(engine.state, userId, personId) : null };
  }

  private openClaim(state: TreeState, userId: string, personId: string | null): string | null {
    if (personId === null) return null;
    let best: { id: string; at: number } | null = null;
    for (const c of Object.values(state.claims)) {
      if (c.userId !== userId || c.personId !== personId || (c.status !== 'pending' && c.status !== 'approved')) continue;
      if (!best || c.requestedAt > best.at) best = { id: c.id, at: c.requestedAt };
    }
    return best?.id ?? null;
  }

  /**
   * Adds the user who accepted an invite (the Worker has already taken one use
   * of it in D1): member.put attributed to the new member; for an invite with a
   * node, claim.request by them and, when the invite says so, claim.decide
   * approved by the inviter. Each is a server op (logged, broadcast, mirrored).
   * `joined` is false when the user already was a member (the Worker gives the
   * use back). The node is skipped, not refused, when it can no longer be
   * claimed (deleted, claimed by someone else meanwhile, or now known to be a
   * minor): the member still joins.
   *
   * At the plan's editor limit an editor (or admin) invite tied to a node that
   * can still be claimed joins the user as a contributor instead of failing:
   * claiming one's own node is never limited (plan §6.4). `role` is the role
   * the user holds.
   *
   * A member who was removed comes back only through an invite created after
   * the removal ('forbidden' otherwise): removing someone must not leave every
   * older link (a group link with many uses, say) as a way back in. Admins can
   * still invite them again on purpose with a new invite.
   */
  async acceptInvite(a: AcceptInviteRpc): Promise<RpcResult<{ joined: boolean; claimId: string | null; role: Role }>> {
    const engine = this.engine;
    const store = this.store;
    if (!engine || !store) return refusal('not-found', 'no such invite');
    const existing = activeMember(engine.state, a.userId);
    if (existing) return { ok: true, joined: false, claimId: this.openClaim(engine.state, a.userId, a.personId), role: existing.role };
    if (!isAdmin(activeMember(engine.state, a.createdBy))) return refusal('gone', 'this invite is no longer valid; ask for a new one');
    const former = Object.prototype.hasOwnProperty.call(engine.state.members, a.userId) ? engine.state.members[a.userId] : undefined;
    const removedAt = store.removedAt(a.userId) ?? former?.removedAt;
    if (removedAt !== undefined && removedAt >= a.inviteCreatedAt) {
      return refusal('forbidden', 'you left this tree, or were removed from it, after this invite was made; ask an admin for a new invite');
    }
    const now = Date.now();
    const name = a.displayName.trim().slice(0, MAX_NAME);
    const member: Member = { userId: a.userId, role: a.role, joinedAt: now, ...(name ? { displayName: name } : {}) };
    let put = engine.submitServerOp({ type: 'member.put', member }, { actor: a.userId });
    if (put.kind === 'rejected' && put.code === 'limit-exceeded' && a.personId !== null && nodeProblem(engine.state, a.personId, utcDay(now)) === null) {
      // Claiming your own node is never limited (plan §6.4): at the editor limit, join without
      // editing rights (contributor) and claim the node; an admin can promote them later.
      member.role = NODE_INVITE_FALLBACK_ROLE;
      put = engine.submitServerOp({ type: 'member.put', member }, { actor: a.userId });
    }
    if (put.kind === 'rejected') {
      return refusal(put.code === 'limit-exceeded' ? 'quota-exceeded' : 'conflict', put.code === 'limit-exceeded' ? put.message : `could not join the tree: ${put.message}`);
    }
    // Only a live account can accept an invite: one marked departed by an account deletion that never finished is not.
    store.clearDeparted(a.userId);
    let claimId: string | null = null;
    if (a.personId !== null && nodeProblem(engine.state, a.personId, utcDay(now)) === null) {
      const id = crypto.randomUUID();
      const req = engine.submitServerOp(
        { type: 'claim.request', claim: { id, personId: a.personId, userId: a.userId, status: 'pending', requestedAt: now } },
        { actor: a.userId },
      );
      if (req.kind === 'applied') {
        claimId = id;
        if (a.autoApprove) {
          const decided = engine.submitServerOp({ type: 'claim.decide', id, status: 'approved' }, { actor: a.createdBy });
          if (decided.kind !== 'applied') console.warn(`[tree ${this.treeId}] auto-approval of claim ${id} failed (${describe(decided)}); it stays pending`);
        }
      } else {
        console.warn(`[tree ${this.treeId}] claim on invite acceptance not filed (${describe(req)})`);
      }
    }
    await this.flush();
    return { ok: true, joined: true, claimId, role: member.role };
  }

  // ───────────── media ─────────────

  /**
   * Reserves quota for one upload. The caller must be able to submit the media
   * record (contributors' records later become suggestions; viewers only for
   * their own node); video needs a plan that allows it; the tree's media bytes
   * plus outstanding uploads plus this one must fit the plan.
   */
  async mediaReserve(r: MediaReserveRpc): Promise<RpcResult<{ storageKey: string; expiresAt: number }>> {
    const engine = this.engine;
    const media = this.media;
    const treeId = this.treeId;
    if (!engine || !media || !treeId || !activeMember(engine.state, r.userId)) return refusal('not-found', TREE_NOT_FOUND_MESSAGE);
    const now = Date.now();
    const storageKey = mediaStorageKey(treeId, r.mediaId);
    const prospective: MediaItem = {
      id: r.mediaId,
      kind: r.kind,
      storageKey,
      mime: r.mime,
      bytes: r.bytes,
      personIds: [...r.personIds],
      uploadedBy: r.userId,
      createdAt: now,
      ...(r.caption !== null ? { caption: r.caption } : {}),
    };
    const decision = authorize(engine.state, r.userId, { type: 'entity.put', entity: 'media', value: prospective } as OpBody);
    if (decision.kind === 'deny') return refusal('forbidden', 'you cannot add media for these people');
    if (r.kind === 'video' && !this.plan.video) return refusal('plan-required', `video needs the family plan`);
    if (media.openCount(r.userId, now) >= MAX_OPEN_UPLOADS_PER_USER) {
      return refusal('rate-limited', `at most ${MAX_OPEN_UPLOADS_PER_USER} uploads can be open at once; finish or wait for some to expire`);
    }
    const max = this.plan.maxMediaBytes;
    const counted = (userId: string): boolean => activeMember(engine.state, userId) !== undefined;
    if (max !== null && mediaBytes(engine.state) + media.pendingBytes(now, counted) + r.bytes > max) {
      return refusal('quota-exceeded', `the ${this.plan.plan} plan allows at most ${Math.floor(max / 1_000_000)} MB of media`);
    }
    const expiresAt = now + UPLOAD_URL_TTL_MS;
    media.reserve({ mediaId: r.mediaId, userId: r.userId, kind: r.kind, mime: r.mime, bytes: r.bytes, expiresAt, createdAt: now });
    return { ok: true, storageKey, expiresAt };
  }

  /** Starts the (single) upload of a reservation; refused once its uploader is no longer a member. */
  async mediaUploadBegin(mediaId: string): Promise<RpcResult> {
    const media = this.media;
    const engine = this.engine;
    if (!media || !engine) return refusal('gone', 'this upload URL has expired');
    const row = media.get(mediaId);
    if (row && !activeMember(engine.state, row.userId)) return refusal('forbidden', 'this upload URL is no longer valid: its uploader is not a member of the tree');
    const r = media.begin(mediaId, Date.now());
    if (r === 'gone') return refusal('gone', 'this upload URL has expired; ask for a new one');
    if (r === 'conflict') return refusal('conflict', 'this upload URL was already used');
    return { ok: true };
  }

  /** Finishes an upload: the stored size, or null when the PUT failed (the URL can then be retried). */
  async mediaUploadEnd(mediaId: string, size: number | null): Promise<RpcResult> {
    const media = this.media;
    if (!media || !media.end(mediaId, size, Date.now())) return refusal('gone', 'this upload URL has expired; ask for a new one');
    return { ok: true };
  }

  /**
   * May `userId` download the media item? Only items in their projection, not
   * deleted, stored in private storage; or the uploaded file of a media record
   * waiting in a pending suggestion their projection shows, made by the file's
   * own uploader (so reviewers can see a contributor's photo before approving
   * it, but nobody can unlock someone else's upload by proposing a record for it).
   */
  async mediaFor(userId: string, mediaId: string, variant: 'full' | 'thumb' = 'full'): Promise<MediaAccessRpc> {
    const engine = this.engine;
    if (!engine || !activeMember(engine.state, userId)) return { status: 'no-tree' };
    const projected = this.projectionFor(engine, userId);
    const item = Object.prototype.hasOwnProperty.call(projected.media, mediaId) ? projected.media[mediaId] : undefined;
    if (item) {
      if (item.deletedAt !== undefined || item.storageKey.startsWith(EXTERNAL_KEY_PREFIX)) return { status: 'no-item' };
      if (variant === 'full') return { status: 'ok', mime: item.mime, fileId: mediaId };
      // The thumbnail is part of the item's record: whoever sees the item sees it, nobody else.
      const thumbId = item.thumb && this.treeId ? ownMediaId(this.treeId, item.thumb.storageKey) : null;
      return item.thumb && thumbId ? { status: 'ok', mime: item.thumb.mime, fileId: thumbId } : { status: 'no-item' };
    }
    if (variant !== 'full') return { status: 'no-item' };
    const upload = this.media?.get(mediaId);
    if (upload?.status === 'uploaded' && heldBySuggestion(pendingSuggestionMedia(projected), upload)) return { status: 'ok', mime: upload.mime, fileId: mediaId };
    return { status: 'no-item' };
  }

  private projectionFor(engine: TreeEngine, userId: string): TreeState {
    const day = dayKey(utcDay(Date.now()));
    const hit = this.projections.get(userId);
    this.projections.delete(userId);
    const entry = hit && hit.seq === engine.seq && hit.day === day ? hit : { seq: engine.seq, day, state: engine.projectedState(userId) };
    this.projections.set(userId, entry);
    for (const key of this.projections.keys()) {
      if (this.projections.size <= PROJECTION_CACHE_SIZE) break;
      this.projections.delete(key);
    }
    return entry.state;
  }

  /**
   * The daily media cleanup (see media-store.ts): lapsed reservations go;
   * uploads no record used within ORPHAN_UPLOAD_TTL_MS (and no pending
   * suggestion holds) and files of items deleted more than
   * MEDIA_PURGE_AFTER_MS ago (by the server's clock: when it committed the
   * deletion) are deleted from R2 and marked purged.
   */
  private async cleanMedia(now: number): Promise<void> {
    const engine = this.engine;
    const media = this.media;
    const treeId = this.treeId;
    if (!engine || !media || !treeId) return;
    const own = (id: string): string | null => {
      try {
        return mediaStorageKey(treeId, id);
      } catch {
        return null;
      }
    };
    /** Files to delete: a stalled upload's row is dropped, a purged item is marked purged for good. */
    const targets: Array<{ key: string; id: string; purge: boolean }> = [];
    for (const { mediaId, stalled } of media.lapsed(now)) {
      const key = stalled ? own(mediaId) : null;
      if (key) targets.push({ key, id: mediaId, purge: false });
      else media.drop(mediaId); // a reservation that never had a file
    }
    const pending = pendingSuggestionMedia(engine.state);
    const thumbs = new Set<string>();
    for (const m of Object.values(engine.state.media)) {
      const t = thumbIdOf(m);
      if (t !== null) thumbs.add(t);
    }
    for (const id of media.orphans(now)) {
      if (Object.prototype.hasOwnProperty.call(engine.state.media, id) || thumbs.has(id)) {
        media.markRecorded(id);
        continue;
      }
      const key = own(id);
      const row = media.get(id);
      if (!key || (row && heldBySuggestion(pending, row))) continue;
      targets.push({ key, id, purge: true });
    }
    const { expired, unseen } = expiredDeletions(engine.state, now, (id) => own(id) ?? '', media.deletionTimes());
    for (const id of unseen) media.noteDeletion(id, now);
    for (const m of expired) {
      if (!media.isPurged(m.id)) targets.push({ key: m.storageKey, id: m.id, purge: true });
      // The thumbnail's file goes with its item.
      const thumbId = m.thumb ? ownMediaId(treeId, m.thumb.storageKey) : null;
      if (m.thumb && thumbId && !media.isPurged(thumbId)) targets.push({ key: m.thumb.storageKey, id: thumbId, purge: true });
    }
    if (targets.length === 0) return;
    // Marked purged before the first await (see MediaUploads.markPurged): a record created or
    // restored while R2 deletes the files would otherwise be live with its file gone.
    const marked = new Set(media.markPurged(targets.filter((t) => t.purge).map((t) => t.id), now));
    let done = 0;
    try {
      for (; done < targets.length; done += R2_DELETE_BATCH) {
        const batch = targets.slice(done, done + R2_DELETE_BATCH);
        await this.env.MEDIA.delete(batch.map((t) => t.key));
        if (this.media !== media) return;
        for (const t of batch) {
          if (t.purge) media.purged(t.id, now);
          else media.drop(t.id);
        }
      }
    } catch (err) {
      // Files not deleted stay usable; the next daily run tries again.
      if (this.media === media) media.unmarkPurged(targets.slice(done).filter((t) => t.purge && marked.has(t.id)).map((t) => t.id));
      throw err;
    }
  }

  // ───────────── account deletion ─────────────

  /**
   * A member leaves by their own wish: like member.remove by an admin (their approved claims
   * are released), and their pending claims are rejected. Refused for the owner.
   */
  async leave(userId: string): Promise<RpcResult<{ left: true }>> {
    const engine = this.engine;
    const m = engine && activeMember(engine.state, userId);
    if (!engine || !m) return refusal('not-found', 'no such tree');
    if (m.role === 'owner') return refusal('conflict', 'the owner cannot leave the tree: hand it over to another member first, or delete it');
    const pending = Object.values(engine.state.claims).filter((c) => c.userId === userId && c.status === 'pending');
    const ops: OpBody[] = [...pending.map((c): OpBody => ({ type: 'claim.decide', id: c.id, status: 'rejected' })), { type: 'member.remove', userId }];
    const out = engine.submitServerOp({ type: 'batch', ops }, { actor: userId });
    if (out.kind === 'rejected') {
      console.error(`[tree ${this.treeId}] a member could not leave (${describe(out)})`);
      return refusal('unavailable', 'you could not be taken out of the tree right now; try again');
    }
    await this.flush();
    return { ok: true, left: true };
  }

  /**
   * Takes a deleted account out of the tree in one server batch, attributed to
   * the user: their approved claims are revoked (the node becomes unclaimed)
   * and pending ones rejected, their member record loses its display name and
   * node, and an active member is removed (their open sockets are closed).
   * What they wrote stays, attributed to their (now former) user id. What only
   * they could see on the nodes they claimed (now released, or released
   * earlier when they were removed) is erased in the same batch (tree/erasure.ts).
   * Refused for the owner. `changed` is false when there was nothing to do.
   *
   * The user is then recorded as departed: the policy lets only the server
   * change their member record and claims from then on, so neither an undo of
   * this batch (admins may undo anyone's ops) nor any client op can bring the
   * erased name, membership or claim back.
   */
  async removeUser(userId: string): Promise<RpcResult<{ changed: boolean }>> {
    const r = this.takeOut(userId);
    if (!r.ok) return r;
    // The account's sessions end with it: none of its sockets stays open (a removed member's already closed).
    await this.closeSessions(userId, null);
    if (!r.changed) return { ok: true, changed: false };
    await this.purgeErasedMedia(r.media);
    await this.flush();
    return { ok: true, changed: true };
  }

  /**
   * The synchronous part of removeUser: the server batch and the departed
   * mark. `media` lists the media items the erasure took, whose files must go.
   */
  private takeOut(userId: string): RpcResult<{ changed: boolean; media: string[] }> {
    const engine = this.engine;
    const store = this.store;
    if (!engine || !store) return { ok: true, changed: false, media: [] };
    const state = engine.state;
    const m = Object.prototype.hasOwnProperty.call(state.members, userId) ? state.members[userId] : undefined;
    if (m && m.removedAt === undefined && m.role === 'owner') return refusal('conflict', 'the owner cannot leave the tree; transfer ownership first');
    const ops: OpBody[] = [];
    let unclaims: string | undefined;
    for (const c of Object.values(state.claims)) {
      if (c.userId !== userId) continue;
      if (c.status === 'approved') {
        ops.push({ type: 'claim.decide', id: c.id, status: 'revoked' });
        if (c.personId === m?.personId) unclaims = c.personId;
      } else if (c.status === 'pending') ops.push({ type: 'claim.decide', id: c.id, status: 'rejected' });
    }
    if (m) {
      const unset: Array<'displayName' | 'personId'> = [];
      if (m.displayName !== undefined) unset.push('displayName');
      if (m.personId !== undefined && unclaims === undefined) unset.push('personId');
      if (unset.length > 0) ops.push({ type: 'member.patch', userId, patch: {}, unset });
      if (m.removedAt === undefined) ops.push({ type: 'member.remove', userId });
    }
    let erasure: ErasurePlan = { ops: [], media: [], failed: [] };
    // Also for a user who already left (their claims released by member.remove): what only they
    // saw is still in the tree, hidden, and would reach whoever claims their node next.
    if (ops.length > 0 || releasedBy(state, userId).size > 0) {
      // What only this user could see must not fall to the admins when their claim goes (tree/erasure.ts).
      const now = Date.now();
      erasure = planErasure(state, ops, { actor: userId, now }, utcDay(now));
      if (erasure.failed.length > 0) {
        console.error(`[tree ${this.treeId}] account removal: ${erasure.failed.length} record(s) only the user could see could not be erased: ${erasure.failed.map((e) => `${e.kind} ${e.id}`).join(', ')}`);
      }
      const all = [...erasure.ops, ...ops];
      if (all.length > 0) {
        const out = engine.submitServerOp({ type: 'batch', ops: all }, { actor: userId });
        if (out.kind === 'rejected') {
          console.error(`[tree ${this.treeId}] could not remove a deleted account (${describe(out)})`);
          return refusal('unavailable', 'the account could not be removed from a tree; try again');
        }
      }
    }
    store.markDeparted(userId, Date.now());
    if (ops.length === 0 && erasure.ops.length === 0) return { ok: true, changed: false, media: [] };
    this.projections.clear();
    return { ok: true, changed: true, media: [...erasure.media] };
  }

  /**
   * Deletes the files of media items an account removal erased, at once: they
   * are marked purged first (so the records can never be restored), then
   * deleted from R2. A failed delete leaves an unreachable object, logged.
   */
  private async purgeErasedMedia(ids: readonly string[]): Promise<void> {
    const treeId = this.treeId;
    const media = this.media;
    if (ids.length === 0 || !treeId || !media) return;
    const now = Date.now();
    const keys: string[] = [];
    for (const id of ids) {
      media.purged(id, now);
      try {
        keys.push(mediaStorageKey(treeId, id));
      } catch {
        // not an id of this tree's storage (cannot happen for a record the policy accepted)
      }
    }
    try {
      for (let i = 0; i < keys.length; i += R2_DELETE_BATCH) await this.env.MEDIA.delete(keys.slice(i, i + R2_DELETE_BATCH));
    } catch (err) {
      console.error(`[tree ${treeId}] could not delete the files of ${keys.length} erased media item(s):`, err);
    }
  }

  /**
   * Deletes the tree's data: closes every socket (not-found), deletes its R2
   * objects (media and backups), marks the directory row deleted and drops its
   * memberships and invites, then deletes all storage and the alarm.
   * Idempotent; a failed run is retried from the alarm.
   */
  async destroy(): Promise<void> {
    if (!SqlTreeStore.exists(this.ctx.storage)) {
      this.engine = null;
      this.store = null;
      this.closeAll('not-found', 'this tree was deleted');
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const store = this.store ?? SqlTreeStore.open(this.ctx.storage);
    const treeId = store.meta().treeId;
    store.setStatus('deleting');
    this.engine = null;
    this.media = null;
    this.projections.clear();
    this.store = store;
    this.closeAll('not-found', 'this tree was deleted');
    try {
      await deletePrefix(this.env.MEDIA, mediaPrefix(treeId));
      await deletePrefix(this.env.MEDIA, backupPrefix(treeId));
    } catch (err) {
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
      throw err;
    }
    try {
      const now = Date.now();
      await this.env.DB.batch([
        this.env.DB.prepare("UPDATE trees SET status = 'deleted', name = '(deleted)', deleted_at = coalesce(deleted_at, ?) WHERE id = ?").bind(now, treeId),
        this.env.DB.prepare('DELETE FROM memberships WHERE tree_id = ?').bind(treeId),
        this.env.DB.prepare('DELETE FROM invites WHERE tree_id = ?').bind(treeId),
      ]);
    } catch (err) {
      // The Worker updates the directory before calling destroy; this only repeats it.
      console.error(`[tree ${treeId}] could not update the tree directory:`, err);
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.store = null;
    this.treeId = null;
  }

  /** Harness check (smoke test): SQLite works in this object. Never used on a tree's object. */
  async ping(): Promise<number> {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS probe (n INTEGER)');
    sql.exec('INSERT INTO probe VALUES (1)');
    return sql.exec<{ c: number }>('SELECT count(*) AS c FROM probe').one().c;
  }
}
