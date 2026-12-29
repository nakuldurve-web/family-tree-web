/**
 * Invites (plan §7.2).
 *
 * - createInvite (owner and admins): a code of INVITE_CODE_BYTES random bytes
 *   (base64url, 144 bits); D1 keeps only its SHA-256 (the code is shown once),
 *   and the link is APP_ORIGIN/invite/<code>. A node invite names a person
 *   who can be claimed (exists, not a placeholder, not claimed).
 * - previewInvite (public, rate-limited per client address): the tree name,
 *   the inviter's name, the role, whether it is spent (expired or every use
 *   taken) and, for a live node invite, the node's label as a member with that
 *   role would see it (never a minor's, never a hidden name). Revoked codes,
 *   unknown codes and deleted trees all answer the same not-found.
 * - acceptInvite (signed in): an existing member gets the same answer again and
 *   uses nothing. Otherwise one use is taken with a single conditional UPDATE
 *   (expiry, revocation and remaining uses checked in the statement, so
 *   concurrent accepts can never exceed max_uses); the TreeDO then adds the
 *   member and files the claim as server ops. When the TreeDO refuses (the plan's
 *   editor limit for an invite without a node, an inviter who is no longer an
 *   admin, a removed member using an invite made before their removal …) the
 *   use is given back. A node invite at the editor limit joins the user as a
 *   contributor, so the limit never stops anyone claiming their own node.
 * - listInvites / revokeInvite (owner and admins).
 * - GET /invite/:code: an HTML landing page with Open Graph tags (tree name and
 *   inviter only, escaped; no script; not indexed) linking to the web app. A spent
 *   invite (used up or expired) redirects there instead: the app opens the tree for
 *   those who joined and its home page, with a word of explanation, for the rest.
 *
 * Audit: invite.created, invite.accepted, invite.revoked (claims and members
 * are audited by the TreeDO's mirror). Codes never appear in audit details.
 */
import type { Hono } from 'hono';
import { InviteCodeSchema, type InviteSummary, type RouteResponse } from '@ft/api-contract';
import type { Role } from '@ft/core';
import { RATE_LIMITS } from './auth/policy';
import { randomToken, sha256Hex } from './auth/crypto';
import { enforceRateLimits, ipBucket } from './auth/rate-limit';
import { appOrigin, sessionSecret } from './config';
import type { AppEnv, Env } from './env';
import { ApiError, internalError, refusalError } from './http/errors';
import type { ApiRouter } from './http/router';
import { requireAdmin, requireListedTree, treeStub } from './trees';

/** Random bytes in an invite code (144 bits; 24 base64url characters). */
export const INVITE_CODE_BYTES = 18;
const DAY = 24 * 3600_000;
const NO_SUCH_INVITE = 'no such invite';

export interface InviteRow {
  id: string | null;
  tree_id: string;
  person_id: string | null;
  role: Exclude<Role, 'owner'>;
  created_by: string;
  expires_at: number;
  max_uses: number;
  uses: number;
  auto_approve: number;
  revoked_at: number | null;
  created_at: number;
  inviter_name: string | null;
}

const noSuchInvite = (): ApiError => new ApiError('not-found', NO_SUCH_INVITE);

/** An invite by its code hash, when its tree is not deleted (revoked ones included). */
export async function findInvite(db: D1Database, codeHash: string): Promise<InviteRow | null> {
  return db
    .prepare(
      `SELECT i.id, i.tree_id, i.person_id, i.role, i.created_by, i.expires_at, i.max_uses, i.uses, i.auto_approve, i.revoked_at, i.created_at, u.display_name AS inviter_name
       FROM invites i JOIN trees t ON t.id = i.tree_id LEFT JOIN users u ON u.id = i.created_by
       WHERE i.code_hash = ? AND t.status <> 'deleted'`,
    )
    .bind(codeHash)
    .first<InviteRow>();
}

