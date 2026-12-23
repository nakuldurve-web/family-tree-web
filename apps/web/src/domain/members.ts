/** Who is in a tree, and the changes the Members screen makes (the server has the final word). */
import type { Id, Member, OpBody, Role, TreeState, UserId } from '@ft/core';

export type GivenRole = Exclude<Role, 'owner'>;

const ORDER: readonly Role[] = ['owner', 'admin', 'editor', 'contributor', 'viewer'];

const activeOf = (state: TreeState, userId: UserId): Member | null => {
  const m = state.members[userId];
  return m && m.removedAt === undefined ? m : null;
};

/** Current members, the owner first, then by role and name. */
export function membersOf(state: TreeState): Member[] {
  return Object.values(state.members)
    .filter((m) => m.removedAt === undefined)
    .sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || (a.displayName ?? '').localeCompare(b.displayName ?? '') || (a.userId < b.userId ? -1 : 1));
}

/** The person in the tree a member is confirmed as, unless deleted. */
export function memberPersonId(state: TreeState, m: Member): Id | null {
  return m.personId !== undefined && state.persons[m.personId]?.deletedAt === undefined && state.persons[m.personId] ? m.personId : null;
}

/** Roles this member may give: only the owner makes admins (as with invitations). */
export function givableRoles(role: Role | null): GivenRole[] {
  if (role === 'owner') return ['viewer', 'contributor', 'editor', 'admin'];
  return role === 'admin' ? ['viewer', 'contributor', 'editor'] : [];
}

/** The owner manages everyone else; admins everyone but the owner and other admins. */
export function canManage(state: TreeState, me: UserId, target: UserId): boolean {
  const mine = activeOf(state, me)?.role ?? null;
  const theirs = activeOf(state, target)?.role;
  if (theirs === undefined || theirs === 'owner' || me === target) return false;
  return givableRoles(mine).includes(theirs);
}

/** Null when nothing would change or it is not theirs to change (any more). */
export function memberRoleOp(state: TreeState, me: UserId, target: UserId, role: GivenRole): OpBody | null {
  if (!canManage(state, me, target) || !givableRoles(activeOf(state, me)?.role ?? null).includes(role)) return null;
  return activeOf(state, target)?.role === role ? null : { type: 'member.patch', userId: target, patch: { role } };
}

export function removeMemberOp(state: TreeState, me: UserId, target: UserId): OpBody | null {
  return canManage(state, me, target) ? { type: 'member.remove', userId: target } : null;
}

/** The owner makes another member the owner and stays on as an admin, in one step. */
export function handOverOp(state: TreeState, me: UserId, target: UserId): OpBody | null {
  if (activeOf(state, me)?.role !== 'owner' || !activeOf(state, target) || me === target) return null;
  return {
    type: 'batch',
    ops: [
      { type: 'member.patch', userId: target, patch: { role: 'owner' } },
      { type: 'member.patch', userId: me, patch: { role: 'admin' } },
    ],
  };
}

/** Whether a name was typed as shown; capitals and extra spaces (phone keyboards) do not matter. */
export function sameName(typed: string, name: string): boolean {
  const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
  return norm(typed) !== '' && norm(typed) === norm(name);
}
