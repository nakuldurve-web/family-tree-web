import { describe, expect, it } from 'vitest';
import { applyOp, authorize, emptyTree, validateState, type OpBody, type Role, type TreeState } from '@ft/core';
import { canManage, givableRoles, handOverOp, memberPersonId, memberRoleOp, membersOf, removeMemberOp, sameName } from '../src/domain/members';

const NOW = Date.UTC(2026, 11, 1);
const TODAY = { year: 2026, month: 12, day: 1 };
const ROLES: Role[] = ['admin', 'editor', 'contributor', 'viewer'];

function tree(): TreeState {
  let s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, 'owner', NOW, 'Asha');
  for (const role of ROLES) for (const n of [1, 2]) s = applyOp(s, { type: 'member.put', member: { userId: `${role}${n}`, role, joinedAt: NOW, displayName: `${role} ${3 - n}` } }, { actor: 'owner', now: NOW }).state;
  return s;
}
const run = (s: TreeState, actor: string, op: OpBody): TreeState => {
  expect(authorize(s, actor, op, TODAY)).toMatchObject({ kind: 'allow' });
  const next = applyOp(s, op, { actor, now: NOW + 1 }).state;
  expect(validateState(next)).toEqual([]);
  return next;
};

describe('members', () => {
  it('lists current members, owner first, then by role and name', () => {
    const s = run(tree(), 'owner', removeMemberOp(tree(), 'owner', 'viewer1')!);
    expect(membersOf(s).map((m) => m.userId)).toEqual(['owner', 'admin2', 'admin1', 'editor2', 'editor1', 'contributor2', 'contributor1', 'viewer2']);
  });

  it('the owner manages everyone else, admins everyone below admin, others nobody', () => {
    const s = tree();
    const all = Object.keys(s.members);
    const managed = (me: string) => all.filter((x) => canManage(s, me, x));
    expect(managed('owner')).toEqual(all.filter((x) => x !== 'owner'));
    expect(managed('admin1')).toEqual(all.filter((x) => !/owner|admin/.test(x)));
    for (const me of ['editor1', 'contributor1', 'viewer1', 'stranger']) expect(managed(me)).toEqual([]);
    expect(givableRoles('admin')).not.toContain('admin');
    expect(memberRoleOp(s, 'admin1', 'viewer1', 'admin')).toBeNull();
    expect(memberRoleOp(s, 'admin1', 'admin2', 'viewer')).toBeNull();
    expect(removeMemberOp(s, 'admin1', 'owner')).toBeNull();
    expect(handOverOp(s, 'admin1', 'viewer1')).toBeNull();
  });

  it('changes a role; nothing to do for the same one or a removed member', () => {
    let s = tree();
    expect(memberRoleOp(s, 'admin1', 'viewer1', 'viewer')).toBeNull();
    s = run(s, 'admin1', memberRoleOp(s, 'admin1', 'viewer1', 'editor')!);
    expect(s.members.viewer1?.role).toBe('editor');
    s = run(s, 'admin1', removeMemberOp(s, 'admin1', 'viewer1')!);
    expect(memberRoleOp(s, 'admin1', 'viewer1', 'viewer')).toBeNull();
    expect(removeMemberOp(s, 'owner', 'viewer1')).toBeNull();
    expect(handOverOp(s, 'owner', 'viewer1')).toBeNull();
  });

  it('hands the tree over: one owner before and after', () => {
    let s = tree();
    s = run(s, 'owner', handOverOp(s, 'owner', 'viewer2')!);
    expect(membersOf(s).filter((m) => m.role === 'owner').map((m) => m.userId)).toEqual(['viewer2']);
    expect(s.members.owner?.role).toBe('admin');
    expect(handOverOp(s, 'owner', 'admin1')).toBeNull();
  });

  it('a typed name matches whatever the capitals and spaces', () => {
    expect(sameName(' kulkarni  Family ', 'Kulkarni family')).toBe(true);
    expect(sameName('कुलकर्णी', 'कुलकर्णी')).toBe(true);
    expect(sameName('Kulkarni', 'Kulkarni family')).toBe(false);
    expect(sameName('  ', ' ')).toBe(false);
  });

  it('links a member to their person only while that person is in the tree', () => {
    const s = structuredClone(tree());
    s.members.owner!.personId = 'p';
    expect(memberPersonId(s, s.members.owner!)).toBeNull();
    s.persons.p = { id: 'p', sex: 'female', living: 'living', createdBy: 'owner', createdAt: NOW };
    expect(memberPersonId(s, s.members.owner!)).toBe('p');
    s.persons.p.deletedAt = NOW;
    expect(memberPersonId(s, s.members.owner!)).toBeNull();
  });
});
