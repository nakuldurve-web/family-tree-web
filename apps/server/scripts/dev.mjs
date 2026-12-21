#!/usr/bin/env node
/**
 * `pnpm dev`: wrangler dev with the optional local settings from .dev.vars.
 *
 * wrangler.jsonc sets `secrets.required` (SESSION_SECRET), and when it is set wrangler dev
 * loads only the .dev.vars entries whose names the config declares. The optional settings
 * (test sign-in and Google sign-in) are secrets in deployments and are deliberately not
 * declared, so this script passes them to wrangler dev as `--var NAME:value` when .dev.vars
 * sets them. Local development only: the values appear in this machine's process list.
 *
 * Extra arguments go to wrangler dev (e.g. `pnpm dev --port 8787`).
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWebDist } from './web-dist.mjs';

const OPTIONAL = ['EMAIL_MODE', 'SCREEN_CODE_EMAILS', 'SCREEN_CODE_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];

/** KEY=value lines (optionally quoted values; # comments). */
function parseDevVars(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
ensureWebDist();
const file = join(root, '.dev.vars');
const vars = existsSync(file) ? parseDevVars(readFileSync(file, 'utf8')) : {};
const args = ['dev'];
for (const key of OPTIONAL) if (vars[key]) args.push('--var', `${key}:${vars[key]}`);
args.push(...process.argv.slice(2));
const child = spawn('wrangler', args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
