/**
 * Whether this tree can take an import, by the server's rule (POST /trees/:id/import):
 * the owner only, and only while the tree is empty (no people, deleted ones included,
 * no other records of an importable kind, no photos, no suggestions waiting).
 */
import { IMPORT_KINDS } from '@ft/api-contract';
import type { Role, TreeState } from '@ft/core';

export type ImportBlocker = 'not-owner' | 'not-empty';

export function importBlocker(state: TreeState, role: Role | null): ImportBlocker | null {
  if (role !== 'owner') return 'not-owner';
  const has = (o: object) => Object.keys(o).length > 0;
  if (IMPORT_KINDS.some((k) => has(state[k])) || has(state.media)) return 'not-empty';
  if (Object.values(state.suggestions).some((s) => s.status === 'pending')) return 'not-empty';
  return null;
}
