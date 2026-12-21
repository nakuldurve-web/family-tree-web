#!/usr/bin/env node
/**
 * Deployability check of the Worker bundle (no Cloudflare account needed):
 *
 *   pnpm run check:bundle             # every environment
 *   pnpm run check:bundle --startup   # also profile the startup phase in workerd
 *
 * For the top level and each named environment it runs
 * `wrangler deploy --dry-run --outdir <tmp>` (which also validates
 * wrangler.jsonc), then checks the bundle:
 * - its only imports are `cloudflare:*` modules: no Node built-ins (fs, path, ...)
 *   and no unresolved packages;
 * - no exceljs, no eval / new Function (workerd forbids code generation), and no
 *   source from legacy/;
 * - astronomy-engine and the culture packs are bundled;
 * - the gzip size is under the Workers Free plan limit (3 MiB; Paid allows 10 MiB).
 * wrangler needs the web app's assets directory (apps/web/dist) to exist; when the app has
 * not been built, a placeholder is created for the check and removed afterwards.
 * With --startup it also runs `wrangler check startup` and fails above
 * STARTUP_BUDGET_MS of active CPU (the platform limit is 1 s; the measurement is
 * taken on this machine, so it is only indicative).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ensureWebDist, removePlaceholder } from './web-dist.mjs';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENVIRONMENTS = ['', 'staging', 'production'];
const GZIP_LIMIT_BYTES = 3 * 1024 * 1024;
const STARTUP_BUDGET_MS = 400;
const REQUIRED_SOURCES = [/node_modules\/astronomy-engine\//, /packs\/india\/src\/pack\.json$/, /packages\/packs\/src\//];

const failures = [];
const fail = (msg) => failures.push(msg);
const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;

function wrangler(args) {
  return execFileSync('npx', ['wrangler', ...args], { cwd: SERVER_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function checkBundle(label, outdir) {
  const code = readFileSync(join(outdir, 'index.js'), 'utf8');
  const map = JSON.parse(readFileSync(join(outdir, 'index.js.map'), 'utf8'));
  const gzip = gzipSync(code).length;
  console.log(`${label}: ${kib(Buffer.byteLength(code, 'utf8'))} raw, ${kib(gzip)} gzip`);

  const specifiers = new Set();
  for (const re of [/^\s*import\s[^;]*?from\s*["']([^"']+)["']/gm, /^\s*import\s*["']([^"']+)["']/gm, /\bimport\(\s*["']([^"']+)["']\s*\)/g, /\brequire\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const m of code.matchAll(re)) specifiers.add(m[1]);
  }
  for (const s of specifiers) if (!s.startsWith('cloudflare:')) fail(`${label}: imports "${s}" (only cloudflare:* modules are available)`);
  if (/exceljs/i.test(code)) fail(`${label}: contains exceljs`);
  if (/\bnew Function\s*\(|\beval\s*\(/.test(code)) fail(`${label}: generates code from strings (eval / new Function), which workerd forbids`);
  const sources = map.sources ?? [];
  const legacy = sources.filter((s) => /(^|\/)legacy\//.test(s));
  if (legacy.length > 0) fail(`${label}: bundles ${legacy.length} source(s) from legacy/`);
  for (const re of REQUIRED_SOURCES) if (!sources.some((s) => re.test(s))) fail(`${label}: nothing matching ${re} is bundled`);
  if (gzip > GZIP_LIMIT_BYTES) fail(`${label}: ${kib(gzip)} gzip exceeds the ${kib(GZIP_LIMIT_BYTES)} Free plan limit`);
}

const createdWebDist = ensureWebDist();
process.on('exit', () => {
  if (createdWebDist) removePlaceholder();
});

for (const env of ENVIRONMENTS) {
  const label = env || 'top level (local)';
  const outdir = mkdtempSync(join(tmpdir(), 'ft-server-bundle-'));
  try {
    wrangler(['deploy', '--dry-run', `--env=${env}`, '--outdir', outdir]);
    checkBundle(label, outdir);
  } catch (err) {
    fail(`${label}: wrangler deploy --dry-run failed: ${err.stderr || err.message}`);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}

if (process.argv.includes('--startup')) {
  const dir = mkdtempSync(join(tmpdir(), 'ft-server-startup-'));
  try {
    const outfile = join(dir, 'startup.cpuprofile');
    wrangler(['check', 'startup', '--env=production', '--outfile', outfile]);
    const profile = JSON.parse(readFileSync(outfile, 'utf8'));
    const idle = new Set(profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id));
    let activeUs = 0;
    profile.samples.forEach((id, i) => { if (!idle.has(id)) activeUs += profile.timeDeltas[i] ?? 0; });
    const ms = activeUs / 1000;
    console.log(`startup: ${ms.toFixed(1)} ms active CPU (local measurement)`);
    if (ms > STARTUP_BUDGET_MS) fail(`startup: ${ms.toFixed(1)} ms exceeds the ${STARTUP_BUDGET_MS} ms budget`);
  } catch (err) {
    fail(`startup: wrangler check startup failed: ${err.stderr || err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures.length > 0) {
  console.error(`\nBundle check failed:\n${failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('\nBundle check passed.');