const isSpent = (inv: InviteRow, now: number): boolean => now >= inv.expires_at || inv.uses >= inv.max_uses;

type Preview = RouteResponse<'previewInvite'>;

/** The public preview of a live (not revoked) invite, or null. */
async function previewOf(env: Env, code: string, now: number): Promise<Preview | null> {
  const inv = await findInvite(env.DB, await sha256Hex(code));
  if (!inv || inv.revoked_at !== null) return null;
  const expired = isSpent(inv, now);
  const view = await treeStub(env, inv.tree_id).invitePreview({ role: inv.role, personId: inv.person_id, createdBy: inv.created_by, expired });
  if (!view) return null;
  return {
    treeName: view.treeName,
    inviterName: view.inviterName ?? inv.inviter_name ?? '',
    ...(view.personLabel !== null ? { personLabel: view.personLabel } : {}),
    role: inv.role,
    expired,
  };
}

function limitPreviews(env: Env, ip: string, now: number): Promise<void> {
  return enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.invitePreviewPerIp, subject: ipBucket(ip) }], now);
}

function audit(db: D1Database, at: number, actor: string, treeId: string, action: string, detail: Record<string, unknown>): D1PreparedStatement {
  return db.prepare('INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json) VALUES (?, ?, ?, ?, ?)').bind(at, actor, treeId, action, JSON.stringify(detail));
}

/** Gives back a use taken for an acceptance that did not happen. */
async function refundUse(db: D1Database, codeHash: string): Promise<void> {
  try {
    await db.prepare('UPDATE invites SET uses = uses - 1 WHERE code_hash = ? AND uses > 0').bind(codeHash).run();
  } catch (err) {
    internalError(err, 'refund an invite use');
  }
}

