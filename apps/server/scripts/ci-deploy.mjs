#!/usr/bin/env node
/**
 * Deploys a named environment (default: staging) from CI, with nothing set up by hand
 * beforehand. Used by .github/workflows/deploy-staging.yml; also runnable locally with
 * CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID set.
 *
 *   node scripts/ci-deploy.mjs [--env staging] [--dry-run]
 *
 * Steps:
 * 1. Reads wrangler.jsonc and finds the environment's D1 database and R2 bucket names.
 * 2. Creates the D1 database and the R2 bucket when they do not exist yet (a database id
 *    already written in wrangler.jsonc is used as it is).
 * 3. Works out APP_ORIGIN: the APP_ORIGIN environment variable if set, else the value in
 *    wrangler.jsonc unless it is still the placeholder, else the Worker's workers.dev URL
 *    (https://<worker name>.<account subdomain>.workers.dev, from the Cloudflare API).
 * 4. Writes the filled-in configuration to .wrangler-deploy.json next to wrangler.jsonc
 *    (git-ignored; it holds ids and the origin, no secrets).
 * 5. Applies the D1 migrations remotely.
 * 6. Deploys with the Worker secrets taken from the environment (SESSION_SECRET, required;
 *    SCREEN_CODE_EMAILS, SCREEN_CODE_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, optional),
 *    passed in a temporary secrets file (mode 600, deleted afterwards). Secrets that are not
 *    set are left as they are on the Worker (wrangler keeps existing secrets).
 * 7. Checks GET /health on the deployed URL.
 *
 * --dry-run skips every Cloudflare call (placeholder database id, wrangler deploy --dry-run),
 * to check the generated configuration and the bundle.
 *
 * Nothing here prints secret values.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPlaceholder as webIsPlaceholder } from './web-dist.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler');
export const GENERATED_CONFIG = '.wrangler-deploy.json';
export const PLACEHOLDER_DB_ID = '00000000-0000-0000-0000-000000000000';
export const OPTIONAL_SECRETS = ['SCREEN_CODE_EMAILS', 'SCREEN_CODE_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];

// ───────────── pure helpers (tested in ci-deploy.test.mjs) ─────────────

/** JSONC → JSON text: removes // and /* *\/ comments and trailing commas, leaving strings alone. */
export function stripJsonc(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // Trailing commas (outside strings: strings were copied verbatim above, and a "," followed
  // only by whitespace and a closing bracket cannot occur inside a JSON string we kept).
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function readConfig(path) {
  return JSON.parse(stripJsonc(readFileSync(path, 'utf8')));
}

/** The names this deploy needs from the environment's configuration. */
export function environmentNames(config, envName) {
  const env = config.env?.[envName];
  if (!env) throw new Error(`wrangler.jsonc has no environment "${envName}"`);
  const db = env.d1_databases?.[0];
  const bucket = env.r2_buckets?.[0];
  if (!env.name || !db?.database_name || !bucket?.bucket_name) throw new Error(`environment "${envName}" needs a name, a D1 database and an R2 bucket`);
  return { workerName: env.name, databaseName: db.database_name, databaseId: db.database_id, bucketName: bucket.bucket_name, appOrigin: env.vars?.APP_ORIGIN };
}

/** True for an APP_ORIGIN value that still needs replacing. */
export function isPlaceholderOrigin(origin) {
  return typeof origin !== 'string' || origin === '' || origin.includes('your-subdomain') || /\.invalid(?:[:/]|$)/.test(origin);
}

/** A copy of the configuration with the environment's database id and APP_ORIGIN filled in. */
export function fillConfig(config, envName, { databaseId, appOrigin }) {
  const out = structuredClone(config);
  const env = out.env[envName];
  env.d1_databases[0].database_id = databaseId;
  env.vars = { ...env.vars, APP_ORIGIN: appOrigin };
  return out;
}

/** The Worker secrets to upload: SESSION_SECRET (required, at least 32 characters) and the optional ones that are set. */
export function secretsFromEnv(env) {
  const session = env.SESSION_SECRET ?? '';
  if (session.length < 32) throw new Error('SESSION_SECRET is missing or shorter than 32 characters (add it as a GitHub secret; see docs/deploy-staging.md)');
  const out = { SESSION_SECRET: session };
  for (const k of OPTIONAL_SECRETS) if (typeof env[k] === 'string' && env[k].trim() !== '') out[k] = env[k];
  return out;
}

/** A normalised origin (https, no path), or throws. */
export function normaliseOrigin(origin) {
  const u = new URL(origin.trim());
  if (u.protocol !== 'https:') throw new Error('APP_ORIGIN must start with https://');
  return u.origin;
}

// ───────────── Cloudflare calls ─────────────

function wrangler(args, { capture = false } = {}) {
  const r = spawnSync(WRANGLER, args, { cwd: ROOT, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', env: process.env });
  if (r.error) throw r.error;
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function d1DatabaseId(name) {
  const r = wrangler(['d1', 'list', '--json'], { capture: true });
  if (r.status !== 0) throw new Error(`wrangler d1 list failed:\n${r.stderr || r.stdout}`);
  const list = JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
  return list.find((d) => d.name === name)?.uuid ?? null;
}

function ensureD1(name) {
  let id = d1DatabaseId(name);
  if (id) {
    console.log(`D1 database ${name} exists.`);
    return id;
  }
  console.log(`Creating D1 database ${name} …`);
  const r = wrangler(['d1', 'create', name], { capture: true });
  if (r.status !== 0) throw new Error(`wrangler d1 create failed:\n${r.stderr || r.stdout}`);
  id = d1DatabaseId(name);
  if (!id) throw new Error(`created D1 database ${name} but cannot find it in wrangler d1 list`);
  return id;
}

function ensureR2(name) {
  const r = wrangler(['r2', 'bucket', 'create', name], { capture: true });
  const text = `${r.stdout}\n${r.stderr}`;
  if (r.status === 0) console.log(`Created R2 bucket ${name}.`);
  else if (/already exists|10004/i.test(text)) console.log(`R2 bucket ${name} exists.`);
  else {
    const hint = /10042|enable R2|purchase/i.test(text) ? '\nR2 may need to be enabled once in the Cloudflare dashboard (R2 Object Storage), even on the free plan.' : '';
    throw new Error(`wrangler r2 bucket create failed:\n${text.trim()}${hint}`);
  }
}

async function workersSubdomain() {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are needed to find the workers.dev subdomain (or set APP_ORIGIN)');
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/subdomain`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => null);
  const sub = body?.result?.subdomain;
  if (!res.ok || typeof sub !== 'string' || !sub) {
    throw new Error(
      'Could not read your workers.dev subdomain. Open Workers & Pages in the Cloudflare dashboard once to choose one ' +
        '(or set the APP_ORIGIN variable on GitHub to the Worker URL).',
    );
  }
  return sub;
}

async function checkHealth(origin) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) {
        console.log(`Health check passed: ${origin}/health`);
        return;
      }
    } catch {
      // DNS for a brand-new workers.dev name can take a moment.
    }
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
  throw new Error(`deployed, but ${origin}/health did not answer OK`);
}

// ───────────── main ─────────────

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const envIndex = argv.indexOf('--env');
  const envName = envIndex >= 0 ? argv[envIndex + 1] : 'staging';
  const config = readConfig(join(ROOT, 'wrangler.jsonc'));
  const names = environmentNames(config, envName);

  if (!dryRun && webIsPlaceholder()) throw new Error('the web app is not built: run `pnpm --filter @ft/web build` first');

  let databaseId = names.databaseId && names.databaseId !== PLACEHOLDER_DB_ID ? names.databaseId : null;
  let appOrigin = process.env.APP_ORIGIN?.trim() ? normaliseOrigin(process.env.APP_ORIGIN) : !isPlaceholderOrigin(names.appOrigin) ? normaliseOrigin(names.appOrigin) : null;
  if (dryRun) {
    databaseId ??= PLACEHOLDER_DB_ID;
    appOrigin ??= `https://${names.workerName}.example.workers.dev`;
  } else {
    databaseId ??= ensureD1(names.databaseName);
    ensureR2(names.bucketName);
    appOrigin ??= `https://${names.workerName}.${await workersSubdomain()}.workers.dev`;
  }
  console.log(`Deploying ${names.workerName} (${envName}) for ${appOrigin}`);

  const generated = join(ROOT, GENERATED_CONFIG);
  writeFileSync(generated, `${JSON.stringify(fillConfig(config, envName, { databaseId, appOrigin }), null, 2)}\n`);

  if (dryRun) {
    const outdir = mkdtempSync(join(tmpdir(), 'ft-deploy-dry-'));
    try {
      const r = wrangler(['deploy', '--dry-run', '--outdir', outdir, '--config', generated, '--env', envName]);
      if (r.status !== 0) throw new Error('wrangler deploy --dry-run failed');
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
    return;
  }

  const secrets = secretsFromEnv(process.env);
  if (!secrets.SCREEN_CODE_KEY && !secrets.GOOGLE_CLIENT_ID) {
    console.warn('Warning: neither test sign-in (SCREEN_CODE_EMAILS + SCREEN_CODE_KEY) nor Google sign-in is configured, so nobody can sign in.');
  }
  const migrate = wrangler(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', generated, '--env', envName]);
  if (migrate.status !== 0) throw new Error('applying the D1 migrations failed');

  const dir = mkdtempSync(join(tmpdir(), 'ft-secrets-'));
  const secretsFile = join(dir, 'secrets.json');
  try {
    writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600 });
    chmodSync(secretsFile, 0o600);
    const deploy = wrangler(['deploy', '--config', generated, '--env', envName, '--secrets-file', secretsFile]);
    if (deploy.status !== 0) throw new Error('wrangler deploy failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `url=${appOrigin}\n`, { flag: 'a' });
  await checkHealth(appOrigin);
  console.log(`\nDone. Open ${appOrigin}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`\nDeploy failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

