/**
 * The migration CLI. Output files go under the package's git-ignored out/
 * directory and are removed afterwards.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importJson } from '../src';
import { SAFE_OUT_DIR, USAGE, outDirRefusal, parseArgs, run } from '../src/cli/migrate-legacy';
import { NOW } from './helpers';
import { MAIN, syntheticSheets, workbookBytes } from './legacy-fixture';

const work = join(SAFE_OUT_DIR, `cli-test-${process.pid}`);
const input = join(work, 'input.xlsx');
const personalWords = [...new Set(MAIN.flatMap((r) => (r[1] ?? '').split(/[\s()]+/)).filter((w) => /^[A-Z][a-z]{3,}$/.test(w) && !/^Generation/.test(w)))];

beforeAll(async () => {
  mkdirSync(work, { recursive: true });
  writeFileSync(input, await workbookBytes(syntheticSheets()));
});
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
  if (existsSync(SAFE_OUT_DIR) && readdirSync(SAFE_OUT_DIR).length === 0) rmdirSync(SAFE_OUT_DIR);
});

describe('parseArgs', () => {
  it('reads positional arguments and options', () => {
    expect(parseArgs(['in.xlsx', 'out'])).toEqual({ input: 'in.xlsx', outDir: 'out', owner: 'owner', name: 'Family tree', force: false });
    expect(parseArgs(['--owner', 'u1', 'in.xlsx', '--name', 'Joshi family', 'out', '--force'])).toEqual({ input: 'in.xlsx', outDir: 'out', owner: 'u1', name: 'Joshi family', force: true });
  });

  it('explains bad arguments', () => {
    expect(parseArgs([])).toBe(USAGE);
    expect(parseArgs(['a'])).toBe(USAGE);
    expect(parseArgs(['a', 'b', 'c'])).toBe(USAGE);
    expect(parseArgs(['a', 'b', '--owner'])).toBe('--owner needs a value');
    expect(parseArgs(['a', 'b', '--bogus'])).toBe('unknown option --bogus');
  });
});

describe('outDirRefusal', () => {
  it('refuses directories inside the repository except the ignored out/ directory', () => {
    const pkg = fileURLToPath(new URL('..', import.meta.url));
    expect(outDirRefusal(join(pkg, 'src'), false)).toMatch(/refusing to write personal data inside the git work tree/);
    expect(outDirRefusal(join(pkg, '..', '..', 'docs', 'migration'), false)).toMatch(/refusing/);
    expect(outDirRefusal(join(pkg, 'out'), false)).toBeUndefined();
    expect(outDirRefusal(join(pkg, 'out', 'a', 'b'), false)).toBeUndefined();
    expect(outDirRefusal(join(pkg, 'outside'), false)).toMatch(/refusing/);
    expect(outDirRefusal(join(pkg, 'src'), true)).toBeUndefined();
  });

  it('allows directories outside any git work tree', () => {
    // Only checks the path; nothing is written there.
    const outside = join(tmpdir(), 'ft-migration-check-only');
    if (!existsSync(join(tmpdir(), '.git'))) expect(outDirRefusal(outside, false)).toBeUndefined();
  });
});

describe('run', () => {
  it('writes tree.json and report.md and prints counts only', async () => {
    const out = join(work, 'run');
    const lines: string[] = [];
    const code = await run([input, out, '--name', 'Test family'], (l) => lines.push(l), NOW);
    expect(code).toBe(0);
    const state = importJson(readFileSync(join(out, 'tree.json'), 'utf8'));
    expect(state.settings.name).toBe('Test family');
    expect(Object.keys(state.persons).length).toBeGreaterThan(10);
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    expect(report).toMatch(/^# Legacy family-site import report/);
    expect(statSync(join(out, 'tree.json')).mode & 0o077).toBe(0);
    const printed = lines.join('\n');
    expect(printed).toMatch(/wrote \d+ people, \d+ unions/);
    expect(personalWords.length).toBeGreaterThan(5);
    for (const w of personalWords) expect(printed.includes(w)).toBe(false);
    expect(printed).not.toMatch(/@example/);
  });

  it('makes existing output files owner-only when it overwrites them', async () => {
    // writeFileSync's mode applies only to new files; a second run must not leave personal data world-readable.
    const out = join(work, 'rerun');
    mkdirSync(out, { recursive: true });
    for (const f of ['tree.json', 'report.md']) writeFileSync(join(out, f), 'old', { mode: 0o644 });
    expect(await run([input, out], () => undefined, NOW)).toBe(0);
    for (const f of ['tree.json', 'report.md']) {
      expect(statSync(join(out, f)).mode & 0o077).toBe(0);
      expect(readFileSync(join(out, f), 'utf8')).not.toBe('old');
    }
  });

  it('refuses an output directory inside the repository', async () => {
    const lines: string[] = [];
    const target = fileURLToPath(new URL('../src/should-not-exist', import.meta.url));
    expect(await run([input, target], (l) => lines.push(l), NOW)).toBe(2);
    expect(existsSync(target)).toBe(false);
    expect(lines[0]).toMatch(/refusing/);
  });

  it('reports unreadable input without a stack trace', async () => {
    const lines: string[] = [];
    expect(await run([join(work, 'missing.xlsx'), join(work, 'x')], (l) => lines.push(l), NOW)).toBe(1);
    expect(lines[0]).toMatch(/^cannot read/);
    const bad = join(work, 'bad.xlsx');
    writeFileSync(bad, 'not a workbook');
    lines.length = 0;
    expect(await run([bad, join(work, 'y')], (l) => lines.push(l), NOW)).toBe(1);
    expect(lines[0]).toMatch(/not a readable \.xlsx workbook/);
    expect(existsSync(join(work, 'y'))).toBe(false);
  });

  it('prints usage', async () => {
    const lines: string[] = [];
    expect(await run([], (l) => lines.push(l), NOW)).toBe(2);
    expect(await run(['--help'], (l) => lines.push(l), NOW)).toBe(0);
    expect(lines).toEqual([USAGE, USAGE]);
  });
});

describe('command line', () => {
  it('runs under tsx', () => {
    const tsx = createRequire(import.meta.url).resolve('tsx/cli');
    const cli = fileURLToPath(new URL('../src/cli/migrate-legacy.ts', import.meta.url));
    const out = join(work, 'spawned');
    const r = spawnSync(process.execPath, [tsx, cli, input, out], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/wrote \d+ people/);
    for (const w of personalWords) expect(r.stdout.includes(w)).toBe(false);
    expect(existsSync(join(out, 'tree.json'))).toBe(true);
    expect(existsSync(join(out, 'report.md'))).toBe(true);
  }, 60_000);
});
