import type { Id, Member, Person, Role, TreeState, UserId } from './model';
import { getOwn, isActive, valuesOf } from './internal/collections';

/** The person, or undefined when missing or soft-deleted. */
export function getPerson(state: TreeState, id: Id): Person | undefined {
  const p = getOwn(state.persons, id);
  return isActive(p) ? p : undefined;
}

/** The active member record of a user (removed members count as non-members). */
export function activeMember(state: TreeState, userId: UserId): Member | undefined {
  const m = getOwn(state.members, userId);
  return m && m.removedAt === undefined ? m : undefined;
}

export function roleOf(state: TreeState, userId: UserId): Role | null {
  return activeMember(state, userId)?.role ?? null;
}

/** The active member who has claimed `personId`, if any. */
export function memberForPerson(state: TreeState, personId: Id): Member | undefined {
  const p = getOwn(state.persons, personId);
  if (p?.claimedBy !== undefined) {
    const m = activeMember(state, p.claimedBy);
    if (m && m.personId === personId) return m;
  }
  return valuesOf(state.members).find((m) => m?.personId === personId && m.removedAt === undefined && p?.claimedBy === m.userId);
}
