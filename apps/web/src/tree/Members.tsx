/**
 * "Members": who has joined this tree and what they may do. The owner and admins change a
 * member's role or remove them; the owner can hand the tree over (domain/members.ts).
 */
import { useId, useState } from 'react';
import type { Id, Member, Op, OpBody, TreeState, UserId } from '@ft/core';
import type { Namer } from '../domain/culture';
import { canManage, givableRoles, handOverOp, memberPersonId, memberRoleOp, membersOf, removeMemberOp, type GivenRole } from '../domain/members';
import { t, type MessageKey } from '../i18n';
import { Avatar } from '../ui/Avatar';
import { Modal } from '../ui/common';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/toast';

interface Props {
  treeId: string;
  treeName: string;
  state: TreeState;
  userId: UserId;
  namer: Namer;
  /** Profile photo by person. */
  photos: ReadonlyMap<Id, Id>;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
  onSelect(personId: Id): void;
  onClose(): void;
}

type Step = 'edit' | 'remove' | 'handOver';

const nameOf = (m: Member) => m.displayName || t('review.someone');
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function Members(props: Props) {
  const { treeId, state, userId, namer, photos, onSelect, onClose } = props;
  const [open, setOpen] = useState<UserId | null>(null);
  const members = membersOf(state);
  // Closed again when someone else changes or removes the member meanwhile.
  const target = open !== null && canManage(state, userId, open) ? members.find((m) => m.userId === open) : undefined;
  if (target) {
    return (
      <Modal title={nameOf(target)} onClose={onClose}>
        <Manage key={target.userId} {...props} member={target} onBack={() => setOpen(null)} />
      </Modal>
    );
  }
  const manages = members.some((m) => canManage(state, userId, m.userId));
  return (
    <Modal title={t('members.title')} onClose={onClose}>
      <p className="muted small">{t(manages ? 'members.introAdmin' : 'members.intro')}</p>
      <ul className="member-list">
        {members.map((m) => {
          const person = memberPersonId(state, m);
          const name = nameOf(m);
          return (
            <li key={m.userId}>
              <Avatar treeId={treeId} mediaId={person ? (photos.get(person) ?? null) : null} name={name} size={44} />
              <span className="member-text">
                <span className="member-name">
                  {name}
                  {m.userId === userId && <span className="muted"> {t('members.you')}</span>}
                </span>
                <span className="muted small">
                  {t(`role.${m.role}` as MessageKey)} · {t('members.joined', { date: fmtDate(m.joinedAt) })}
                </span>
                {person ? (
                  <button type="button" className="link-button align-start person-name" onClick={() => onSelect(person)}>
                    {namer(person) || t('tree.noName')}
                  </button>
                ) : (
                  <span className="muted small">{t('members.notLinked')}</span>
                )}
              </span>
              {canManage(state, userId, m.userId) && (
                <button type="button" className="button button-secondary" aria-label={t('members.changeName', { name })} onClick={() => setOpen(m.userId)}>
                  {t('members.change')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

function Manage({ treeName, state, userId, submit, undo, member, onBack }: Props & { member: Member; onBack(): void }) {
  const id = useId();
  const toast = useToast();
  const name = nameOf(member);
  const [step, setStep] = useState<Step>('edit');
  const [role, setRole] = useState(member.role as GivenRole);
  const mine = state.members[userId]?.role ?? null;

  function send(op: OpBody | null, done: string, undoable: boolean) {
    if (!op) return onBack();
    const sent = submit(op);
    if (!sent) return;
    toast.show(done, undoable ? { ms: 8000, action: { label: t('common.undo'), run: () => undo(sent.opId) && toast.show(t('tree.undone')) } } : { ms: 6000 });
    onBack();
  }

  if (step !== 'edit') {
    const removing = step === 'remove';
    return (
      <div className="stack">
        <h3>{t(removing ? 'members.removeTitle' : 'members.handOverTitle', { name, tree: treeName })}</h3>
        <p>{t(removing ? 'members.removeHelp' : 'members.handOverHelp', { name })}</p>
        <div className="row-end">
          <button type="button" className="button button-secondary" onClick={() => setStep('edit')}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => (removing ? send(removeMemberOp(state, userId, member.userId), t('members.removed', { name }), true) : send(handOverOp(state, userId, member.userId), t('members.handedOver', { name }), false))}
          >
            {t(removing ? 'members.remove' : 'members.handOver')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        send(memberRoleOp(state, userId, member.userId, role), t('members.roleSaved', { name, role: t(`role.${role}` as MessageKey) }), true);
      }}
    >
      <button type="button" className="link-button align-start with-icon" onClick={onBack}>
        <Icon name="back" size={20} />
        {t('members.all')}
      </button>
      <fieldset className="fieldset">
        <legend>{t('members.role', { name })}</legend>
        {givableRoles(mine).map((r) => (
          <label key={r} className="check">
            <input type="radio" name={`${id}-role`} checked={role === r} onChange={() => setRole(r)} />
            <span>
              <strong>{t(`role.${r}` as MessageKey)}</strong> — {t(`role.help.${r}` as MessageKey)}
            </span>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="button" disabled={role === member.role}>
        {t('common.save')}
      </button>
      <hr />
      {mine === 'owner' && (
        <button type="button" className="button button-secondary" onClick={() => setStep('handOver')}>
          {t('members.handOver')}
        </button>
      )}
      <button type="button" className="button button-danger" onClick={() => setStep('remove')}>
        {t('members.remove')}
      </button>
    </form>
  );
}
