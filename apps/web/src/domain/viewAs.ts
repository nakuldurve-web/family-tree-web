/** The tree as another person in it sees it, worked out on this device from what the admin may see. */
import type { GregorianDay } from '@ft/dates';
import { projectState, type Id, type Role, type TreeState, type UserId } from '@ft/core';
import { memberPersonId } from './members';

const STAND_IN: UserId = 'view-as';

export interface ViewedAs {
  state: TreeState;
  userId: UserId;
  /** What they may do in the tree; a viewer when they have not joined. */
  role: Role;
  joined: boolean;
}

export function viewAs(state: TreeState, personId: Id, today: GregorianDay): ViewedAs {
  const p = state.persons[personId];
  const member = Object.values(state.members).find((m) => m.removedAt === undefined && (m.userId === p?.claimedBy || memberPersonId(state, m) === personId));
  if (member) return { state: projectState(state, member.userId, today), userId: member.userId, role: member.role, joined: true };
  const guess: TreeState = {
    ...state,
    members: { ...state.members, [STAND_IN]: { userId: STAND_IN, role: 'viewer', joinedAt: 0, personId } },
    persons: p ? { ...state.persons, [personId]: { ...p, claimedBy: STAND_IN } } : state.persons,
  };
  return { state: projectState(guess, STAND_IN, today), userId: STAND_IN, role: 'viewer', joined: false };
}
