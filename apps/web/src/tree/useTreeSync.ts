/**
 * One tree's live copy: a SyncClient over the tree's WebSocket (cookie auth, same origin),
 * persisted per user and tree in IndexedDB so a reload opens at once and offline edits
 * survive. Re-renders on every state, status and welcome event.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { syncPath } from '@ft/api-contract';
import { OpError, type Op, type OpBody, type Role, type TreeState } from '@ft/core';
import { SyncClient, WebSocketTransport, type SyncErrorCode, type SyncEvent, type SyncStatus } from '@ft/sync';
import { deviceNodeId, IdbSyncStorage } from '../sync/storage';

/** The sync endpoint URL for this page's origin (ws: on http, wss: on https). */
export function syncUrl(treeId: string, loc: Pick<Location, 'protocol' | 'host'> = location): string {
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}${syncPath(treeId)}`;
}

/** Close codes after which reconnecting cannot help (the client also stops on their error frames). */
const FATAL_CLOSE = new Set([4401, 4403, 4404, 4426]);

export interface TreeSync {
  client: SyncClient | null;
  /** The optimistic state, or null before anything was loaded or received. */
  state: TreeState | null;
  status: SyncStatus;
  pending: number;
  role: Role | null;
  /** The viewer's claimed node per the server's welcome (the state's member record is used once synced). */
  welcomePersonId: string | null;
  /** A fatal connection error ('not-found' = no such tree or not a member). */
  fatal: SyncErrorCode | null;
  /** Disconnects and deletes this device's copy (the user left the tree or deleted it). */
  forget(): Promise<void>;
  /** Submits a body; returns the op, or null after reporting why it cannot apply. */
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
}

export interface TreeSyncHandlers {
  onRejected(message: string): void;
  onSuggested(): void;
  onUnauthorized(): void;
  /** Repeated failures to connect: the session may have ended (a refused handshake is invisible to scripts). */
  onConnectTrouble?(): void;
  /** Asks the server whether the user is still a member; false only when it says no. */
  stillMember?(): Promise<boolean>;
  onError?(message: string): void;
}

export function useTreeSync(treeId: string, userId: string, handlers: TreeSyncHandlers): TreeSync {
  const [, setVersion] = useState(0);
  const [client, setClient] = useState<SyncClient | null>(null);
  const [fatal, setFatal] = useState<SyncErrorCode | null>(null);
  const [welcomePersonId, setWelcomePersonId] = useState<string | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  const forgetRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    setFatal(null);
    let troubleReported = false;
    const transport = new WebSocketTransport({
      url: () => syncUrl(treeId),
      shouldReconnect: (info) => {
        if (info.code !== undefined && FATAL_CLOSE.has(info.code)) return false;
        if (info.attempts >= 3 && !troubleReported) {
          troubleReported = true;
          h.current.onConnectTrouble?.();
          checkMembership();
        }
        return true;
      },
    });
    const storage = new IdbSyncStorage(userId);
    const c = new SyncClient({ treeId, userId, nodeId: deviceNodeId(), storage, transport });
    // Someone taken out of the tree must not keep its copy on their device.
    let left = false;
    function checkMembership() {
      void h.current
        .stillMember?.()
        .then(async (member) => {
          if (member || left) return;
          setFatal('not-found');
          await forget();
        })
        .catch(() => {});
    }
    async function forget() {
      left = true;
      c.stop();
      await c.flush();
      await storage.remove(treeId);
    }
    forgetRef.current = forget;
    const unsub = c.subscribe((ev: SyncEvent) => {
      switch (ev.type) {
        case 'rejected':
          h.current.onRejected(ev.message);
          break;
        case 'suggested':
          h.current.onSuggested();
          break;
        case 'welcome':
          setWelcomePersonId(ev.personId ?? null);
          troubleReported = false;
          break;
        case 'error':
          if (ev.fatal) {
            if (ev.code === 'unauthorized') h.current.onUnauthorized();
            else {
              setFatal(ev.code);
              if (ev.code === 'forbidden' || ev.code === 'not-found') checkMembership();
            }
          } else if (ev.code === 'storage') h.current.onError?.(ev.message);
          break;
        default:
          break;
      }
      setVersion((v) => v + 1);
    });
    setClient(c);
    void c.start().catch((err: unknown) => h.current.onError?.(err instanceof Error ? err.message : String(err)));

    // Come back quickly after the phone wakes up or the network returns.
    const kick = () => {
      if (document.visibilityState === 'visible' && c.status !== 'open' && !left && navigator.onLine !== false) {
        c.stop();
        void c.start();
      }
    };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', kick);
    return () => {
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', kick);
      unsub();
      c.stop();
    };
  }, [treeId, userId]);

  const submit = useCallback(
    (body: OpBody): Op | null => {
      if (!client) return null;
      try {
        return client.submit(body);
      } catch (err) {
        h.current.onRejected(err instanceof OpError ? err.message : err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [client],
  );

  const undo = useCallback(
    (opId: string): Op | null => {
      if (!client) return null;
      try {
        return client.undo(opId);
      } catch (err) {
        h.current.onRejected(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [client],
  );
  const forget = useCallback(() => forgetRef.current(), []);

  const state = client && client.synced ? client.state : null;
  // The tree first: the client's role is the last connection's, and an admin may change it meanwhile.
  const mine = state?.members[userId];
  const role = mine && mine.removedAt === undefined ? mine.role : (client?.role ?? null);
  // Recomputed on every render (the version bump), so these are current.
  return useMemo(
    () => ({ client, state, status: client?.status ?? 'connecting', pending: client?.pending.length ?? 0, role, welcomePersonId, fatal, submit, undo, forget }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, state, client?.status, client?.pending.length, role, welcomePersonId, fatal, submit, undo, forget],
  );
}