export function registerInviteRoutes(api: ApiRouter): void {
  api.on('createInvite', async ({ env, auth, params, body, now }) => {
    await requireListedTree(env.DB, params.id);
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.createInvitePerUser, subject: auth.user.id }], now);
    const check = await treeStub(env, params.id).inviteCheck(auth.user.id, body.personId ?? null);
    if (!check.ok) throw refusalError(check);
    const code = randomToken(INVITE_CODE_BYTES);
    const inviteId = crypto.randomUUID();
    const expiresAt = now + body.expiresInDays * DAY;
    const autoApprove = body.autoApprove === true && body.personId !== undefined;
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO invites (code_hash, id, tree_id, person_id, role, created_by, expires_at, max_uses, uses, auto_approve, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
      ).bind(await sha256Hex(code), inviteId, params.id, body.personId ?? null, body.role, auth.user.id, expiresAt, body.maxUses, autoApprove ? 1 : 0, now),
      audit(env.DB, now, auth.user.id, params.id, 'invite.created', {
        inviteId,
        role: body.role,
        ...(body.personId !== undefined ? { personId: body.personId } : {}),
        maxUses: body.maxUses,
        autoApprove,
        expiresAt,
      }),
    ]);
    return { code, url: `${appOrigin(env)}/invite/${code}`, expiresAt, inviteId };
  });

  api.on('listInvites', async ({ env, auth, params, now }) => {
    await requireAdmin(env, params.id, auth.user.id);
    const rows = await env.DB.prepare(
      `SELECT id, role, person_id, expires_at, max_uses, uses, auto_approve, created_at FROM invites
       WHERE tree_id = ? AND revoked_at IS NULL AND id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 100`,
    )
      .bind(params.id)
      .all<{ id: string; role: InviteSummary['role']; person_id: string | null; expires_at: number; max_uses: number; uses: number; auto_approve: number; created_at: number }>();
    return rows.results.map((r) => ({
      id: r.id,
      role: r.role,
      ...(r.person_id !== null ? { personId: r.person_id } : {}),
      expiresAt: r.expires_at,
      maxUses: r.max_uses,
      uses: r.uses,
      autoApprove: r.auto_approve === 1,
      createdAt: r.created_at,
      expired: now >= r.expires_at || r.uses >= r.max_uses,
    }));
  });

  api.on('revokeInvite', async ({ env, auth, params, now }) => {
    await requireAdmin(env, params.id, auth.user.id);
    const res = await env.DB.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND tree_id = ? AND revoked_at IS NULL').bind(now, params.inviteId, params.id).run();
    if (res.meta.changes > 0) {
      await audit(env.DB, now, auth.user.id, params.id, 'invite.revoked', { inviteId: params.inviteId }).run();
      return { ok: true as const };
    }
    const exists = await env.DB.prepare('SELECT 1 AS x FROM invites WHERE id = ? AND tree_id = ?').bind(params.inviteId, params.id).first();
    if (!exists) throw noSuchInvite();
    return { ok: true as const };
  });

  api.on('previewInvite', async ({ env, params, now, ip }) => {
    await limitPreviews(env, ip, now);
    const preview = await previewOf(env, params.code, now);
    if (!preview) throw noSuchInvite();
    return preview;
  });

  api.on('acceptInvite', async ({ env, auth, params, now }) => {
    const userId = auth.user.id;
    await enforceRateLimits(env.DB, sessionSecret(env), [{ rule: RATE_LIMITS.acceptInvitePerUser, subject: userId }], now);
    const codeHash = await sha256Hex(params.code);
    const inv = await findInvite(env.DB, codeHash);
    if (!inv || inv.revoked_at !== null) throw noSuchInvite();
    const treeId = inv.tree_id;
    const stub = treeStub(env, treeId);
    const answer = (claimId: string | null) => ({ treeId, ...(claimId !== null ? { claimId } : {}) });

    const status = await stub.memberStatus(userId, inv.person_id);
    if (!status) throw noSuchInvite();
    if (status.member) return answer(status.claimId);
    if (now >= inv.expires_at) throw new ApiError('gone', 'this invite has expired; ask for a new one');

    const taken = await env.DB.prepare(
      'UPDATE invites SET uses = uses + 1 WHERE code_hash = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses RETURNING uses',
    )
      .bind(codeHash, now)
      .first<{ uses: number }>();
    if (!taken) {
      const again = await findInvite(env.DB, codeHash);
      if (!again || again.revoked_at !== null) throw noSuchInvite();
      if (now >= again.expires_at) throw new ApiError('gone', 'this invite has expired; ask for a new one');
      throw new ApiError('conflict', 'every use of this invite has been taken; ask for a new one');
    }

    let result: Awaited<ReturnType<typeof stub.acceptInvite>>;
    try {
      result = await stub.acceptInvite({
        userId,
        displayName: auth.user.displayName,
        role: inv.role,
        personId: inv.person_id,
        autoApprove: inv.auto_approve === 1,
        createdBy: inv.created_by,
        inviteCreatedAt: inv.created_at,
      });
    } catch (err) {
      await refundUse(env.DB, codeHash);
      internalError(err, `accept invite to tree ${treeId}`);
      throw new ApiError('unavailable', 'the invite could not be accepted right now; try again', { headers: { 'Retry-After': '5' } });
    }
    if (!result.ok) {
      await refundUse(env.DB, codeHash);
      throw refusalError(result);
    }
    if (!result.joined) {
      // Became a member meanwhile (a concurrent accept): nothing was used.
      await refundUse(env.DB, codeHash);
      return answer(result.claimId);
    }
    await audit(env.DB, now, userId, treeId, 'invite.accepted', {
      inviteId: inv.id,
      // The role granted: a node invite at the editor limit joins as a contributor (TreeDO.acceptInvite).
      role: result.role,
      ...(result.claimId !== null ? { claimId: result.claimId } : {}),
    }).run();
    return answer(result.claimId);
  });
}

// ───────────── landing page ─────────────

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for HTML element content and quoted attribute values. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

