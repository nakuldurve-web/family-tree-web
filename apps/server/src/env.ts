import type { Context } from 'hono';

/** Bindings and variables of the Worker (see wrangler.jsonc). */
export interface Env {
  TREE: DurableObjectNamespace<import('./tree-do').TreeDO>;
  /** D1 "accounts" (schema in migrations/). */
  DB: D1Database;
  /** Private media (R2). */
  MEDIA: R2Bucket;
  /** Origin of the web app (e.g. "https://app.example"): the only CORS origin, and an allowed Origin for CSRF checks. */
  APP_ORIGIN: string;
  /**
   * How sign-in emails are delivered (see src/email.ts): 'log' prints them to
   * the console and 'test' records them in a D1 table — both for local
   * development and tests only, and refused on any non-loopback host;
   * 'screen' is test sign-in (src/auth/screen-codes.ts): no email at all, the
   * code is shown on the page to invited testers; any other value names a
   * provider, and one that is not implemented fails closed.
   */
  EMAIL_MODE: string;
  /**
   * Secret, at least 32 characters (`.dev.vars` locally; `wrangler secret put
   * SESSION_SECRET --env <env>` when deployed; required by wrangler.jsonc):
   * keys the HMACs of sign-in codes, rate-limit keys and media upload/download
   * tokens. Rotating it invalidates pending codes and outstanding media URLs
   * (minutes-long) and restarts rate-limit windows; sessions and invites are
   * unaffected (their ids are plain SHA-256 of random tokens).
   */
  SESSION_SECRET: string;

  // Optional secrets: never in wrangler.jsonc. Set them with `wrangler secret put <NAME> --env <env>`
  // (or in .dev.vars locally) only where the feature is wanted; unset means the feature is off.

  /**
   * Test sign-in (EMAIL_MODE 'screen'): the invited testers' addresses, separated by commas
   * or whitespace (matched case-insensitively). A secret so that no tester's address is
   * ever committed.
   */
  SCREEN_CODE_EMAILS?: string;
  /** Test sign-in: the testers' shared key, at least 12 characters (shorter turns test sign-in off). */
  SCREEN_CODE_KEY?: string;
  /** "Sign in with Google": the OAuth client id (src/auth/google.ts). Both Google values must be set. */
  GOOGLE_CLIENT_ID?: string;
  /** "Sign in with Google": the OAuth client secret. */
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Local end-to-end tests only (src/remote-media.ts): loopback origins photos may be copied
   * from, comma-separated (e.g. "http://127.0.0.1:8899"). Honoured only for requests that
   * arrive on a loopback host, so it can never take effect on a deployed Worker; never set it
   * in wrangler.jsonc (a deploy-config test checks).
   */
  REMOTE_MEDIA_TEST_ORIGINS?: string;
}

/** Hono environment of the app. */
export interface AppEnv {
  Bindings: Env;
}

export type AppContext = Context<AppEnv>;
