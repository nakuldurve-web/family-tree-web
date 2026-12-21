/**
 * Ending a session closes the sync sockets it opened. Each socket's attachment
 * in its TreeDO carries the id (SHA-256) of the session that opened it, so the
 * Worker asks every tree the user belongs to (from the D1 memberships mirror)
 * to close that user's sockets of the ended sessions (TreeDO.closeSessions).
 *
 * The mirror can lag a tree the user has just joined, and a tree can be
 * unreachable for a moment: such a tree still closes those sockets itself, at
 * its next alarm (it checks every open socket's session in D1) or when a
 * socket's session expiry passes (see TreeDO).
 */
import type { Env } from '../env';
import { internalError } from '../http/errors';
import { treeStub } from '../trees';

/** Trees `userId` is an active member of, per the mirror (deleted trees left out). */
export async function memberTreeIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare("SELECT m.tree_id FROM memberships m JOIN trees t ON t.id = m.tree_id WHERE m.user_id = ? AND m.removed_at IS NULL AND t.status <> 'deleted'")
    .bind(userId)
    .all<{ tree_id: string }>();
  return rows.results.map((r) => r.tree_id);
}

/**
 * Closes `userId`'s sync sockets opened by `sessionIds` (null: every session) in
 * every tree they belong to. Best effort: a failure is logged, never thrown (the
 * session itself is already gone, and the tree's alarm closes what is left).
 * Returns the number of sockets closed.
 */
export async function closeSessionSockets(env: Env, userId: string, sessionIds: readonly string[] | null): Promise<number> {
  let trees: string[];
  try {
    trees = await memberTreeIds(env.DB, userId);
  } catch (err) {
    internalError(err, 'list trees to close session sockets');
    return 0;
  }
  const ids = sessionIds === null ? null : [...sessionIds];
  const results = await Promise.allSettled(trees.map((treeId) => treeStub(env, treeId).closeSessions(userId, ids)));
  let closed = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') closed += r.value;
    else internalError(r.reason, `close session sockets in tree ${trees[i]}`);
  });
  return closed;
}

/**
 * A browser signing in again: its previous cookie session (if any) is ended,
 * with its sync sockets, rather than left behind. Native (bearer) sessions are
 * never touched by a browser sign-in.
 */
export async function replacePreviousBrowserSession(env: Env, previous: { userId: string; sessionId: string; via: 'cookie' | 'bearer' } | null): Promise<void> {
  if (previous?.via !== 'cookie') return;
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(previous.sessionId).run();
  await closeSessionSockets(env, previous.userId, [previous.sessionId]);
}
