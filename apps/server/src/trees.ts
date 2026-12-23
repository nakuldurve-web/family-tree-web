/**
 * Tree routes: create, list, get, delete.
 *
 * The tree directory (D1 `trees`) and the memberships mirror list trees; the
 * TreeDO is the authority on who is a member and with which role. Anyone who
 * is not a member gets exactly the answer a missing tree gets (not-found), so
 * tree ids cannot be probed.
 */
import type { ApiIssue, ParsedRouteRequest } from '@ft/api-contract';
import type { Role } from '@ft/core';
import { INDIA_PACK_ID, INDIA_VARIANTS } from '@ft/pack-india';
import { RATE_LIMITS } from './auth/policy';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import type { Env } from './env';
import { ApiError, internalError, refusalError } from './http/errors';
import type { ApiRouter } from './http/router';
import { treesOf } from './me';
import { TREE_NOT_FOUND_MESSAGE } from './tree/types';

/** Culture packs a tree can enable, with their variants. */
const KNOWN_PACKS: ReadonlyMap<string, readonly string[]> = new Map([[INDIA_PACK_ID, INDIA_VARIANTS]]);

export const treeNotFound = (): ApiError => new ApiError('not-found', TREE_NOT_FOUND_MESSAGE);

export function treeStub(env: Env, treeId: string): DurableObjectStub<import('./tree-do').TreeDO> {
  return env.TREE.get(env.TREE.idFromName(treeId));
}

/** Throws the missing-tree answer unless the directory lists the tree (not deleted). */
export async function requireListedTree(db: D1Database, treeId: string): Promise<void> {
  const row = await db.prepare("SELECT 1 AS x FROM trees WHERE id = ? AND status <> 'deleted'").bind(treeId).first();
  if (!row) throw treeNotFound();
}

/** The caller's role in a listed tree; non-members get the missing-tree answer. */
export async function requireMemberRole(env: Env, treeId: string, userId: string): Promise<Role> {
  await requireListedTree(env.DB, treeId);
  const role = await treeStub(env, treeId).roleOf(userId);
  if (role === null) throw treeNotFound();
  return role;
}

/** Throws 'forbidden' unless the caller is the owner or an admin (non-members: missing tree). */
export async function requireAdmin(env: Env, treeId: string, userId: string): Promise<Role> {
  const role = await requireMemberRole(env, treeId, userId);
  if (role !== 'owner' && role !== 'admin') throw new ApiError('forbidden', 'only the owner and admins can do this');
  return role;
}

/** Packs and the default variant must exist (the contract checks their shape and that the variant's pack is enabled). */
function checkPacks(body: ParsedRouteRequest<'createTree'>): void {
  const issues: ApiIssue[] = [];
  body.packs.forEach((p, i) => {
    if (!KNOWN_PACKS.has(p)) issues.push({ path: ['packs', i], message: `unknown pack "${p}"` });
  });
  if (body.defaultVariant !== '') {
    const slash = body.defaultVariant.indexOf('/');
    const variants = KNOWN_PACKS.get(body.defaultVariant.slice(0, slash));
    if (variants && !variants.includes(body.defaultVariant.slice(slash + 1))) {
      issues.push({ path: ['defaultVariant'], message: `unknown variant "${body.defaultVariant}"` });
    }
  }
  if (issues.length > 0) throw new ApiError('validation-failed', 'unknown pack or variant', { issues });
}

/** Deletes the tree's Durable Object data; failures are logged (its alarm retries). */
async function destroyTree(env: Env, treeId: string): Promise<void> {
  try {
    await treeStub(env, treeId).destroy();
  } catch (err) {
    internalError(err, `destroy tree ${treeId}`);
  }
}

/** Marks a directory row deleted and drops the tree's memberships, invites and messages (one batch). */
function directoryDeletion(db: D1Database, treeId: string, now: number, extra: D1PreparedStatement[] = []): Promise<unknown> {
  return db.batch([
    db.prepare("UPDATE trees SET status = 'deleted', name = '(deleted)', deleted_at = coalesce(deleted_at, ?) WHERE id = ?").bind(now, treeId),
    db.prepare('DELETE FROM memberships WHERE tree_id = ?').bind(treeId),
    db.prepare('DELETE FROM invites WHERE tree_id = ?').bind(treeId),
    db.prepare('DELETE FROM admin_messages WHERE tree_id = ?').bind(treeId),
    ...extra,
  ]);
}

