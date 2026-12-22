/**
 * me: the signed-in user and their trees; updateMe: their own profile.
 *
 * updateMe changes the display name and/or the locale (canonicalised). A new
 * display name is also the user's member name in each tree they belong to: the
 * Worker asks every such tree (D1 memberships mirror) to rename the member, a
 * server op attributed to the user that every member receives. A tree that
 * cannot be reached is logged and keeps the old name until the next change
 * (the account's name is updated whatever happens).
 */
import { LocaleSchema, type Plan, type ROLES, type TreeSummary } from '@ft/api-contract';
import { googlePictureOf } from './auth/google-photo';
import { memberTreeIds } from './auth/session-sockets';
import type { Env } from './env';
import { meUser, USER_COLUMNS, userFromRow, type UserRow } from './db/users';
import { ApiError, internalError } from './http/errors';
import type { ApiRouter } from './http/router';
import { treeStub } from './trees';

type Role = (typeof ROLES)[number];

interface TreeRow {
  id: string;
  name: string;
  plan: Plan;
  role: Role;
  member_count: number;
}

/** The trees a user belongs to (from the memberships mirror), oldest first; deleted trees and removed members are left out. */
export async function treesOf(db: D1Database, userId: string): Promise<TreeSummary[]> {
  const rows = await db
    .prepare(
      `SELECT t.id, t.name, t.plan, m.role, (SELECT count(*) FROM memberships c WHERE c.tree_id = t.id AND c.removed_at IS NULL) AS member_count
       FROM memberships m JOIN trees t ON t.id = m.tree_id
       WHERE m.user_id = ? AND m.removed_at IS NULL AND t.status <> 'deleted'
       ORDER BY t.created_at, t.id`,
    )
    .bind(userId)
    .all<TreeRow>();
  return rows.results.map((r) => ({ id: r.id, name: r.name, role: r.role, plan: r.plan, memberCount: r.member_count }));
}

/** A locale tag in canonical form ("hi-in" → "hi-IN"), or a validation error. */
function canonicalLocale(tag: string): string {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical && LocaleSchema.safeParse(canonical).success) return canonical;
  } catch {
    // not a well-formed tag
  }
  throw new ApiError('validation-failed', 'body does not match the schema', { issues: [{ path: ['locale'], message: 'locale must be a BCP 47 tag such as "en-IN"' }] });
}

/** Renames the user's member record in every tree they belong to; returns the trees that failed. */
export async function propagateDisplayName(env: Env, userId: string, name: string): Promise<string[]> {
  const trees = await memberTreeIds(env.DB, userId);
  const results = await Promise.allSettled(trees.map((treeId) => treeStub(env, treeId).renameMember(userId, name)));
  const failed: string[] = [];
  results.forEach((r, i) => {
    const treeId = trees[i] as string;
    if (r.status === 'rejected') {
      internalError(r.reason, `rename member in tree ${treeId}`);
      failed.push(treeId);
    } else if (!r.value.ok) {
      console.error(`[me] tree ${treeId} refused the member rename (${r.value.code}: ${r.value.message})`);
      failed.push(treeId);
    }
  });
  return failed;
}

export function registerMeRoutes(api: ApiRouter): void {
  api.on('me', async ({ env, auth }) => {
    const [trees, picture] = await Promise.all([treesOf(env.DB, auth.user.id), googlePictureOf(env.DB, auth.user.id)]);
    return { user: meUser(auth.user), trees, ...(picture !== null ? { hasGooglePhoto: true as const } : {}) };
  });

  api.on('updateMe', async ({ env, auth, body, now }) => {
    const locale = body.locale !== undefined ? canonicalLocale(body.locale) : null;
    const name = body.displayName ?? null;
    const row = await env.DB.prepare(
      `UPDATE users SET display_name = coalesce(?1, display_name), locale = coalesce(?2, locale) WHERE id = ?3 AND deleted_at IS NULL RETURNING ${USER_COLUMNS}`,
    )
      .bind(name, locale, auth.user.id)
      .first<UserRow>();
    if (!row) throw new ApiError('unauthorized', 'sign in first (no session, or it has expired)');
    const user = userFromRow(row);
    const renamed = name !== null && name !== auth.user.displayName;
    const changed = [...(renamed ? ['displayName'] : []), ...(locale !== null && locale !== auth.user.locale ? ['locale'] : [])];
    if (changed.length > 0) {
      await env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, NULL, 'profile.updated', ?)")
        .bind(now, auth.user.id, JSON.stringify({ keys: changed }))
        .run();
    }
    // Every tree is asked even when the account already had this name: a tree that missed an earlier change catches up.
    if (name !== null) await propagateDisplayName(env, auth.user.id, user.displayName);
    return { user: meUser(user) };
  });
}
