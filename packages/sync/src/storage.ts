import { RECORD_LIMITS, parseHlc, type Op, type TreeState } from '@ft/core';
import { ClientOpSchema, HLC_PATTERN, IdSchema, OpSchema, UuidSchema } from '@ft/api-contract';
import type { PersistedTree, SyncStorage } from './types';
import { UNSYNCED_SEQ } from './types';

/**
 * In-memory SyncStorage. Values are kept as JSON text, like a real store would
 * serialise them, so callers never share objects with the stored copy.
 */
export class MemoryStorage implements SyncStorage {
  private readonly data = new Map<string, string>();
  /** Number of completed save() calls (lets tests check that saves are coalesced). */
  saves = 0;

  async load(treeId: string): Promise<PersistedTree | null> {
    const raw = this.data.get(treeId);
    return raw === undefined ? null : (JSON.parse(raw) as PersistedTree);
  }

  async save(treeId: string, data: PersistedTree): Promise<void> {
    this.data.set(treeId, JSON.stringify(data));
    this.saves++;
  }

  /** Synchronous read of the stored value (test helper). */
  peek(treeId: string): PersistedTree | null {
    const raw = this.data.get(treeId);
    return raw === undefined ? null : (JSON.parse(raw) as PersistedTree);
  }

  /** Stores arbitrary (possibly corrupt) data under a tree id (test helper). */
  putRaw(treeId: string, value: unknown): void {
    this.data.set(treeId, JSON.stringify(value));
  }

  delete(treeId: string): void {
    this.data.delete(treeId);
  }
}

const COLLECTIONS = [
  'persons',
  'names',
  'parentLinks',
  'unions',
  'ties',
  'events',
  'attributes',
  'places',
  'media',
  'notes',
  'termOverrides',
  'members',
  'claims',
  'suggestions',
] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type PersistedParseResult =
  | { ok: true; value: PersistedTree; droppedOps: number }
  | { ok: false; message: string };

/**
 * Validates data read back from storage (a validated boundary: the device store
 * may hold data from an older build or be corrupted). The confirmed state gets a
 * structural check only, since it came from the server through the validated
 * protocol; pending ops are re-validated against the client wire schema
 * (ClientOpSchema, which refuses projection-only bodies) because they are sent
 * again. The entries of server-side undos are never sent (an `undo` message
 * goes instead), so their bodies only need to be valid ops (OpSchema). Invalid
 * pending ops are dropped individually.
 */
export function parsePersistedTree(raw: unknown): PersistedParseResult {
  if (!isObj(raw)) return { ok: false, message: 'persisted tree is not an object' };
  const { confirmed, seq, pending, hlc, userId, undos } = raw;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < UNSYNCED_SEQ) {
    return { ok: false, message: 'persisted seq is not an integer >= -1' };
  }
  if (userId !== undefined && !IdSchema.safeParse(userId).success) return { ok: false, message: 'persisted userId is not a valid id' };
  if (!isObj(confirmed) || !isObj(confirmed.settings) || !COLLECTIONS.every((c) => isObj(confirmed[c]))) {
    return { ok: false, message: 'persisted confirmed state is malformed' };
  }
  if (!Array.isArray(pending)) return { ok: false, message: 'persisted pending ops are not an array' };
  const undoOf = new Map<string, string>();
  if (isObj(undos)) {
    for (const [undoOpId, target] of Object.entries(undos)) {
      if (UuidSchema.safeParse(undoOpId).success && UuidSchema.safeParse(target).success && undoOpId !== target) undoOf.set(undoOpId, target as string);
    }
  }
  const ops: Op[] = [];
  const kept: Record<string, string> = {};
  const seen = new Set<string>();
  let droppedOps = 0;
  for (const item of pending) {
    const id = isObj(item) && typeof item.opId === 'string' ? item.opId : undefined;
    const target = id !== undefined ? undoOf.get(id) : undefined;
    const r = (target !== undefined ? OpSchema : ClientOpSchema).safeParse(item);
    if (r.success && !seen.has(r.data.opId)) {
      seen.add(r.data.opId);
      ops.push(r.data as Op);
      if (target !== undefined) kept[r.data.opId] = target;
    } else droppedOps++;
  }
  // A clock past any storable time (from an op a server should have refused) would stamp every
  // later op with a time core refuses to apply; start the clock over instead.
  const clock = typeof hlc === 'string' && HLC_PATTERN.test(hlc) && parseHlc(hlc).time <= RECORD_LIMITS.millis ? hlc : null;
  return {
    ok: true,
    value: {
      confirmed: confirmed as unknown as TreeState,
      seq,
      pending: ops,
      hlc: clock,
      ...(userId !== undefined ? { userId: userId as string } : {}),
      ...(Object.keys(kept).length ? { undos: kept } : {}),
    },
    droppedOps,
  };
}
