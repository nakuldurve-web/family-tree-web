/** Types and constants shared by the Worker and the TreeDO. */
import { MAX_CLOCK_SKEW_MS, SYNC_MAX_OPS_PER_MINUTE, SYNC_MAX_REJECTED_PER_MINUTE, type ApiErrorCode, type ApiIssue, type ImportTreeCounts, type Plan } from '@ft/api-contract';
import type { EngineLimits } from '@ft/tree-engine';
import type { MediaKind, Role, TreeSettings } from '@ft/core';

/**
 * Request header carrying the authenticated user from the Worker to the TreeDO.
 * The Worker builds the request to the Durable Object from scratch, so nothing a
 * client sends (this header included) reaches it; Durable Objects are not
 * reachable from the internet.
 */
export const INTERNAL_USER_HEADER = 'X-FT-Internal-User';

/**
 * Further headers of the Worker's request to the TreeDO's sync endpoint (built
 * the same way): the id (SHA-256) of the session that authenticated the
 * handshake and when it expires (epoch ms; renewals of it are seen at the
 * tree's alarm), kept in the socket's attachment so that ending the session
 * closes the socket (TreeDO.closeSessions).
 */
export const INTERNAL_SESSION_HEADER = 'X-FT-Internal-Session';
export const INTERNAL_SESSION_EXPIRES_HEADER = 'X-FT-Internal-Session-Expires';

/**
 * Message of the not-found answer for a tree the caller cannot see. The Worker
 * and the TreeDO answer a missing tree, a deleted tree and a tree the caller is
 * not a member of with exactly the same body, so tree ids cannot be probed.
 */
export const TREE_NOT_FOUND_MESSAGE = 'no such tree';

/** URL of the TreeDO's WebSocket endpoint (only the path matters). */
export const DO_SYNC_URL = 'https://tree.internal/sync';

/** What the Worker passes to TreeDO.init. */
export interface TreeInit {
  treeId: string;
  ownerUserId: string;
  ownerName: string;
  name: string;
  packs: string[];
  defaultVariant: string;
  referenceLocation?: TreeSettings['referenceLocation'];
  plan: Plan;
  /** Creation time (epoch ms). */
  now: number;
}

/** TreeDO.init's answer. */
export type InitResult = { ok: true; created: boolean } | { ok: false; error: string };

/** TreeDO.summary: the tree as one member sees it. */
export interface TreeSummaryRpc {
  id: string;
  name: string;
  role: Role;
  plan: Plan;
  memberCount: number;
}

/** The plan limits a TreeDO enforces (a snapshot kept in its meta row). */
export interface PlanLimits {
  plan: Plan;
  /** Most active members who can edit others (owner, admins, editors); null = unlimited. */
  maxEditors: number | null;
  /** Most media bytes (sum of non-deleted MediaItem.bytes, plus uploads not yet recorded); null = unlimited. */
  maxMediaBytes: number | null;
  /** Whether video may be uploaded. */
  video: boolean;
  /**
   * Days of history (and so of undo) kept; null = all. Each daily alarm moves the engine's
   * history floor to the last commit made before that many days ago and deletes older commits.
   */
  historyDays: number | null;
}

const MB = 1_000_000;

/** Initial numbers from the plan (§6.4); to be tuned after the pilot. */
export const PLAN_LIMITS: { readonly [P in Plan]: PlanLimits } = {
  free: { plan: 'free', maxEditors: 10, maxMediaBytes: 500 * MB, video: false, historyDays: 30 },
  family: { plan: 'family', maxEditors: null, maxMediaBytes: 20_000 * MB, video: true, historyDays: null },
};

/** Stored rejections kept per actor (older ones are deleted from SQLite; a pruned op sent again is decided afresh). */
export const MAX_REJECTIONS_PER_ACTOR = 1000;

