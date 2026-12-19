/**
 * JSON backup: the complete tree state in a small envelope. Lossless; used for
 * "download my tree", nightly backups and account deletion.
 */
import { TreeStateSchema } from '@ft/api-contract';
import { validateState, type Millis, type TreeState } from '@ft/core';
import { assertMillis } from './internal/util';
import { ImportError, type TreeBackup } from './types';

export const BACKUP_FORMAT = 'ft-tree';
export const BACKUP_VERSION = 1;

/** Most problems listed in an ImportError message. */
const MAX_LISTED = 25;

/** Pure: serialises `state` without changing it. `now` (epoch ms) becomes `exportedAt`. */
export function exportJson(state: TreeState, now: Millis): string {
  assertMillis(now);
  const backup: TreeBackup = { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date(now).toISOString(), state };
  return JSON.stringify(backup, null, 2);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function pathText(path: ReadonlyArray<string | number>): string {
  return path.length ? path.map((p) => (typeof p === 'number' ? `[${p}]` : p)).join('.').replace(/\.\[/g, '[') : '(root)';
}

/**
 * Parses a backup made by exportJson (a bare TreeState object is accepted too)
 * and returns its state after checking it against the wire schema and every
 * core invariant. Throws ImportError listing the problems.
 */
export function importJson(text: string): TreeState {
  if (typeof text !== 'string') throw new ImportError('The backup must be text.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new ImportError(`The file is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObj(raw)) throw new ImportError('The backup must be a JSON object.');

  let candidate: unknown;
  if (raw.format !== undefined) {
    if (raw.format !== BACKUP_FORMAT) throw new ImportError(`This is not a family-tree backup (format is ${JSON.stringify(raw.format)}, expected "${BACKUP_FORMAT}").`);
    if (raw.version !== BACKUP_VERSION) {
      const newer = typeof raw.version === 'number' && raw.version > BACKUP_VERSION;
      throw new ImportError(
        newer
          ? `This backup was made by a newer version of the app (backup version ${raw.version}); update the app to import it.`
          : `Unsupported backup version ${JSON.stringify(raw.version)} (expected ${BACKUP_VERSION}).`,
      );
    }
    if (!isObj(raw.state)) throw new ImportError('The backup has no "state" object.');
    candidate = raw.state;
  } else if (isObj(raw.persons) && isObj(raw.settings)) {
    candidate = raw;
  } else {
    throw new ImportError(`This is not a family-tree backup (no "format": "${BACKUP_FORMAT}" field).`);
  }

  const parsed = TreeStateSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${pathText(i.path)}: ${i.message}`);
    throw new ImportError(
      `The backup does not match the tree format (${issues.length} problem${issues.length === 1 ? '' : 's'}).`,
      issues.slice(0, MAX_LISTED).concat(issues.length > MAX_LISTED ? [`… and ${issues.length - MAX_LISTED} more`] : []),
    );
  }
  // Validated boundary: the schema mirrors core's model exactly.
  const state = parsed.data as unknown as TreeState;
  const problems = validateState(state);
  if (problems.length) {
    const issues = problems.map((p) => `${p.code}: ${p.message}`);
    throw new ImportError(
      `The backup breaks ${issues.length} tree rule${issues.length === 1 ? '' : 's'}.`,
      issues.slice(0, MAX_LISTED).concat(issues.length > MAX_LISTED ? [`… and ${issues.length - MAX_LISTED} more`] : []),
    );
  }
  return state;
}
