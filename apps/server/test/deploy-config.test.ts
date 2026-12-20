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
import type { Env } from '../src/env';
import { isLoopbackHost } from '../src/email';
import { parseJsonc } from './jsonc';

/** Every key of Env: the bindings, variables and secrets wrangler.jsonc must declare. */
const ENV_KEYS = ['TREE', 'DB', 'MEDIA', 'APP_ORIGIN', 'EMAIL_MODE', 'SESSION_SECRET'] as const satisfies readonly (keyof Env)[];
// Compile-time check that ENV_KEYS lists all of Env (src/env.ts is the source of truth).
const envKeysComplete: [Exclude<keyof Env, (typeof ENV_KEYS)[number]>] extends [never] ? true : never = true;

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

      it('deploys as its own Worker', () => {
        expect(environment(name).name).toBe(`family-tree-${name}`);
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
