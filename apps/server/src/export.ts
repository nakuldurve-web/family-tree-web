/**
 * exportTree: the caller's own projection of the tree (exactly what their sync
 * snapshot would hold, never more) as a JSON backup or GEDCOM 7, through
 * @ft/import-export's portable entry point (the package root pulls in the
 * Excel reader, which cannot run in a Worker).
 */
import { EXPORT_CONTENT_TYPES } from '@ft/api-contract';
import type { TreeState } from '@ft/core';
import { exportGedcom, exportJson } from '@ft/import-export/portable';
import { RATE_LIMITS } from './auth/policy';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import type { ApiRouter } from './http/router';
import { nameRulesFor } from './tree/names';
import { requireListedTree, treeNotFound, treeStub } from './trees';

/** An ASCII file name from a tree name ("Fictional Joshi family" → "Fictional-Joshi-family"). */
export function exportFileName(treeName: string, ext: 'json' | 'ged'): string {
  const base = treeName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80)
    .replace(/[-.]+$/, '');
  return `${base || 'family-tree'}.${ext}`;
}

export function registerExportRoutes(api: ApiRouter): void {
  api.on('exportTree', async ({ env, auth, params, query, now }) => {
    await requireListedTree(env.DB, params.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.exportPerUser, subject: auth.user.id }], now);
    // RPC typing loses tuple types (Union.partners); the value is the TreeState the TreeDO returned.
    const state = (await treeStub(env, params.id).exportFor(auth.user.id)) as unknown as TreeState | null;
    if (!state) throw treeNotFound();
    const gedcom = query.format === 'gedcom';
    const text = gedcom ? exportGedcom(state, { version: '7.0', nameRules: nameRulesFor(state.settings), now }) : exportJson(state, now);
    const type = EXPORT_CONTENT_TYPES[query.format];
    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': `${type}; charset=utf-8`,
        'Content-Disposition': `attachment; filename="${exportFileName(state.settings.name, gedcom ? 'ged' : 'json')}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  });
}
