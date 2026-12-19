/** Bindings and variables of the Worker (see wrangler.jsonc). */
export interface Env {
  TREE: DurableObjectNamespace<import('./tree-do').TreeDO>;
  DB: D1Database;
  MEDIA: R2Bucket;
  APP_ORIGIN: string;
  /** 'log' prints one-time codes to the console (dev), 'test' keeps them for tests. */
  EMAIL_MODE: string;
  SESSION_SECRET: string;
}
