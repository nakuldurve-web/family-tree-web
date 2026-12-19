/* Test doubles for the sync protocol: an in-memory reference server and a controllable loopback transport. */
export {
  ReferenceServer,
  type ReferenceServerOptions,
  type ServerConnection,
  type ServerStats,
  type Outcome,
  type Today,
} from './testing/server';
export { LoopbackTransport, flushAll, type LoopbackOptions, type LoopbackServer, type LoopbackEndpoint } from './testing/loopback';
export { jsonEqual } from './internal/equal';
