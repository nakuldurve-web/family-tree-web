/**
 * Account deletion (plan §7.8), DELETE /me.
 *
 * 1. Refused ('conflict') while the user owns a tree: ownership must be
 *    transferred or the tree deleted first.
 * 2. Every tree the user belongs to, or once belonged to (memberships rows,
 *    tombstones included), takes them out with one server batch (TreeDO
 *    removeUser): their claims are revoked or rejected so their node becomes
 *    unclaimed, their member record loses its display name and is removed.
 *    What they wrote stays, attributed to their former user id. If a tree
 *    cannot be reached nothing below happens and the request can be retried
 *    (each step is idempotent).
 * 3. In one D1 batch: the account row is scrubbed (email replaced by a
 *    placeholder, name and country cleared, deleted_at set; the row stays so
 *    content can still say "former member" and foreign keys hold), sessions,
 *    sign-in codes, linked sign-in identities (Google), memberships and
 *    messages to admins are deleted, the user's invites are revoked, and the deletion is audited
 *    (without the address). Consent
 *    records are kept as evidence of what was agreed (they hold no contact
 *    data). The address can sign up again as a new account.
 */
import { clearSessionCookie } from './auth/sessions';
import { ApiError, internalError, refusalError } from './http/errors';
import type { ApiRouter } from './http/router';
import { treeStub } from './trees';

/** The placeholder address of a deleted account (unique, never deliverable). */
export function deletedEmail(userId: string): string {
  return `${userId}@deleted.invalid`;
}

export function registerAccountRoutes(api: ApiRouter): void {
  api.on('deleteAccount', async ({ c, env, auth, now }) => {
    const userId = auth.user.id;
    const owned = await env.DB.prepare(
      `SELECT 1 AS x FROM trees WHERE owner_user_id = ?1 AND status <> 'deleted'
       UNION ALL
       SELECT 1 AS x FROM memberships m JOIN trees t ON t.id = m.tree_id
       WHERE m.user_id = ?1 AND m.role = 'owner' AND m.removed_at IS NULL AND t.status <> 'deleted'
       LIMIT 1`,
    )
      .bind(userId)
      .first();
    if (owned) throw new ApiError('conflict', 'you still own a family tree: transfer it to another member or delete it first');

    const trees = await env.DB.prepare("SELECT m.tree_id FROM memberships m JOIN trees t ON t.id = m.tree_id WHERE m.user_id = ? AND t.status <> 'deleted'")
      .bind(userId)
      .all<{ tree_id: string }>();
    for (const { tree_id: treeId } of trees.results) {
      let r: Awaited<ReturnType<ReturnType<typeof treeStub>['removeUser']>>;
      try {
        r = await treeStub(env, treeId).removeUser(userId);
      } catch (err) {
        internalError(err, `remove deleted account from tree ${treeId}`);
        throw new ApiError('unavailable', 'the account could not be deleted right now; try again', { headers: { 'Retry-After': '10' } });
      }
      if (!r.ok) throw refusalError(r.code === 'conflict' ? { ...r, message: 'you still own a family tree: transfer it to another member or delete it first' } : r);
    }

    await env.DB.batch([
      env.DB.prepare("UPDATE users SET email = ?, display_name = '', country = NULL, deleted_at = coalesce(deleted_at, ?) WHERE id = ?").bind(deletedEmail(userId), now, userId),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
      env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(auth.user.email),
      env.DB.prepare('DELETE FROM user_identities WHERE user_id = ?').bind(userId),
      env.DB.prepare('DELETE FROM memberships WHERE user_id = ?').bind(userId),
      env.DB.prepare('DELETE FROM admin_messages WHERE user_id = ?').bind(userId),
      env.DB.prepare('UPDATE invites SET revoked_at = coalesce(revoked_at, ?) WHERE created_by = ?').bind(now, userId),
      env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, NULL, 'account.deleted', ?)").bind(
        now,
        userId,
        JSON.stringify({ trees: trees.results.length }),
      ),
    ]);
    if (auth.session.via === 'cookie') c.header('Set-Cookie', clearSessionCookie());
    return { ok: true as const };
  });
}
