/**
 * "Change siblings order" (owner and admins): pick a family of any generation, or start from
 * one person's, and move its children earlier or later. Saved as one change that can be undone.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id, Op, OpBody, TreeState } from '@ft/core';
import type { Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { siblingFamilies, siblingOrderOp, type SiblingFamily } from '../domain/siblings';
import { t } from '../i18n';
import { Avatar } from '../ui/Avatar';
import { Modal } from '../ui/common';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/toast';

interface Props {
  treeId: string;
  state: TreeState;
  namer: Namer;
  /** Profile photo by person. */
  photos: ReadonlyMap<Id, Id>;
  /** Start with this person's brothers and sisters instead of the list of families. */
  personId?: Id;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
  onClose(): void;
}

export function SiblingOrder(props: Props) {
  const { state, namer, personId, onClose } = props;
  const families = useMemo(() => siblingFamilies(state), [state]);
  const [key, setKey] = useState<string | null>(() => families.find((f) => personId !== undefined && f.childIds.includes(personId))?.key ?? null);
  const family = families.find((f) => f.key === key);
  const nameOf = (id: Id) => namer(id) || (state.persons[id]?.placeholder ? t('tree.unknownParent') : t('tree.noName'));
  const parentsOf = (f: SiblingFamily) => {
    const known = f.parentIds.filter((p) => !state.persons[p]?.placeholder).sort((a, b) => Number(state.persons[a]?.sex === 'female') - Number(state.persons[b]?.sex === 'female'));
    return known.length ? t('siblings.childrenOf', { names: known.map(nameOf).join(' & ') }) : t('siblings.noParents');
  };

  if (family) {
    return (
      <Modal title={t('siblings.title')} onClose={onClose}>
        <Arrange key={family.key} {...props} family={family} heading={parentsOf(family)} nameOf={nameOf} {...(personId === undefined ? { onBack: () => setKey(null) } : {})} />
      </Modal>
    );
  }
  const generations = [...new Set(families.map((f) => f.generation))];
  return (
    <Modal title={t('siblings.title')} onClose={onClose}>
      <p className="muted small">{t(families.length ? 'siblings.pick' : 'siblings.none')}</p>
      {generations.map((g) => (
        <section key={g} className="sibling-generation">
          <h3>{t('siblings.generation', { n: g })}</h3>
          <div className="menu-list">
            {families
              .filter((f) => f.generation === g)
              .map((f) => (
                <button key={f.key} type="button" className="menu-item" onClick={() => setKey(f.key)}>
                  <span className="sibling-family">
                    <span>{parentsOf(f)}</span>
                    <span className="muted small person-name">{f.childIds.map(nameOf).join(', ')}</span>
                  </span>
                  <Icon name="chevron" />
                </button>
              ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}

function Arrange({ treeId, state, photos, submit, undo, onClose, family, heading, nameOf, onBack }: Props & { family: SiblingFamily; heading: string; nameOf(id: Id): string; onBack?: () => void }) {
  const toast = useToast();
  const [order, setOrder] = useState<Id[]>(family.childIds);
  const [said, setSaid] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const focus = useRef<{ id: Id; by: -1 | 1 } | null>(null);
  // Someone else may add or remove a child meanwhile: the arrangement so far is kept.
  const shown = [...order.filter((id) => family.childIds.includes(id)), ...family.childIds.filter((id) => !order.includes(id))];

  // Moving a row takes the focus away from its button: give it back (to the other one at either end).
  useEffect(() => {
    const f = focus.current;
    focus.current = null;
    if (!f) return;
    const row = [...(list.current?.children ?? [])].find((el) => (el as HTMLElement).dataset.id === f.id);
    const buttons = [...(row?.querySelectorAll('button') ?? [])];
    const [same, other] = f.by < 0 ? buttons : [...buttons].reverse();
    (same?.disabled ? other : same)?.focus();
  }, [order]);

  function move(id: Id, by: -1 | 1) {
    const from = shown.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= shown.length) return;
    const next = [...shown];
    next.splice(from, 1);
    next.splice(to, 0, id);
    focus.current = { id, by };
    setOrder(next);
    setSaid(t('siblings.moved', { name: nameOf(id), n: to + 1, of: next.length }));
  }

  function save() {
    const op = siblingOrderOp(state, family, shown);
    if (op) {
      const sent = submit(op);
      if (!sent) return;
      toast.show(t('siblings.saved'), { ms: 8000, action: { label: t('common.undo'), run: () => undo(sent.opId) && toast.show(t('tree.undone')) } });
    }
    onClose();
  }

  return (
    <>
      <h3>{heading}</h3>
      <p className="muted small">{t('siblings.help')}</p>
      <ol className="sibling-list" ref={list}>
        {shown.map((id, i) => {
          const name = nameOf(id);
          return (
            <li key={id} data-id={id}>
              <span className="sibling-place" aria-hidden="true">
                {i + 1}
              </span>
              <Avatar treeId={treeId} mediaId={photos.get(id) ?? null} name={name} size={40} sex={state.persons[id]?.sex ?? 'unknown'} />
              <span className="sibling-name">
                <span className="person-name">{name}</span>
                <span className="muted small">{lifeYears(state, id)}</span>
              </span>
              <button type="button" className="icon-button" disabled={i === 0} aria-label={t('siblings.earlier', { name })} onClick={() => move(id, -1)}>
                <Icon name="chevron" className="icon-up" />
              </button>
              <button type="button" className="icon-button" disabled={i === shown.length - 1} aria-label={t('siblings.later', { name })} onClick={() => move(id, 1)}>
                <Icon name="chevron" className="icon-down" />
              </button>
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status">
        {said}
      </p>
      <p className="muted small">{t('siblings.words')}</p>
      <div className="row-end">
        <button type="button" className="button" onClick={save}>
          {t('common.save')}
        </button>
        <button type="button" className="button button-secondary" onClick={onBack ?? onClose}>
          {t(onBack ? 'common.back' : 'common.cancel')}
        </button>
      </div>
    </>
  );
}
