#!/usr/bin/env node
/**
 * The Worker serves the built web app from apps/web/dist (wrangler.jsonc `assets`), and
 * wrangler refuses to start or bundle when that directory is missing.
 *
 *   node scripts/web-dist.mjs ensure          # create a placeholder if the app is not built (dev, checks)
 *   node scripts/web-dist.mjs require-built   # fail unless the real app is built (before a deploy)
 *
 * The placeholder is one index.html saying how to build the app. `pnpm --filter @ft/web build`
 * replaces it.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WEB_DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist');
const MARKER = '<!-- ft-web-placeholder -->';

const PLACEHOLDER = `<!DOCTYPE html>
${MARKER}
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Web app not built</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem">
<h1>The web app has not been built</h1>
<p>The server is running, but apps/web/dist holds only this placeholder. Build the app with
<code>pnpm --filter @ft/web build</code> (at the repository root), or in development open the
Vite dev server instead (<code>pnpm --filter @ft/web dev</code>, http://localhost:5173).</p>
</body>
</html>
`;

/** True when apps/web/dist holds the placeholder (or nothing). */
export function isPlaceholder() {
  const index = join(WEB_DIST, 'index.html');
  if (!existsSync(index)) return true;
  return readFileSync(index, 'utf8').includes(MARKER);
}

/** Creates the placeholder when apps/web/dist does not exist; returns true if it did. */
export function ensureWebDist() {
  if (existsSync(WEB_DIST)) return false;
  mkdirSync(WEB_DIST, { recursive: true });
  writeFileSync(join(WEB_DIST, 'index.html'), PLACEHOLDER);
  return true;
}

/** Removes a placeholder created by ensureWebDist (never a real build). */
export function removePlaceholder() {
  if (existsSync(WEB_DIST) && isPlaceholder()) rmSync(WEB_DIST, { recursive: true, force: true });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd === 'ensure') {
    if (ensureWebDist()) console.log(`[web-dist] apps/web/dist did not exist: created a placeholder (build the app with \`pnpm --filter @ft/web build\`).`);
  } else if (cmd === 'require-built') {
    if (isPlaceholder()) {
      console.error('[web-dist] The web app is not built (apps/web/dist is missing or a placeholder).\nRun `pnpm --filter @ft/web build` at the repository root first, then deploy again.');
      process.exit(1);
    }
  } else {
    console.error('usage: node scripts/web-dist.mjs ensure|require-built');
    process.exit(2);
  }
}