export function registerTreeRoutes(api: ApiRouter): void {
  api.on('createTree', async ({ env, auth, body, now }) => {
    checkPacks(body);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.createTreePerUser, subject: auth.user.id }], now);
    const treeId = crypto.randomUUID();
    // The directory row first: a TreeDO checks it (a deleted row makes its alarm finish a deletion).
    await env.DB.prepare("INSERT INTO trees (id, name, owner_user_id, plan, status, created_at) VALUES (?, ?, ?, 'free', 'active', ?)")
      .bind(treeId, body.name, auth.user.id, now)
      .run();
    try {
      const created = await treeStub(env, treeId).init({
        treeId,
        ownerUserId: auth.user.id,
        ownerName: auth.user.displayName,
        name: body.name,
        packs: body.packs,
        defaultVariant: body.defaultVariant,
        ...(body.referenceLocation ? { referenceLocation: body.referenceLocation } : {}),
        plan: 'free',
        now,
      });
      if (!created.ok) throw new Error(`init refused: ${created.error}`);
      // Listed only now that the tree exists. The TreeDO mirrors the owner too; whichever is first wins.
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO memberships (tree_id, user_id, role, person_id, updated_seq, removed_at) VALUES (?, ?, 'owner', NULL, 0, NULL) ON CONFLICT (tree_id, user_id) DO NOTHING",
        ).bind(treeId, auth.user.id),
        env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, 'tree.created', '{}')").bind(now, auth.user.id, treeId),
      ]);
    } catch (err) {
      internalError(err, `create tree ${treeId}`);
      await destroyTree(env, treeId);
      try {
        await directoryDeletion(env.DB, treeId, now);
      } catch (e) {
        internalError(e, `roll back tree ${treeId}`);
      }
      throw new ApiError('unavailable', 'the tree could not be created; try again', { headers: { 'Retry-After': '5' } });
    }
    return { treeId };
  });

  api.on('listTrees', async ({ env, auth }) => treesOf(env.DB, auth.user.id));

  api.on('getTree', async ({ env, auth, params }) => {
    await requireListedTree(env.DB, params.id);
    const summary = await treeStub(env, params.id).summary(auth.user.id);
    if (!summary) throw treeNotFound();
    return summary;
  });

  api.on('leaveTree', async ({ env, auth, params }) => {
    await requireListedTree(env.DB, params.id);
    const r = await treeStub(env, params.id).leave(auth.user.id);
    if (!r.ok) throw r.code === 'not-found' ? treeNotFound() : refusalError(r);
    return { ok: true as const };
  });

  api.on('deleteTree', async ({ env, auth, params, now }) => {
    const id = params.id;
    const row = await env.DB.prepare('SELECT owner_user_id, status FROM trees WHERE id = ?').bind(id).first<{ owner_user_id: string; status: string }>();
    if (!row) throw treeNotFound();
    if (row.status === 'deleted') {
      // Idempotent for the owner (finishing any cleanup left over); not-found for everyone else.
      if (row.owner_user_id !== auth.user.id) throw treeNotFound();
      await destroyTree(env, id);
      return { ok: true as const };
    }
    const role = await treeStub(env, id).roleOf(auth.user.id);
    if (role === null) throw treeNotFound();
    if (role !== 'owner') throw new ApiError('forbidden', 'only the owner can delete the tree');
    // The directory first, so the tree leaves every list at once; the TreeDO's alarm finishes a cleanup that fails below.
    await directoryDeletion(env.DB, id, now, [
      env.DB.prepare('UPDATE trees SET owner_user_id = ? WHERE id = ?').bind(auth.user.id, id),
      env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, 'tree.deleted', '{}')").bind(now, auth.user.id, id),
    ]);
    await destroyTree(env, id);
    return { ok: true as const };
  });
}
