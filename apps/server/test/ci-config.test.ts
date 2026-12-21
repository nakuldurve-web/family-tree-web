/**
 * The repository's CI workflow (.github/workflows/ci.yml) runs what the README
 * promises before a deploy: a frozen-lockfile install, every package's type
 * check and tests, and the server bundle check, on Node 22 with the pnpm
 * version pinned in package.json. It never builds the legacy family site.
 */
import { describe, expect, it } from 'vitest';

const workflows = import.meta.glob('../../../.github/workflows/ci.yml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const roots = import.meta.glob('../../../package.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const ci = workflows['../../../.github/workflows/ci.yml'] ?? '';
const rootPackage = JSON.parse(roots['../../../package.json'] ?? '{}') as { packageManager?: string };

/** The `run:` commands of the workflow, in order. */
const runs = [...ci.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => (m[1] as string).trim());

describe('CI workflow', () => {
  it('exists and runs on pushes and pull requests', () => {
    expect(ci).not.toBe('');
    expect(ci).toMatch(/^on:\s*\n\s+push:\s*\n\s+pull_request:/m);
  });

  it('uses Node 22 and the pnpm version from package.json, with a pnpm cache', () => {
    expect(rootPackage.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(ci).toMatch(/uses: pnpm\/action-setup@v4\s*\n(?!\s+with:\s*\n\s+version:)/);
    expect(ci).toMatch(/node-version: 22\b/);
    expect(ci).toMatch(/cache: pnpm\b/);
  });

  it('installs from the lockfile, type-checks, tests one package at a time, then checks the bundle', () => {
    expect(runs).toEqual(['pnpm install --frozen-lockfile', 'pnpm -r typecheck', 'pnpm -r --workspace-concurrency=1 test', 'pnpm --filter @ft/server run check:bundle']);
  });

  it('never builds the legacy family site', () => {
    expect(runs.join('\n')).not.toMatch(/legacy|pages:build|(^|\s)npm (ci|install|run)\b/m);
    expect(ci).not.toMatch(/working-directory:\s*legacy/);
  });
});
