/* PUBLIC API: local-first sync client. Test doubles (reference server, loopback transport) live in "@ft/sync/testing". */
export type {
  PersistedTree,
  SyncStorage,
  Transport,
  TransportStatus,
  SyncStatus,
  SyncEvent,
  StateCause,
  ResyncReason,
  SyncErrorCode,
  SyncClientOptions,
} from './types';
export { UNSYNCED_SEQ } from './types';
export { MemoryStorage, parsePersistedTree, type PersistedParseResult } from './storage';
export { SyncClient } from './client';
export {
  WebSocketTransport,
  type WebSocketLike,
  type WebSocketTransportOptions,
  type WebSocketTransportError,
  type TransportTimers,
  type ReconnectPolicy,
  type DisconnectInfo,
} from './websocket';
