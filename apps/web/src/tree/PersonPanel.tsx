import { Fragment, useId, useMemo, useState } from 'react';
import type { Id, Op, OpBody, Role, Sex, TreeState, UserId } from '@ft/core';
import { computedMiddleOf, createKinship, shownNameOf, type Namer } from '../domain/culture';
import { eventOf, formatDate, lifeYears } from '../domain/dates';
import {
  addChildOp,
  addParentOp,
  addSiblingOp,
  addSpouseOp,
  BuildError,
  birthLinksOf,
  claimOp,
  deletePersonOp,
  editPersonOp,
  personInputOf,
  primaryNameOf,
  singleParentChildren,
  unionsOf,
  variantNameOf,
  type OpCtx,
  type PersonInput,
  type SiblingAge,
} from '../domain/ops';
import { profilePhotoOf } from '../domain/photos';
import { addEmailOp, contactAudienceOf, emailOnCard, emailsOf, mailtoHref, removeAttributeOp } from '../domain/profile';
import { canEditOthers, canPropose, isAdmin } from '../domain/roles';
import { familyOf } from '../domain/siblings';
import { t, type MessageKey } from '../i18n';
import { Field, Modal } from '../ui/common';
import { Avatar } from '../ui/Avatar';
import { NoteList, notesOf } from '../ui/NoteList';
import { useToast } from '../ui/toast';
import { useSession } from '../session';
import { KinTerm } from './KinTerm';
import { PhotoStrip } from './PhotoStrip';
import { emptyPerson, PersonForm } from './PersonForm';
import { Icon } from '../ui/Icon';

export type Relation = 'father' | 'mother' | 'spouse' | 'son' | 'daughter' | 'brother' | 'sister';

const RELATION_SEX: Record<Relation, Sex | null> = { father: 'male', mother: 'female', son: 'male', daughter: 'female', brother: 'male', sister: 'female', spouse: null };
const RELATION_KEY: Record<Relation, MessageKey> = {
  father: 'person.addFather',
  mother: 'person.addMother',
  spouse: 'person.addSpouse',
  son: 'person.addSon',
  daughter: 'person.addDaughter',
  brother: 'person.addBrother',
  sister: 'person.addSister',
};

interface Props {
  treeId: string;
  state: TreeState;
  personId: Id;
  userId: UserId;
  role: Role | null;
  viewerPersonId: Id | null;
  hasPendingClaim: boolean;
  variant: string;
  onVariant(v: string): void;
  namer: Namer;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
  onClose(): void;
  onSelect(id: Id): void;
  onInvite?(personId: Id): void;
  /** "Start the tree from …": the current tree view starts from this person. */
  onRootHere?(personId: Id): void;
  /** "Message the admin" about this person: for members who are not admins. */
  onAskAdmin?(personId: Id): void;
  /** "Change siblings order": for those who may, when there are brothers or sisters. */
  onSiblings?(personId: Id): void;
  /** "See the tree as …" (owner and admins). */
  onViewAs?(personId: Id): void;
  /** Seeing the tree as someone else: nothing can be changed. */
  readOnly?: boolean;
  /** Shown right after "start with yourself". */
  onboarding?: boolean;
}

