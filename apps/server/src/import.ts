/**
 * importTree: loads a family file's records (converted in the browser) into a
 * new, empty tree. The Worker checks the directory and the caller's rate
 * limit, the TreeDO does the rest (owner only, empty tree, authorship, tree
 * rules; tree/import.ts), and the import is audited with counts only: the
 * records are personal data and are never logged.
 * importOrder: the order that file listed brothers and sisters in (ids only).
 */
import type { ImportTreeCounts } from '@ft/api-contract';
import { RATE_LIMITS } from './auth/policy';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import { ApiError, internalError } from './http/errors';
import type { ApiRouter } from './http/router';
import { requireListedTree, treeStub } from './trees';
import type { ImportRpcResult } from './tree/types';

export function registerImportRoutes(api: ApiRouter): void {
  api.on('importTree', async ({ env, auth, params, body, now }) => {
    await requireListedTree(env.DB, params.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.importPerUser, subject: auth.user.id }], now);
    // RPC typing loses tuple types (Union.partners); the records are the validated request's.
    const r = (await treeStub(env, params.id).importRecords(auth.user.id, body.records)) as unknown as ImportRpcResult;
    if (!r.ok) throw new ApiError(r.code, r.message, r.issues ? { issues: r.issues } : {});
    const counts: ImportTreeCounts = r.counts;
    try {
      await env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, 'tree.imported', ?)")
        .bind(now, auth.user.id, params.id, JSON.stringify({ source: body.source, counts, commits: r.commits, seq: r.seq }))
        .run();
    } catch (err) {
      // The import is done; a missing audit row is logged, not reported to the user.
      internalError(err, `audit the import into tree ${params.id}`);
    }
    return { counts, seq: r.seq, commits: r.commits };
  });

  api.on('importOrder', async ({ env, auth, params, now }) => {
    await requireListedTree(env.DB, params.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.exportPerUser, subject: auth.user.id }], now);
    const r = await treeStub(env, params.id).importOrder(auth.user.id);
    if (!r.ok) throw new ApiError(r.code, r.message);
    return { groups: r.groups };
  });
}
