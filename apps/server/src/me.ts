/** me: the signed-in user and their trees. */
import type { Plan, ROLES, TreeSummary } from '@ft/api-contract';
import { meUser } from './db/users';
import type { ApiRouter } from './http/router';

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

export function registerMeRoutes(api: ApiRouter): void {
  api.on('me', async ({ env, auth }) => ({ user: meUser(auth.user), trees: await treesOf(env.DB, auth.user.id) }));
}
