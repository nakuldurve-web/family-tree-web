/**
 * PUBLIC API: authoritative, storage-agnostic engine for one tree (op log,
 * authorization, per-viewer projection, sync protocol). See engine.ts for the
 * protocol rules.
 *
 * Hosting it (e.g. in the tree's Durable Object):
 * - persistence: implement TreeStorePort. `commit` receives the log entry, its
 *   inverse, the records it changed (before and after; members, claims and
 *   suggestions included), the settings when they changed, the projection day
 *   and the outcomes to store; `recordOutcome` stores rejections. Both are called
 *   synchronously inside the engine call (a DO wraps them in its SQLite storage).
 * - rebuild after eviction: `new TreeEngine({ state, seq, outcomes, history,
 *   headDay, loader, store })` with the records, the head, the outcomes (or a
 *   loader that looks them up) and the last commit records (MemoryTreeStore's
 *   engineOptions() shows the shape). Pass `headDay` (today) for a new tree.
 * - sockets: `connect(userId, sink)` per WebSocket; persist `meta` (from the
 *   sink's meta callback) as the socket attachment and, after hibernation,
 *   `restore(meta, sink)`; feed frames to `receiveRaw`.
 * - hooks: `policy` (plan limits), `onGovernanceChange` (mirror membership),
 *   `submitServerOp` (e.g. accepting an invite), `refreshDay()` from an alarm.
 */
export * from './types';
export { TreeEngine, type EngineConnection, type UndoRequest } from './engine';
export { MemoryTreeStore } from './memory-store';
export { bodyOf, contextOf, chunkOps, fitsInOneMessage } from './internal/ops';
export { jsonEqual } from './internal/equal';
