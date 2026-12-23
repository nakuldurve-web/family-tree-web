/**
 * Messages from a tree's members to its owner and admins ("Message the admin").
 *
 * - sendAdminMessage: any member; kept in D1 for the admins to read in the app (no email is
 *   sent). The sender is told beforehand that admins see their name and address to reply.
 * - listAdminMessages / closeAdminMessage (owner and admins): the open messages, oldest
 *   first; closing one deletes it.
 *
 * Audit: message.sent and message.closed, without the text.
 */
import { MAX_ADMIN_MESSAGES } from '@ft/api-contract';
import { RATE_LIMITS } from './auth/policy';
import { enforceRateLimits } from './auth/rate-limit';
import { sessionSecret } from './config';
import { ApiError } from './http/errors';
import type { ApiRouter } from './http/router';
import { requireAdmin, requireMemberRole } from './trees';

interface MessageRow {
  id: string;
  user_id: string;
  person_id: string | null;
  body: string;
  created_at: number;
  display_name: string;
  email: string;
}

export function registerMessageRoutes(api: ApiRouter): void {
  api.on('sendAdminMessage', async ({ env, auth, params, body, now }) => {
    await requireMemberRole(env, params.id, auth.user.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.adminMessagePerUser, subject: auth.user.id }], now);
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO admin_messages (id, tree_id, user_id, person_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, params.id, auth.user.id, body.personId ?? null, body.text, now),
      env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, 'message.sent', '{}')").bind(now, auth.user.id, params.id),
    ]);
    return { messageId: id };
  });

  api.on('listAdminMessages', async ({ env, auth, params }) => {
    await requireAdmin(env, params.id, auth.user.id);
    const rows = await env.DB.prepare(
      `SELECT m.id, m.user_id, m.person_id, m.body, m.created_at, u.display_name, u.email
       FROM admin_messages m JOIN users u ON u.id = m.user_id
       WHERE m.tree_id = ? AND u.deleted_at IS NULL ORDER BY m.created_at, m.id LIMIT ?`,
    )
      .bind(params.id, MAX_ADMIN_MESSAGES)
      .all<MessageRow>();
    return rows.results.map((r) => ({
      id: r.id,
      fromUserId: r.user_id,
      fromName: r.display_name,
      fromEmail: r.email,
      ...(r.person_id !== null ? { personId: r.person_id } : {}),
      text: r.body,
      createdAt: r.created_at,
    }));
  });

  api.on('closeAdminMessage', async ({ env, auth, params, now }) => {
    await requireAdmin(env, params.id, auth.user.id);
    const gone = await env.DB.prepare('DELETE FROM admin_messages WHERE id = ? AND tree_id = ?').bind(params.messageId, params.id).run();
    if ((gone.meta.changes ?? 0) === 0) throw new ApiError('not-found', 'no such message');
    await env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, 'message.closed', '{}')").bind(now, auth.user.id, params.id).run();
    return { ok: true as const };
  });
}
