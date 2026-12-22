import { useDeferredValue, useId, useMemo, useState } from 'react';
import type { Id, TreeState } from '@ft/core';
import { createSearch, type Kinship, type Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { realPersons } from '../domain/roles';
import { t } from '../i18n';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';

export function PeopleList({
  treeId,
  photos,
  state,
  variant,
  namer,
  kinship,
  viewerPersonId,
  onSelect,
}: {
  treeId: string;
  /** Profile photo (media id) per person, for the row avatars (initials otherwise). */
  photos: ReadonlyMap<Id, Id>;
  state: TreeState;
  variant: string;
  namer: Namer;
  kinship: Kinship;
  viewerPersonId: Id | null;
  onSelect(id: Id): void;
}) {
  const [query, setQuery] = useState('');
  const q = useDeferredValue(query);
  const id = useId();
  const all = useMemo(() => {
    const ids = realPersons(state).map((pid) => ({ pid, name: namer(pid) }));
    const coll = new Intl.Collator(undefined, { sensitivity: 'base' });
    return ids.sort((a, b) => coll.compare(a.name, b.name));
  }, [state, namer]);
  const search = useMemo(() => createSearch(state, variant), [state, variant]);
  const shown = useMemo(() => {
    if (q.trim() === '') return all;
    const hits = new Set(search(q));
    return all.filter((x) => hits.has(x.pid));
  }, [q, all, search]);

  return (
    <div className="content narrow people">
      <div className="field find people-find">
        <label htmlFor={`${id}-q`}>{t('people.search')}</label>
        <span className="find-icon">
          <Icon name="search" size={22} />
        </span>
        <input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('people.searchHelp')} autoComplete="off" />
      </div>
      <p className="muted small" aria-live="polite">
        {t('people.count', { n: shown.length })}
      </p>
      {shown.length === 0 && <p className="muted">{t('people.none')}</p>}
      <ul className="people-list">
        {shown.map(({ pid, name }) => {
          const p = state.persons[pid];
          const term = pid === viewerPersonId ? t('tree.you') : (kinship(pid)?.label ?? '');
          return (
            <li key={pid}>
              <button type="button" className={`person-row person-row-avatar sex-${p?.sex ?? 'unknown'}`} onClick={() => onSelect(pid)}>
                <Avatar treeId={treeId} mediaId={photos.get(pid) ?? null} name={name || '?'} size={40} sex={p?.sex ?? 'unknown'} lazy />
                <span className="person-row-text">
                  <span className="person-row-name person-name">{name || t('tree.noName')}</span>
                  <span className="person-row-meta">{[lifeYears(state, pid), term].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