export function PersonPanel(props: Props) {
  const { state, personId, userId, role, viewerPersonId, variant, namer, submit, undo, onClose } = props;
  const toast = useToast();
  const { me } = useSession();
  const [form, setForm] = useState<{ kind: 'edit' } | { kind: 'add'; relation: Relation } | null>(null);
  const p = state.persons[personId];
  const kinship = useMemo(() => createKinship(state, viewerPersonId, variant, userId), [state, viewerPersonId, variant, userId]);

  const mayOrder = props.onSiblings !== undefined;
  const hasSiblings = useMemo(() => mayOrder && familyOf(state, personId) !== null, [mayOrder, state, personId]);

  if (!p || p.deletedAt !== undefined) return null;
  const name = p.placeholder ? (p.sex === 'male' ? t('tree.unknownFather') : p.sex === 'female' ? t('tree.unknownMother') : t('tree.unknownParent')) : namer(personId) || t('tree.noName');
  const isSelf = personId === viewerPersonId;
  const readOnly = props.readOnly === true;
  const editable = canPropose(role) || (isSelf && !readOnly);
  const structural = canPropose(role);
  const term = !isSelf ? kinship(personId) : null;
  const birth = eventOf(state, personId, 'birth');
  const death = eventOf(state, personId, 'death');
  const primary = primaryNameOf(state, personId);
  const shownId = shownNameOf(state, personId, variant);
  const nickname = primary?.parts.filter((x) => x.type === 'nickname').map((x) => x.value).join(' ');
  const variantName = primary ? variantNameOf(state, personId, primary.id) : undefined;
  const parents = birthLinksOf(state, personId).map((l) => state.persons[l.parentId]);
  const hasFather = parents.some((x) => x && !x.placeholder && x.sex === 'male');
  const hasMother = parents.some((x) => x && !x.placeholder && x.sex === 'female');
  const fullParents = parents.filter((x) => x && !x.placeholder).length >= 2;
  const profile = profilePhotoOf(state, personId);
  const notes = notesOf(state.notes, personId);
  const emails = emailsOf(state, personId);
  // On their own card, the signed-in person may add the address they sign in with, or take it off.
  const myEmail = isSelf && me && !readOnly ? me.user.email : null;
  const myEmailOnCard = myEmail !== null ? emailOnCard(state, personId, myEmail) : null;
  const contactAudience = myEmail !== null ? contactAudienceOf(state, personId) : null;
  // Birth, married and other names besides the one shown (and its other-script copy).
  const otherNames = Object.values(state.names)
    .filter((n) => n.deletedAt === undefined && n.personId === personId && n.id !== primary?.id && n.id !== variantName?.id && n.variantOf === undefined)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const livesIn = [
    ...new Set(
      Object.values(state.events)
        .filter((e) => e.deletedAt === undefined && e.personId === personId && e.type === 'residence' && e.placeId !== undefined)
        .map((e) => state.places[e.placeId as string]?.name)
        .filter((x): x is string => !!x),
    ),
  ];

  const ctx = (): OpCtx => ({ state, userId, now: Date.now() });

  function run(build: () => { op: OpBody | null; personId?: Id } | null): boolean {
    try {
      const r = build();
      if (!r || !r.op) {
        setForm(null);
        return true;
      }
      const op = submit(r.op);
      if (op) setForm(null);
      return !!op;
    } catch (err) {
      toast.show(err instanceof BuildError ? err.message : err instanceof Error ? err.message : String(err), { kind: 'error' });
      return false;
    }
  }

  function remove() {
    if (!window.confirm(t('person.deleteConfirm', { name }))) return;
    const op = submit(deletePersonOp(personId));
    if (!op) return;
    onClose();
    toast.show(t('person.deleted', { name }), { action: { label: t('common.undo'), run: () => undo(op.opId) && toast.show(t('tree.undone')) } });
  }

  function claim() {
    if (!role) return;
    const op = submit(claimOp(ctx(), personId, role));
    if (op) toast.show(isAdmin(role) ? t('person.claimed') : t('person.claimSent'));
  }

  function changeEmail(body: OpBody | null, done: MessageKey) {
    const op = body && submit(body);
    if (op) toast.show(t(done), { action: { label: t('common.undo'), run: () => undo(op.opId) && toast.show(t('tree.undone')) } });
  }

  const relations: Relation[] = [
    ...(!hasFather && !fullParents ? (['father'] as Relation[]) : []),
    ...(!hasMother && !fullParents ? (['mother'] as Relation[]) : []),
    'spouse',
    'son',
    'daughter',
    'brother',
    'sister',
  ];

  const addSection = structural ? (
    <section>
      <h3>{t('person.add')}</h3>
      <div className="add-grid">
        {relations.map((r) => (
          <button key={r} type="button" className="chip" onClick={() => setForm({ kind: 'add', relation: r })}>
            + {t(RELATION_KEY[r])}
          </button>
        ))}
      </div>
    </section>
  ) : null;

  return (
    <aside className="panel" aria-label={name}>
      <header className="panel-header">
        {!p.placeholder && <Avatar treeId={props.treeId} mediaId={profile?.thumb ? profile.id : null} name={name} size={56} sex={p.sex} className="panel-avatar" />}
        <div className="panel-title">
          <h2 className={p.placeholder ? 'muted' : 'person-name'}>{name}</h2>
          <p className="muted small">{lifeYears(state, personId)}</p>
        </div>
        <button type="button" className="icon-button" aria-label={t('person.close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="panel-body">
        {props.onboarding && (
          <div className="banner">
            <strong>{t('onboard.next')}</strong>
            <p className="small">{t('onboard.nextHelp')}</p>
          </div>
        )}
        {props.onboarding && addSection}

        {p.placeholder ? (
          <p className="muted">{t('person.placeholder')}</p>
        ) : isSelf ? null : (
          <KinTerm state={state} userId={userId} role={role} personId={personId} name={name} term={viewerPersonId ? term : undefined} variant={variant} onVariant={props.onVariant} submit={submit} undo={undo} readOnly={readOnly} />
        )}

        {!p.placeholder && (
          <dl className="facts">
            {birth?.date && (
              <>
                <dt>{t('person.born')}</dt>
                <dd>{formatDate(birth.date)}</dd>
              </>
            )}
            {death?.date && (
              <>
                <dt>{t('person.died')}</dt>
                <dd>{formatDate(death.date)}</dd>
              </>
            )}
            {nickname && (
              <>
                <dt>{t('person.nickname')}</dt>
                <dd>{nickname}</dd>
              </>
            )}
            {variantName && (
              <>
                <dt>{t('person.alsoWritten')}</dt>
                <dd>{variantName.parts.map((x) => x.value).join(' ')}</dd>
              </>
            )}
            {otherNames.map((n) => (
              <Fragment key={n.id}>
                <dt>{n.kind === 'birth' && p.sex === 'female' ? t('form.maiden') : t(`name.kind.${n.kind}` as MessageKey)}</dt>
                <dd>{n.parts.map((x) => x.value).join(' ')}</dd>
              </Fragment>
            ))}
            {livesIn.length > 0 && (
              <>
                <dt>{t('person.livesIn')}</dt>
                <dd>{livesIn.join(', ')}</dd>
              </>
            )}
            {emails.map((a) => {
              const href = mailtoHref(a.value);
              return (
                <Fragment key={a.id}>
                  <dt>{t('person.email')}</dt>
                  <dd className="email-value">
                    {href ? <a href={href}>{a.value}</a> : a.value}
                    {a.id === myEmailOnCard?.id && (
                      <button type="button" className="link-button" aria-label={t('person.emailRemoveLabel')} onClick={() => changeEmail(removeAttributeOp(a.id), 'person.emailRemoved')}>
                        {t('person.emailRemove')}
                      </button>
                    )}
                  </dd>
                </Fragment>
              );
            })}
          </dl>
        )}

        {!p.placeholder && myEmail !== null && contactAudience !== null && (
          <div className="own-offer">
            {!myEmailOnCard && (
              <button type="button" className="chip" onClick={() => changeEmail(addEmailOp(ctx(), personId, myEmail), 'person.emailAdded')}>
                {t('person.emailAdd')}
              </button>
            )}
            <p className="muted small">
              {!myEmailOnCard && `${t('person.emailAdds', { email: myEmail })} `}
              {t(`person.emailWho.${contactAudience}` as MessageKey)}
            </p>
          </div>
        )}

        {!p.placeholder && (
          <PhotoStrip
            treeId={props.treeId}
            state={state}
            personId={personId}
            name={name}
            userId={readOnly ? '' : userId}
            role={role}
            viewerPersonId={readOnly ? null : viewerPersonId}
            hasGooglePhoto={me?.hasGooglePhoto === true}
            submit={submit}
            undo={undo}
          />
        )}

        {notes.length > 0 && (
          <section className="notes">
            <h3>{t('notes.person')}</h3>
            <NoteList notes={notes} />
          </section>
        )}

        {!p.placeholder && p.claimedBy && p.claimedBy !== userId && <p className="muted small">{t('person.claimedBy')}</p>}
        {!p.placeholder && !viewerPersonId && !props.hasPendingClaim && !p.claimedBy && role && (
          <button type="button" className="button button-secondary" onClick={claim}>
            {t('person.thisIsMe')}
          </button>
        )}

        {role === 'contributor' && <p className="muted small">{t('person.contributorNote')}</p>}
        {role === 'viewer' && !isSelf && <p className="muted small">{t('person.viewerNote')}</p>}

        {!props.onboarding && addSection}

        <div className="panel-actions">
          {props.onRootHere && !p.placeholder && (
            <button type="button" className="button button-secondary" onClick={() => props.onRootHere?.(personId)}>
              {t('tree.rootHere', { name: namer(personId) || name })}
            </button>
          )}
          {hasSiblings && (
            <button type="button" className="button button-secondary" onClick={() => props.onSiblings?.(personId)}>
              {t('treeMenu.siblings')}
            </button>
          )}
          {editable && (
            <button type="button" className="button button-secondary" onClick={() => setForm({ kind: 'edit' })}>
              {p.placeholder ? t('person.fillIn') : t('person.edit')}
            </button>
          )}
          {props.onAskAdmin && !isAdmin(role) && (
            <button type="button" className="button button-secondary" onClick={() => props.onAskAdmin?.(personId)}>
              {t('ask.title')}
            </button>
          )}
          {props.onViewAs && !p.placeholder && !isSelf && (
            <button type="button" className="button button-secondary" onClick={() => props.onViewAs?.(personId)}>
              {t('viewAs.button', { name: namer(personId) || name })}
            </button>
          )}
          {props.onInvite && isAdmin(role) && !p.placeholder && !p.claimedBy && (
            <button type="button" className="button button-secondary" onClick={() => props.onInvite?.(personId)}>
              {t('person.invite', { name: namer(personId) || name })}
            </button>
          )}
          {structural && !isSelf && (canEditOthers(role) || role === 'contributor') && (
            <button type="button" className="button button-danger" onClick={remove}>
              {t('person.delete')}
            </button>
          )}
        </div>
      </div>

      {form?.kind === 'edit' && (
        <Modal title={t('form.titleEdit', { name })} onClose={() => setForm(null)}>
          <PersonForm
            initial={p.placeholder ? { ...emptyPerson(p.sex, 'unknown'), surname: '' } : personInputOf(state, personId, shownId)}
            married={unionsOf(state, personId).some((u) => u.union.kind !== 'engagement')}
            autoMiddle={p.placeholder ? '' : computedMiddleOf(state, personId, variant, shownId)}
            onCancel={() => setForm(null)}
            onSubmit={(input) => run(() => ({ op: editPersonOp(ctx(), personId, input) }))}
          />
        </Modal>
      )}
      {form?.kind === 'add' && (
        <AddRelativeDialog
          relation={form.relation}
          state={state}
          personId={personId}
          name={name}
          namer={namer}
          onCancel={() => setForm(null)}
          onSubmit={(input, extra) =>
            run(() => {
              const c = ctx();
              switch (form.relation) {
                case 'father':
                case 'mother':
                  return addParentOp(c, personId, input);
                case 'son':
                case 'daughter':
                  return addChildOp(c, personId, input, extra.otherParentId ?? null);
                case 'spouse':
                  return addSpouseOp(c, personId, input, extra.alsoParentOf ?? []);
                case 'brother':
                case 'sister':
                  return addSiblingOp(c, personId, input, extra.age ?? 'unknown');
              }
            })
          }
        />
      )}
    </aside>
  );
}

interface Extra {
  otherParentId?: Id | null;
  alsoParentOf?: Id[];
  age?: SiblingAge;
}

function AddRelativeDialog({
  relation,
  state,
  personId,
  name,
  namer,
  onCancel,
  onSubmit,
}: {
  relation: Relation;
  state: TreeState;
  personId: Id;
  name: string;
  namer: Namer;
  onCancel(): void;
  onSubmit(input: PersonInput, extra: Extra): void;
}) {
  const id = useId();
  const subject = state.persons[personId];
  const spouses = unionsOf(state, personId).filter((u) => u.union.kind !== 'engagement');
  const singles = relation === 'spouse' ? singleParentChildren(state, personId) : [];
  const [otherParent, setOtherParent] = useState<string>(spouses[0]?.partnerId ?? '');
  const [alsoParentOf, setAlsoParentOf] = useState<Id[]>(singles);
  const [age, setAge] = useState<SiblingAge>('unknown');

  const fixedSex = RELATION_SEX[relation];
  const sex: Sex = fixedSex ?? (subject?.sex === 'male' ? 'female' : subject?.sex === 'female' ? 'male' : 'unknown');
  const surname = primaryNameOf(state, personId)?.parts.find((x) => x.type === 'surname')?.value ?? '';
  const prefill = relation === 'spouse' && subject?.sex === 'female' ? '' : surname;
  const living = relation === 'father' || relation === 'mother' ? 'unknown' : 'living';
  const initial: PersonInput = { ...emptyPerson(sex, living), surname: prefill };
  const relWord = t(RELATION_KEY[relation]).toLowerCase();

  const extras = (
    <>
      {(relation === 'brother' || relation === 'sister') && (
        <fieldset className="fieldset">
          <legend>{t('form.siblingAge', { name })}</legend>
          <div className="segmented" role="radiogroup">
            {(['elder', 'younger', 'unknown'] as SiblingAge[]).map((a) => (
              <label key={a} className={age === a ? 'seg seg-on' : 'seg'}>
                <input type="radio" name={`${id}-age`} checked={age === a} onChange={() => setAge(a)} />
                {t(`form.age.${a}` as MessageKey)}
              </label>
            ))}
          </div>
          <p className="help">{t('form.siblingAgeHelp')}</p>
        </fieldset>
      )}
      {(relation === 'son' || relation === 'daughter') && spouses.length > 0 && (
        <Field label={t('form.otherParent')} htmlFor={`${id}-op`}>
          <select id={`${id}-op`} value={otherParent} onChange={(e) => setOtherParent(e.target.value)}>
            {spouses.map((s) => (
              <option key={s.partnerId} value={s.partnerId}>
                {namer(s.partnerId) || t('tree.noName')}
              </option>
            ))}
            <option value="">{t('form.otherParentNone')}</option>
          </select>
        </Field>
      )}
      {relation === 'spouse' && singles.length > 0 && (
        <fieldset className="fieldset">
          <legend>{t('form.alsoParent')}</legend>
          {singles.map((c) => (
            <label key={c} className="check">
              <input
                type="checkbox"
                checked={alsoParentOf.includes(c)}
                onChange={(e) => setAlsoParentOf((xs) => (e.target.checked ? [...xs, c] : xs.filter((x) => x !== c)))}
              />
              {namer(c) || t('tree.noName')}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );

  return (
    <Modal title={t('form.titleAdd', { relation: relWord, name })} onClose={onCancel}>
      <PersonForm
        initial={initial}
        lockSex={fixedSex !== null}
        married={relation === 'spouse' || relation === 'mother'}
        extras={extras}
        onCancel={onCancel}
        onSubmit={(input) => onSubmit(input, { otherParentId: otherParent || null, alsoParentOf, age })}
      />
    </Modal>
  );
}
