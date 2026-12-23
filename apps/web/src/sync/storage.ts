/**
 * Device storage for @ft/sync: one IndexedDB object store keyed "<userId>/<treeId>", so a
 * device shared by several accounts never mixes their copies (SyncStorage keys are tree
 * ids only). When IndexedDB is missing or cannot be opened (private browsing in some
 * browsers), the adapter keeps the data in memory for the session instead.
 *
 * The SyncClient validates what it loads (parsePersistedTree), so this adapter returns the
 * stored value as is.
 */
import { MemoryStorage, type PersistedTree, type SyncStorage } from '@ft/sync';

export const DB_NAME = 'ft-sync';
export const STORE = 'trees';
const VERSION = 1;

const keyOf = (userId: string, treeId: string): string => `${userId}/${treeId}`;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

function defaultFactory(): IDBFactory | null {
  try {
    return typeof indexedDB !== 'undefined' ? indexedDB : null;
  } catch {
    return null;
  }
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = factory.open(DB_NAME, VERSION);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    r.onsuccess = () => {
      const db = r.result;
      // Another tab upgrading or deleting the database: let it, and reopen on next use.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    r.onerror = () => reject(r.error ?? new Error('IndexedDB could not be opened'));
    r.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  }).catch((err: unknown) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

/** Closes and forgets the cached connection (tests). */
export function resetDbCache(): void {
  const p = dbPromise;
  dbPromise = null;
  void p?.then((db) => db.close()).catch(() => {});
}

export class IdbSyncStorage implements SyncStorage {
  private fallback: MemoryStorage | null = null;

  constructor(
    private readonly userId: string,
    /** null: keep data in memory only. */
    private readonly factory: IDBFactory | null = defaultFactory(),
  ) {}

  private async db(): Promise<IDBDatabase | null> {
    if (this.fallback || !this.factory) {
      this.fallback ??= new MemoryStorage();
      return null;
    }
    try {
      return await openDb(this.factory);
    } catch {
      this.fallback = new MemoryStorage();
      return null;
    }
  }

  /** Whether data is only kept in memory (IndexedDB unavailable). */
  get inMemory(): boolean {
    return this.fallback !== null;
  }

  async load(treeId: string): Promise<PersistedTree | null> {
    const db = await this.db();
    if (!db) return this.fallback!.load(treeId);
    const tx = db.transaction(STORE, 'readonly');
    const value = await req(tx.objectStore(STORE).get(keyOf(this.userId, treeId)));
    return value === undefined ? null : (value as PersistedTree);
  }

  async save(treeId: string, data: PersistedTree): Promise<void> {
    const db = await this.db();
    if (!db) return this.fallback!.save(treeId, data);
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(data, keyOf(this.userId, treeId));
    await done(tx);
  }

  /** Deletes this device's copy of one tree (the user is no longer a member). */
  async remove(treeId: string): Promise<void> {
    const db = await this.db();
    if (!db) return;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(keyOf(this.userId, treeId));
    await done(tx);
  }
}

/** Deletes every tree copy stored for a user (sign-out on a shared device). */
export async function clearUserData(userId: string, factory: IDBFactory | null = defaultFactory()): Promise<void> {
  if (!factory) return;
  let db: IDBDatabase;
  try {
    db = await openDb(factory);
  } catch {
    return;
  }
  const tx = db.transaction(STORE, 'readwrite');
  // Keys are "<userId>/<treeId>"; "0" is the character after "/", so this range is exactly the user's keys.
  tx.objectStore(STORE).delete(IDBKeyRange.bound(`${userId}/`, `${userId}0`, false, true));
  await done(tx);
}

// ───────────── device id ─────────────

const NODE_KEY = 'ft.nodeId';

function randomToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A stable id for this browser (the sync hello's clientId and the HLC node id): a letter
 * plus 24 hex digits, kept in localStorage; a fresh one per page load when storage is off.
 */
export function deviceNodeId(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeLocalStorage()): string {
  const existing = storage?.getItem(NODE_KEY);
  if (existing && /^w[0-9a-f]{24}$/.test(existing)) return existing;
  const id = `w${randomToken()}`;
  try {
    storage?.setItem(NODE_KEY, id);
  } catch {
    // Storage full or disabled: the id lasts for this page load.
  }
  return id;
}

export function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}
