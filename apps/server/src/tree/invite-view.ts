/**
 * What an invite reveals about a tree before it is accepted, and the checks on
 * an invite's node. Pure functions over a TreeState (the TreeDO calls them).
 *
 * The node's label is computed for a hypothetical member with the invited role
 * (never a real user): it is shown only when that member could see the
 * person's names, the person is not a minor, and then from that member's
 * projection, so a preview never shows more than accepting would.
 */
import { createVisibility, getPerson, isMinor, projectState, type Id, type Member, type Role, type TreeState, type UserId } from '@ft/core';
import { MAX_NAME } from '@ft/api-contract';
import { resolveName, type NameRules } from '@ft/names';
import type { Today } from '@ft/tree-engine';

/** The hypothetical invitee's member id. Not a valid user id (users have UUIDs), so it never names a real user. */
export const HYPOTHETICAL_INVITEE: UserId = '~invitee';

/** Why a person cannot be a claim's node: children are profiles managed by a guardian, never accounts (plan §6.3). */
export const MINOR_NODE_MESSAGE = "this person is a minor: a child's profile is managed by a parent or guardian in the tree and cannot be claimed by an account";

/**
 * Why a person cannot be an invite's node, or null when it can. A minor
 * (guardian-managed, or possibly under the tree's minor age on `today`)
 * cannot be one.
 */
export function nodeProblem(state: TreeState, personId: Id, today: Today): { code: 'validation-failed' | 'conflict'; message: string } | null {
  const p = getPerson(state, personId);
  if (!p || p.deletedAt !== undefined) return { code: 'validation-failed', message: 'no such person in this tree' };
  if (p.placeholder === true) return { code: 'validation-failed', message: 'a placeholder cannot be claimed' };
  if (isMinor(state, personId, today)) return { code: 'validation-failed', message: MINOR_NODE_MESSAGE };
  if (p.claimedBy !== undefined) return { code: 'conflict', message: 'this person is already claimed by a member' };
  return null;
}

/** The node's display name as a new member with `role` would see it; undefined when hidden (or a minor). */
export function inviteeLabel(state: TreeState, personId: Id, role: Role, today: Today, rules: NameRules): string | undefined {
  const p = getPerson(state, personId);
  if (!p || p.deletedAt !== undefined || p.placeholder === true) return undefined;
  if (isMinor(state, personId, today)) return undefined;
  const member: Member = { userId: HYPOTHETICAL_INVITEE, role, joinedAt: 0 };
  const hypothetical: TreeState = { ...state, members: { ...state.members, [HYPOTHETICAL_INVITEE]: member } };
  if (!createVisibility(hypothetical, HYPOTHETICAL_INVITEE, today).canSee(personId, 'names')) return undefined;
  const projected = projectState(hypothetical, HYPOTHETICAL_INVITEE, today);
  const text = resolveName(projected, personId, rules).text.trim();
  return text === '' ? undefined : text.slice(0, MAX_NAME);
}
