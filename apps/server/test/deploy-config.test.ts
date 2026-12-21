/**
 * Static checks of the deployment configuration (wrangler.jsonc and the D1
 * migrations), so a broken deploy shows up in the test run, not in production.
 *
 * Wrangler environments do NOT inherit vars, secrets, durable_objects,
 * d1_databases or r2_buckets from the top level; a named environment that
 * forgets one still deploys (wrangler only warns) and then runs with the
 * binding missing. These tests keep every environment complete and isolated.
 */
import { describe, expect, it } from 'vitest';
import { GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, ROUTES } from '@ft/api-contract';
import type { Env } from '../src/env';
import { isLoopbackHost } from '../src/email';
import { parseJsonc } from './jsonc';

/** The keys of Env that wrangler.jsonc must declare: bindings, variables and required secrets. */
const ENV_KEYS = ['TREE', 'DB', 'MEDIA', 'APP_ORIGIN', 'EMAIL_MODE', 'SESSION_SECRET'] as const satisfies readonly (keyof Env)[];
/**
 * Optional secrets: never in wrangler.jsonc (neither as vars nor as required secrets, which
 * would make every deploy demand them), set with `wrangler secret put` where wanted, and
 * listed in .dev.vars.example.
 */
const OPTIONAL_SECRETS = ['SCREEN_CODE_EMAILS', 'SCREEN_CODE_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'] as const satisfies readonly (keyof Env)[];
/**
 * Local test switches: never in wrangler.jsonc (any environment), passed on the `wrangler dev`
 * command line by the e2e scripts. REMOTE_MEDIA_TEST_ORIGINS is also ignored on any request
 * that did not arrive on a loopback host (src/remote-media.ts).
 */
const LOCAL_TEST_VARS = ['REMOTE_MEDIA_TEST_ORIGINS'] as const satisfies readonly (keyof Env)[];
// Compile-time check that the lists cover all of Env (src/env.ts is the source of truth).
const envKeysComplete: [Exclude<keyof Env, (typeof ENV_KEYS)[number] | (typeof OPTIONAL_SECRETS)[number] | (typeof LOCAL_TEST_VARS)[number]>] extends [never]
  ? true
  : never = true;

/** Server paths that are not contract routes (src/app.ts and the modules it registers). */
const NON_CONTRACT_PATHS = ['/health', '/invite/CODE', '/media/upload/TOKEN', '/media/file/TOKEN', '/trees/ID/sync', GOOGLE_START_PATH, GOOGLE_CALLBACK_PATH];
/** The web app's own routes (served from the static assets, index.html for unknown paths). */
const SPA_PATHS = ['/', '/index.html', '/signin', '/t/ID', '/t/ID/person/P', '/join/CODE', '/assets/index-abc123.js', '/favicon.ico'];

/** The named environments that are deployed (the top level is local development and tests). */
const DEPLOYED_ENVS = ['staging', 'production'] as const;

/** D1 id placeholder for an environment whose database has not been created yet (see README). */
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';

interface WranglerEnv {
  name?: string;
  vars?: Record<string, string>;
  secrets?: { required?: string[] };
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  d1_databases?: { binding: string; database_name: string; database_id: string; migrations_dir?: string }[];
  r2_buckets?: { binding: string; bucket_name: string }[];
  migrations?: unknown;
  assets?: { directory?: string; binding?: string; not_found_handling?: string; run_worker_first?: boolean | string[] };
  observability?: { enabled?: boolean; logs?: { enabled?: boolean; invocation_logs?: boolean } };
}

interface WranglerConfig extends WranglerEnv {
  $schema?: string;
  main: string;
  compatibility_date: string;
  compatibility_flags?: string[];
  migrations: { tag: string; new_sqlite_classes?: string[]; new_classes?: string[] }[];
  env?: Record<string, WranglerEnv>;
}

