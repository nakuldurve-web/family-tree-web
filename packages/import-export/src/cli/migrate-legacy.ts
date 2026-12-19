/**
 * One-off migration of the legacy family-site workbook:
 *
 *   npx tsx packages/import-export/src/cli/migrate-legacy.ts <input.xlsx> <outDir> [--owner <userId>] [--name <tree name>] [--force]
 *
 * Writes <outDir>/tree.json (a JSON backup, importable with importJson) and
 * <outDir>/report.md (the review report). Both contain personal data, so the
 * tool refuses an output directory inside a git work tree, except the
 * git-ignored packages/import-export/out/, unless --force is given. It prints
 * counts only, never names or contact details.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJson } from '../json';
import { importLegacy } from '../legacy/import';
import { parseLegacyWorkbook } from '../legacy/workbook';
import { formatImportReport } from '../report';
import { ImportError } from '../types';

export interface CliArgs {
  input: string;
  outDir: string;
  owner: string;
  name: string;
  force: boolean;
}

export const USAGE = 'usage: migrate-legacy <input.xlsx> <outDir> [--owner <userId>] [--name <tree name>] [--force]';

export function parseArgs(argv: readonly string[]): CliArgs | string {
  const positional: string[] = [];
  let owner = 'owner';
  let name = 'Family tree';
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--force') force = true;
    else if (a === '--owner' || a === '--name') {
      const v = argv[++i];
      if (v === undefined || v.trim() === '') return `${a} needs a value`;
      if (a === '--owner') owner = v;
      else name = v;
    } else if (a === '--help' || a === '-h') return USAGE;
    else if (a.startsWith('--')) return `unknown option ${a}`;
    else positional.push(a);
  }
  if (positional.length !== 2) return USAGE;
  return { input: positional[0] as string, outDir: positional[1] as string, owner, name, force };
}

/** The git work tree containing `dir` (or its nearest existing ancestor), if any. */
export function gitRoot(dir: string): string | undefined {
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, '.git'))) return d;
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Ignored by the package's .gitignore. */
export const SAFE_OUT_DIR = join(PACKAGE_DIR, 'out');

const real = (p: string): string => {
  // Resolve symlinks of the longest existing prefix so the inside-repo check cannot be dodged by a link.
  let head = resolve(p);
  const tail: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) break;
    tail.unshift(basename(head));
    head = up;
  }
  return join(realpathSync(head), ...tail);
};

/** Why writing to `outDir` is refused, or undefined when it is allowed. */
export function outDirRefusal(outDir: string, force: boolean): string | undefined {
  if (force) return undefined;
  const target = real(outDir);
  const repo = gitRoot(target);
  if (repo === undefined) return undefined;
  const safe = real(SAFE_OUT_DIR);
  const rel = relative(safe, target);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return undefined;
  return `refusing to write personal data inside the git work tree ${repo}; choose a directory outside it, use ${SAFE_OUT_DIR} (git-ignored), or pass --force`;
}

/**
 * Personal data: readable by the current user only. writeFileSync's mode only
 * applies to a new file, so an existing one is narrowed before it is rewritten.
 */
function writePrivate(path: string, text: string): void {
  if (existsSync(path)) chmodSync(path, 0o600);
  writeFileSync(path, text, { mode: 0o600 });
}

export async function run(argv: readonly string[], log: (line: string) => void = console.log, now: number = Date.now()): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    log(args);
    return args === USAGE ? (argv.includes('--help') || argv.includes('-h') ? 0 : 2) : 2;
  }
  const refusal = outDirRefusal(args.outDir, args.force);
  if (refusal) {
    log(refusal);
    return 2;
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(args.input);
  } catch (e) {
    log(`cannot read ${args.input}: ${(e as Error).message}`);
    return 1;
  }
  try {
    const data = await parseLegacyWorkbook(bytes);
    const { state, report } = importLegacy(data, { owner: args.owner, now, treeName: args.name, variant: 'india/mr' });
    mkdirSync(args.outDir, { recursive: true });
    writePrivate(join(args.outDir, 'tree.json'), exportJson(state, now));
    writePrivate(join(args.outDir, 'report.md'), formatImportReport(report));
    const c = report.counts;
    log(`read ${c.inputRows} rows; ${data.main.length} in the main sheet`);
    log(
      `wrote ${c.persons} people, ${c.unions} unions, ${c.parentLinks} parent links, ${c.merges} merges, ${c.media} media, ${c.notes} notes, ${c.attributes} attributes`,
    );
    log(
      `${report.inferredSexes.length} sexes inferred, ${report.unknownSexes.length} unknown, ${report.droppedPlaceholders.length} placeholders dropped, ${report.storedMiddleNames.length} middle names stored, ${report.warnings.length} warnings`,
    );
    log(`see ${join(args.outDir, 'report.md')}`);
    return 0;
  } catch (e) {
    // ImportError messages describe the workbook's structure, not its people.
    log(e instanceof ImportError ? e.message : `migration failed: ${(e as Error).message}`);
    return 1;
  }
}

const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  void run(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
