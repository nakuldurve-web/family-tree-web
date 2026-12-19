import type { Op, Role, TreeState, UserId } from '@ft/core';
import type { ClientMessage, OpRejectCode, ServerMessage, WsErrorCode } from '@ft/api-contract';

/**
 * What a client keeps on the device for one tree.
 *
 * `seq` is the server log position `confirmed` corresponds to. UNSYNCED_SEQ (-1)
 * means no snapshot has been received yet: `confirmed` is then an empty
 * placeholder and `pending` holds edits made before the first sync.
 *
 * `userId` is the user the data belongs to (`confirmed` is that user's
 * projection and `pending` their ops). A client never loads another user's data.
 * Absent in data written by older builds.
 */
export interface PersistedTree {
  confirmed: TreeState;
  seq: number;
  /** The queue in order: ops, and the entries of server-side undos (see `undos`). */
  pending: Op[];
  hlc: string | null;
  userId?: UserId;
  /**
   * Server-side undos still waiting for the server: undoOpId (the opId of their
   * entry in `pending`) → the opId they undo. Such an entry is sent as an `undo`
   * message; its body is only the inverse shown until the server answers. Absent
   * when there are none (and in data written by older builds).
   */
  undos?: Record<string, string>;
}

/** `PersistedTree.seq` value meaning "no confirmed state yet" (the next hello sends lastSeq null). */
export const UNSYNCED_SEQ = -1;

/**
 * Device storage adapter (IndexedDB / OPFS SQLite on the web, expo-sqlite on mobile).
 * Keys are tree ids only, so an app shared by several accounts on one device should
 * give each user their own adapter (or key prefix): a client refuses data written for
 * another user, and does not overwrite it while it holds that user's unsent ops.
 */
export interface SyncStorage {
  load(treeId: string): Promise<PersistedTree | null>;
  save(treeId: string, data: PersistedTree): Promise<void>;
}

export type TransportStatus = 'connecting' | 'open' | 'closed';

/**
 * A message channel to the tree's sync endpoint. Implementations parse and
 * validate incoming frames (parseServerMessage) before calling `onMessage`
 * listeners, and own the reconnect policy: after an unexpected close they go
 * back to 'connecting' / 'open' on their own until `close()` is called.
 */
export interface Transport {
  /** Current state, when the implementation can tell (lets a client attach to an already open transport). */
  readonly status?: TransportStatus;
  connect(): void;
  close(): void;
  /** Only called while the transport is 'open'. */
  send(msg: ClientMessage): void;
  onMessage(cb: (msg: ServerMessage) => void): () => void;
  onStatus(cb: (s: TransportStatus) => void): () => void;
}

export type SyncStatus = TransportStatus;

/** Why the optimistic or confirmed state changed. */
export type StateCause = 'load' | 'local' | 'remote' | 'snapshot' | 'ack' | 'rejected' | 'suggested';

export type ResyncReason =
  /** An `ops` message skipped a seq (a message was lost); the client asks again from its last seq. */
  | 'gap'
  /** A confirmed op could not be applied to the client's copy; the client asks for a fresh snapshot. */
  | 'diverged'
  /** Ops arrived before any snapshot. */
  | 'no-base';

export type SyncErrorCode =
  /** From the server's `error` frame; also 'unauthorized' (fatal) when its welcome names a user other than the client's. */
  | WsErrorCode
  /** SyncStorage.load/save failed, or persisted data was unusable. */
  | 'storage'
  /** A confirmed op from the server failed to apply locally (followed by a resync). */
  | 'apply'
  /** The server broke the protocol (e.g. a chunked snapshot out of order); the client reconnects. */
  | 'protocol';

export type SyncEvent =
  | { type: 'state'; cause: StateCause }
  | { type: 'status'; status: SyncStatus }
  /** `undoOf` is set when `op` is the entry of a server-side undo: the opId it tried to undo. */
  | { type: 'rejected'; op: Op; code: OpRejectCode; message: string; undoOf?: string }
  | { type: 'suggested'; op: Op; suggestionId: string }
  | { type: 'resync'; reason: ResyncReason; lastSeq: number | null }
  | { type: 'welcome'; role: Role; userId: UserId; personId?: string; seq: number }
  | { type: 'error'; code: SyncErrorCode; message: string; fatal: boolean };

export interface SyncClientOptions {
  treeId: string;
  userId: UserId;
  /** Stable per-device id: sent as hello.clientId and used as the HLC node id. */
  nodeId: string;
  storage: SyncStorage;
  transport: Transport;
  /** Wall clock in epoch ms (default Date.now). */
  now?: () => number;
  /** Op id generator (default crypto.randomUUID); must return RFC 4122 UUIDs. */
  newOpId?: () => string;
  /**
   * How many inverses of applied ops are kept to show an undo optimistically
   * (default 1000). Undo itself is server-side: see SyncClient.undo.
   */
  historyLimit?: number;
}
