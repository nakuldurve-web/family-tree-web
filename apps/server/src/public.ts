/**
 * Public removal requests (plan §7.6): anyone, member or not, can ask for a
 * person's data to be removed. The request is stored in D1 (status 'open',
 * due in REMOVAL_RESPONSE_DAYS), audited, and, when the hint identifies a live
 * tree (an invite code of it, revoked or not, or its id), emailed to the
 * tree's owner and admins. The answer is always just the request id, so it
 * never reveals whether a tree or a person exists. Invite codes are
 * credentials: a resolved hint is stored as "invite:<inviteId>" or
 * "tree:<treeId>", never as the code. The requester's contact details stay
 * with us (support), not in the email to the family.
 */
import { RATE_LIMITS } from './auth/policy';
import { sha256Hex } from './auth/crypto';
import { enforceRateLimits, ipBucket } from './auth/rate-limit';
import { sessionSecret } from './config';
import { createEmailSender } from './email';
import { internalError } from './http/errors';
import type { ApiRouter } from './http/router';
import type { AppContext } from './env';

/** Days the tree's admins have to act before support takes over. */
export const REMOVAL_RESPONSE_DAYS = 14;
const DAY = 24 * 3600_000;

interface Resolved {
  treeId: string;
  treeName: string;
  storedHint: string;
}

/** The live tree a hint names: an invite code (any status) or a tree id. */
async function resolveHint(db: D1Database, hint: string): Promise<Resolved | null> {
  const byInvite = await db
    .prepare("SELECT i.id AS invite_id, t.id AS tree_id, t.name FROM invites i JOIN trees t ON t.id = i.tree_id WHERE i.code_hash = ? AND t.status <> 'deleted'")
    .bind(await sha256Hex(hint))
    .first<{ invite_id: string | null; tree_id: string; name: string }>();
  if (byInvite) return { treeId: byInvite.tree_id, treeName: byInvite.name, storedHint: byInvite.invite_id ? `invite:${byInvite.invite_id}` : 'invite' };
  const byId = await db.prepare("SELECT id, name FROM trees WHERE id = ? AND status <> 'deleted'").bind(hint).first<{ id: string; name: string }>();
  return byId ? { treeId: byId.id, treeName: byId.name, storedHint: `tree:${byId.id}` } : null;
}

/** Emails the tree's owner and admins (live accounts only). Failures are logged, never shown to the requester. */
async function notifyAdmins(c: AppContext, r: Resolved, request: { id: string; personDescription: string; reason: string; dueAt: number }): Promise<void> {
  try {
    const rows = await c.env.DB.prepare(
      `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.tree_id = ? AND m.role IN ('owner', 'admin') AND m.removed_at IS NULL AND u.deleted_at IS NULL`,
    )
      .bind(r.treeId)
      .all<{ email: string }>();
    const sender = createEmailSender(c.env, c.req.url);
    const due = new Date(request.dueAt).toISOString().slice(0, 10);
    const text = [
      `Someone has asked for information about a person to be removed from your family tree "${r.treeName}".`,
      '',
      `Request: ${request.id}`,
      `About: ${request.personDescription}`,
      `Reason: ${request.reason}`,
      '',
      `Please review the person's details in the app and remove or hide what is asked by ${due}. If the request is not dealt with by then, our support team will follow it up.`,
      'For privacy, the requester’s contact details are not shared in this email.',
    ].join('\n');
    for (const { email } of rows.results) {
      await sender.send({ to: email, subject: `Removal request for your family tree`, text });
    }
  } catch (err) {
    internalError(err, `notify admins of removal request ${request.id}`);
  }
}

export function registerPublicRoutes(api: ApiRouter): void {
  api.on('removalRequest', async ({ c, env, body, now, ip }) => {
    await enforceRateLimits(
      env.DB,
      sessionSecret(env),
      [
        { rule: RATE_LIMITS.removalPerIp, subject: ipBucket(ip) },
        { rule: RATE_LIMITS.removalPerHint, subject: body.treeHint },
      ],
      now,
    );
    const resolved = await resolveHint(env.DB, body.treeHint);
    const id = crypto.randomUUID();
    const dueAt = now + REMOVAL_RESPONSE_DAYS * DAY;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO removal_requests (id, tree_hint, tree_id, person_description, requester_name, requester_contact, reason, status, created_at, due_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      ).bind(id, resolved?.storedHint ?? body.treeHint, resolved?.treeId ?? null, body.personDescription, body.requesterName, body.requesterContact, body.reason, now, dueAt, now),
      env.DB.prepare("INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, NULL, ?, 'removal.requested', ?)").bind(
        now,
        resolved?.treeId ?? null,
        JSON.stringify({ requestId: id, identified: resolved !== null }),
      ),
    ]);
    if (resolved) c.executionCtx.waitUntil(notifyAdmins(c, resolved, { id, personDescription: body.personDescription, reason: body.reason, dueAt }));
    return { requestId: id };
  });
}