const files = import.meta.glob('../wrangler.jsonc', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const config = parseJsonc(files['../wrangler.jsonc'] ?? '') as WranglerConfig;

function environment(name: (typeof DEPLOYED_ENVS)[number]): WranglerEnv {
  const env = config.env?.[name];
  if (!env) throw new Error(`wrangler.jsonc has no env.${name}`);
  return env;
}

/** The binding, variable and secret names an environment declares. */
function declaredNames(env: WranglerEnv): string[] {
  return [
    ...(env.durable_objects?.bindings ?? []).map((b) => b.name),
    ...(env.d1_databases ?? []).map((d) => d.binding),
    ...(env.r2_buckets ?? []).map((r) => r.binding),
    ...Object.keys(env.vars ?? {}),
    ...(env.secrets?.required ?? []),
  ].sort();
}

/** The parts of an environment that must match the top level exactly (all but resource names, ids and var values). */
function shape(env: WranglerEnv) {
  return {
    durableObjects: env.durable_objects?.bindings ?? [],
    d1: (env.d1_databases ?? []).map((d) => ({ binding: d.binding, migrations_dir: d.migrations_dir })),
    r2: (env.r2_buckets ?? []).map((r) => r.binding),
    vars: Object.keys(env.vars ?? {}).sort(),
    secrets: env.secrets?.required ?? [],
  };
}

describe('wrangler.jsonc', () => {
  it('parses, and points $schema at the schema of the installed wrangler', () => {
    expect(envKeysComplete).toBe(true);
    expect(config.main).toBe('src/index.ts');
    // wrangler is a dependency of apps/server, so it is installed in apps/server/node_modules.
    expect(config.$schema).toBe('./node_modules/wrangler/config-schema.json');
  });

  it('declares exactly the bindings, variables and secrets of Env', () => {
    expect(declaredNames(config)).toEqual([...ENV_KEYS].sort());
  });

  it('declares SESSION_SECRET as a required secret, never as a plain variable', () => {
    expect(config.secrets?.required).toEqual(['SESSION_SECRET']);
    expect(config.vars).not.toHaveProperty('SESSION_SECRET');
  });

  it('keeps the optional secrets out of the file and documents them in .dev.vars.example', () => {
    const example = Object.values(import.meta.glob('../.dev.vars.example', { query: '?raw', import: 'default', eager: true }))[0] as string;
    expect(example).toContain('SESSION_SECRET=');
    for (const env of [config, ...DEPLOYED_ENVS.map(environment)]) {
      for (const key of OPTIONAL_SECRETS) {
        expect(env.vars ?? {}).not.toHaveProperty(key);
        expect(env.secrets?.required ?? []).not.toContain(key);
      }
    }
    for (const key of OPTIONAL_SECRETS) expect(example).toMatch(new RegExp(`^${key}=$`, 'm'));
  });

  it('never sets the local test switches in any environment', () => {
    for (const env of [config, ...DEPLOYED_ENVS.map(environment)]) {
      for (const key of LOCAL_TEST_VARS) {
        expect(env.vars ?? {}).not.toHaveProperty(key);
        expect(env.secrets?.required ?? []).not.toContain(key);
      }
    }
  });

  it('serves the built web app from the same Worker, with every server path going to the Worker first', () => {
    const assets = config.assets;
    expect(assets).toMatchObject({ directory: '../web/dist', not_found_handling: 'single-page-application' });
    const patterns = assets?.run_worker_first;
    if (!Array.isArray(patterns)) throw new Error('assets.run_worker_first must list the server paths');
    const toWorker = (path: string) => patterns.some((p) => (p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p));
    const serverPaths = [...Object.values(ROUTES).map((r) => r.path.replace(/:[A-Za-z]+/g, 'X')), ...NON_CONTRACT_PATHS];
    for (const path of serverPaths) expect(toWorker(path), path).toBe(true);
    for (const path of SPA_PATHS) expect(toWorker(path), path).toBe(false);
    // Assets are inherited by the environments; an override could drop the server paths.
    for (const name of DEPLOYED_ENVS) expect(environment(name).assets).toBeUndefined();
  });

  it('keeps local-development defaults at the top level', () => {
    const origin = new URL(config.vars?.APP_ORIGIN ?? '');
    expect(isLoopbackHost(origin.hostname)).toBe(true);
    expect(config.vars?.EMAIL_MODE).toBe('log');
    expect(config.d1_databases?.[0]?.database_id).toBe(PLACEHOLDER_ID);
  });

  it('stores TreeDO in SQLite from its first migration, for every environment', () => {
    const sqliteClasses = config.migrations.flatMap((m) => m.new_sqlite_classes ?? []);
    expect(config.migrations[0]?.new_sqlite_classes).toContain('TreeDO');
    expect(config.migrations.flatMap((m) => m.new_classes ?? [])).toEqual([]);
    for (const b of config.durable_objects?.bindings ?? []) expect(sqliteClasses).toContain(b.class_name);
    // Migrations are inherited; an environment that overrides them could diverge from the class history.
    for (const name of DEPLOYED_ENVS) expect(environment(name).migrations).toBeUndefined();
  });

  it('enables Workers Logs for console output but not invocation logs (URLs carry invite codes and media tokens)', () => {
    expect(config.observability?.enabled).toBe(true);
    expect(config.observability?.logs?.invocation_logs).toBe(false);
    for (const name of DEPLOYED_ENVS) expect(environment(name).observability).toBeUndefined();
  });

  for (const name of DEPLOYED_ENVS) {
    describe(`env.${name}`, () => {
      it('repeats every non-inheritable binding, variable and secret of the top level', () => {
        expect(shape(environment(name))).toEqual(shape(config));
        expect(declaredNames(environment(name))).toEqual([...ENV_KEYS].sort());
      });

      it('is configured for a deployed host', () => {
        const env = environment(name);
        const origin = env.vars?.APP_ORIGIN ?? '';
        const url = new URL(origin);
        expect(url.protocol).toBe('https:');
        expect(url.origin).toBe(origin);
        expect(isLoopbackHost(url.hostname)).toBe(false);
        // 'log' and 'test' fail closed off loopback anyway; a deployment names its provider.
        expect(['log', 'test']).not.toContain(env.vars?.EMAIL_MODE);
      });

      it(name === 'staging' ? 'uses test sign-in (codes on screen for invited testers)' : 'has no test sign-in', () => {
        expect(environment(name).vars?.EMAIL_MODE).toBe(name === 'staging' ? 'screen' : 'unconfigured');
      });

      it('deploys as its own Worker', () => {
        // Staging is the Worker "family-tree" (URL https://family-tree.<subdomain>.workers.dev).
        expect(environment(name).name).toBe(name === 'staging' ? 'family-tree' : `family-tree-${name}`);
        expect(environment(name).name).not.toBe(config.name);
      });
    });
  }

  it('gives every environment its own D1 database and R2 bucket', () => {
    const all = [config, ...DEPLOYED_ENVS.map(environment)];
    const databases = all.flatMap((e) => (e.d1_databases ?? []).map((d) => d.database_name));
    const buckets = all.flatMap((e) => (e.r2_buckets ?? []).map((r) => r.bucket_name));
    const ids = all.flatMap((e) => (e.d1_databases ?? []).map((d) => d.database_id)).filter((id) => id !== PLACEHOLDER_ID);
    expect(new Set(databases).size).toBe(databases.length);
    expect(new Set(buckets).size).toBe(buckets.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(databases).toHaveLength(all.length);
    expect(buckets).toHaveLength(all.length);
  });
});

describe('D1 migrations', () => {
  it('are numbered consecutively, so wrangler d1 migrations apply runs them in order', () => {
    const names = Object.keys(import.meta.glob('../migrations/*', { query: '?raw', import: 'default', eager: true }))
      .map((p) => p.replace('../migrations/', ''))
      .sort();
    expect(names.length).toBeGreaterThanOrEqual(3);
    names.forEach((n, i) => {
      expect(n).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
      expect(Number(n.slice(0, 4))).toBe(i + 1);
    });
  });
});
