/** Types and constants shared by the Worker and the TreeDO. */
import type { ApiErrorCode, Plan } from '@ft/api-contract';
import type { MediaKind, Role, TreeSettings } from '@ft/core';

/**
 * Request header carrying the authenticated user from the Worker to the TreeDO.
 * The Worker builds the request to the Durable Object from scratch, so nothing a
 * client sends (this header included) reaches it; Durable Objects are not
 * reachable from the internet.
 */
export const INTERNAL_USER_HEADER = 'X-FT-Internal-User';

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
}

const MB = 1_000_000;

/** Initial numbers from the plan (§6.4); to be tuned after the pilot. */
export const PLAN_LIMITS: { readonly [P in Plan]: PlanLimits } = {
  free: { plan: 'free', maxEditors: 10, maxMediaBytes: 500 * MB, video: false },
  family: { plan: 'family', maxEditors: null, maxMediaBytes: 20_000 * MB, video: true },
};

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
export type MediaAccessRpc = { status: 'no-tree' } | { status: 'no-item' } | { status: 'ok'; mime: string };