/** No scripts, no external resources, inline styles only. */
export const LANDING_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const STYLE =
  'body{font-family:system-ui,sans-serif;margin:0;padding:2rem 1rem;background:#f7f5f0;color:#222}main{max-width:32rem;margin:0 auto;background:#fff;padding:2rem;border-radius:12px}h1{font-size:1.5rem;margin-top:0}a.button{display:inline-block;padding:.75rem 1.25rem;background:#2f5d50;color:#fff;border-radius:8px;text-decoration:none}.small{font-size:.95rem;line-height:1.5;color:#444}';

function page(status: number, title: string, meta: Record<string, string>, body: string): Response {
  const metaTags = Object.entries(meta)
    .map(([k, v]) => `<meta property="${escapeHtml(k)}" content="${escapeHtml(v)}">`)
    .join('\n');
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
${metaTags}
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': LANDING_CSP, 'X-Robots-Tag': 'noindex' },
  });
}

function invalidPage(home: string): Response {
  return page(404, 'Invitation not found', {}, '<h1>This invitation link is not valid</h1>\n<p>It may have been mistyped or withdrawn. Ask the person who invited you for a new link.</p>\n<p lang="mr">ही आमंत्रणाची लिंक योग्य नाही. आमंत्रण देणाऱ्या व्यक्तीकडून नवी लिंक मागा.</p>\n' + `<p><a class="button" href="${escapeHtml(home)}/">Go to the home page</a></p>`);
}

/** GET /invite/:code: the landing page an invite link opens (and link previews read). */
export function registerInviteLandingPage(app: Hono<AppEnv>): void {
  app.get('/invite/:code', async (c) => {
    const now = Date.now();
    const code = c.req.param('code');
    if (!InviteCodeSchema.safeParse(code).success) return invalidPage(appOrigin(c.env));
    await limitPreviews(c.env, c.req.header('CF-Connecting-IP')?.trim() ?? '', now);
    const preview = await previewOf(c.env, code, now);
    if (!preview) return invalidPage(appOrigin(c.env));
    const link = `${appOrigin(c.env)}/?invite=${encodeURIComponent(code)}`;
    // Used up or expired: the app takes whoever already joined to their tree, and anyone else to its home page.
    if (preview.expired) return new Response(null, { status: 302, headers: { Location: link, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
    const tree = escapeHtml(preview.treeName);
    const inviter = escapeHtml(preview.inviterName || 'A family member');
    const description = `${preview.inviterName || 'A family member'} invited you to join this family tree.`;
    const body = `<h1>${tree}</h1>\n<p>${inviter} invited you to join this family tree. You will be able to see your relatives, and add or check details.</p>\n<p><a class="button" href="${escapeHtml(link)}">Open the invitation</a></p>\n<p class="small">Next, you sign in with the Google (Gmail) account you already use, or make one free. It takes about a minute, there is nothing to install, and no payment or card details are asked for. If the sender’s name is not someone you know, close this page.</p>\n<div lang="mr">\n<p>${escapeHtml(preview.inviterName || 'कुटुंबातील एका सदस्या')} यांनी तुम्हाला या वंशवृक्षात सामील होण्याचे आमंत्रण दिले आहे.</p>\n<p><a class="button" href="${escapeHtml(link)}&amp;lang=mr">आमंत्रण उघडा</a></p>\n<p class="small">पुढे तुमच्या नेहमीच्या Google (Gmail) खात्याने साइन इन करा किंवा मोफत नवे खाते तयार करा. काहीही इन्स्टॉल करावे लागत नाही आणि पैसे किंवा कार्डची माहिती विचारली जात नाही. पाठवणारी व्यक्ती ओळखीची नसेल तर हे पान बंद करा.</p>\n</div>`;
    return page(200, `Join ${preview.treeName}`, { 'og:type': 'website', 'og:title': `Join ${preview.treeName}`, 'og:description': description }, body);
  });
}
