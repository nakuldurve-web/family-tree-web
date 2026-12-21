/** What a role may do in the UI (core's authorize has the final word; this only picks what to show). */
import type { Id, Role, TreeState, UserId } from '@ft/core';

/** Adds and edits anyone directly. */
export const canEditOthers = (role: Role | null): boolean => role === 'owner' || role === 'admin' || role === 'editor';
/** Can propose edits (contributors' edits become suggestions). */
export const canPropose = (role: Role | null): boolean => canEditOthers(role) || role === 'contributor';
/** Invites, approves claims. */
export const isAdmin = (role: Role | null): boolean => role === 'owner' || role === 'admin';
/** Decides suggestions (editors only those they could apply themselves; core checks). */
export const canReview = (role: Role | null): boolean => canEditOthers(role);

/** The viewer's claimed node: their member record, else a person claimed by them. */
export function viewerPersonOf(state: TreeState, userId: UserId, welcomePersonId: Id | null): Id | null {
  const m = state.members[userId];
  const pid = m?.personId ?? welcomePersonId ?? Object.values(state.persons).find((p) => p.claimedBy === userId && p.deletedAt === undefined)?.id;
  return pid && state.persons[pid] && state.persons[pid].deletedAt === undefined ? pid : null;
}

/** The viewer's pending claim, if any. */
export function pendingClaimOf(state: TreeState, userId: UserId): { id: Id; personId: Id } | null {
  const c = Object.values(state.claims).find((x) => x.userId === userId && x.status === 'pending');
  return c ? { id: c.id, personId: c.personId } : null;
}

/** People shown in lists and onboarding: active and not placeholders. */
export function realPersons(state: TreeState): Id[] {
  return Object.values(state.persons)
    .filter((p) => p.deletedAt === undefined && !p.placeholder)
    .map((p) => p.id);
}