/**
 * The engine settings every TreeDO runs with (see EngineLimits in @ft/tree-engine):
 * - ops stamped more than MAX_CLOCK_SKEW_MS ahead of the server clock are refused 'clock-skew';
 * - per socket, SYNC_MAX_OPS_PER_MINUTE requests and SYNC_MAX_REJECTED_PER_MINUTE new
 *   rejections a minute, beyond which the socket is closed ('rate-limited', 4429);
 * - at most MAX_REJECTIONS_PER_ACTOR stored rejections per actor;
 * - the projection shadow check on a 1% sample of projected ops (snapshots are always exact;
 *   checking every op costs a full projection of the tree per viewer per commit, which a
 *   Durable Object cannot afford on large trees).
 * The history a plan keeps is PlanLimits.historyDays.
 */
export const ENGINE_LIMITS = {
  maxClockSkewMs: MAX_CLOCK_SKEW_MS,
  maxOpsPerMinute: SYNC_MAX_OPS_PER_MINUTE,
  maxRejectedPerMinute: SYNC_MAX_REJECTED_PER_MINUTE,
  maxRejectionsPerActor: MAX_REJECTIONS_PER_ACTOR,
  verifyProjection: 'sample',
  verifySampleRate: 0.01,
} as const satisfies Partial<EngineLimits>;

/** A stored limits snapshot with any field it lacks (snapshots made by older code) taken from its plan's current limits. */
export function completeLimits(stored: Partial<PlanLimits> & { plan: Plan }): PlanLimits {
  const base = Object.prototype.hasOwnProperty.call(PLAN_LIMITS, stored.plan) ? PLAN_LIMITS[stored.plan] : PLAN_LIMITS.free;
  return { ...base, ...stored };
}

/** An expected refusal from a TreeDO RPC (RPC exceptions lose their type, so refusals are results). */
export interface RpcRefusal {
  ok: false;
  code: ApiErrorCode;
  message: string;
  /** For 'validation-failed': the request field at fault. */
  field?: string;
}

/** A TreeDO RPC result: `{ ok: true, ...T }` or a refusal. */
export type RpcResult<T extends object = object> = ({ ok: true } & T) | RpcRefusal;

export function refusal(code: ApiErrorCode, message: string, field?: string): RpcRefusal {
  return { ok: false, code, message, ...(field !== undefined ? { field } : {}) };
}

/** TreeDO.importRecords's answer: what was stored, or a refusal (with the first problems for 'validation-failed'). */
export type ImportRpcResult =
  | { ok: true; counts: ImportTreeCounts; seq: number; commits: number }
  | (RpcRefusal & { issues?: ApiIssue[] });

/** Roles that can edit others' data (and count against the free plan's editor limit). */
export const EDITING_ROLES: ReadonlySet<Role> = new Set<Role>(['owner', 'admin', 'editor']);

/** TreeDO.acceptInvite's input: the invite (as D1 stores it) and the user accepting it. */
export interface AcceptInviteRpc {
  userId: string;
  /** The user's display name (copied into their member record). */
  displayName: string;
  role: Exclude<Role, 'owner'>;
  personId: string | null;
  autoApprove: boolean;
  /** The admin who created the invite: it works only while they are an active admin or the owner. */
  createdBy: string;
  /** When the invite was created (server clock): it cannot bring back a member removed at or after this time. */
  inviteCreatedAt: number;
}

/** TreeDO.invitePreview's answer. */
export interface InvitePreviewRpc {
  treeName: string;
  /** The inviter's member display name (null when the tree has none). */
  inviterName: string | null;
  /** The node's label as an invitee would see it (null when there is no node, it is hidden, or the invite is spent). */
  personLabel: string | null;
}

/** TreeDO.mediaReserve's input. */
export interface MediaReserveRpc {
  userId: string;
  mediaId: string;
  kind: MediaKind;
  mime: string;
  bytes: number;
  personIds: string[];
  caption: string | null;
}

/** TreeDO.mediaFor's answer: whether the caller may download the item. */
export type MediaAccessRpc =
  | { status: 'no-tree' }
  | { status: 'no-item' }
  /** `fileId`: the media id whose file to serve (the item's own, or its thumbnail's upload). */
  | { status: 'ok'; mime: string; fileId: string };
