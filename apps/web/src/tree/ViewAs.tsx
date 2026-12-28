/**
 * "See the tree as someone else" (owner and admins): the tree tab with another person's
 * words for everyone and only what they may see. Nothing can be changed here. What they
 * alone can see, and their own words for relatives, never reach an admin's device, so they
 * are missing here, and the bar says so.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Id, TreeState } from '@ft/core';
import { createBirthNamer, createCalls, createNamer, type Namer } from '../domain/culture';
import { profilePhotoMap } from '../domain/photos';
import { todayUtc } from '../domain/tidy';
import { viewAs } from '../domain/viewAs';
import { t, type MessageKey } from '../i18n';
import { Modal } from '../ui/common';
import { AlbumStrip } from './AlbumStrip';
import { PeopleList } from './PeopleList';
import { PersonPanel } from './PersonPanel';
import { forgetExplorerPrefs, TreeExplorer } from './TreeExplorer';

const NO_PHOTOS: ReadonlyMap<Id, Id> = new Map();
const noCall = () => '';
const nothing = () => null;

export function ViewAsPicker({ treeId, state, variant, namer, photos, viewerPersonId, onPick, onClose }: { treeId: string; state: TreeState; variant: string; namer: Namer; photos: ReadonlyMap<Id, Id>; viewerPersonId: Id | null; onPick(id: Id): void; onClose(): void }) {
  return (
    <Modal title={t('viewAs.title')} onClose={onClose} wide tall>
      <p className="muted">{t('viewAs.pick')}</p>
      <PeopleList treeId={treeId} photos={photos} state={state} variant={variant} namer={namer} calls={noCall} viewerPersonId={viewerPersonId} onSelect={onPick} />
    </Modal>
  );
}

export function ViewAs({ treeId, state, personId, variant: initialVariant, onClose }: { treeId: string; state: TreeState; personId: Id; variant: string; onClose(): void }) {
  const seen = useMemo(() => viewAs(state, personId, todayUtc()), [state, personId]);
  const [variant, setVariant] = useState(initialVariant);
  const [selected, setSelected] = useState<Id | null>(null);
  const [root, setRoot] = useState<{ personId: Id; seq: number } | null>(null);
  const namer = useMemo(() => createNamer(seen.state, variant), [seen.state, variant]);
  const birthNamer = useMemo(() => createBirthNamer(seen.state, variant), [seen.state, variant]);
  const calls = useMemo(() => createCalls(seen.state, personId, variant, seen.userId), [seen, personId, variant]);
  const photos = useMemo(() => {
    const out = new Map<Id, Id>();
    for (const [pid, m] of profilePhotoMap(seen.state)) if (m.thumb) out.set(pid, m.id);
    return out.size ? out : NO_PHOTOS;
  }, [seen.state]);
  // Their own choices of view stay on their device: this starts as it does for a newcomer, each time.
  const prefsUser = `view-as.${personId}`;
  useEffect(() => () => forgetExplorerPrefs(prefsUser, treeId), [prefsUser, treeId]);
  const name = namer(personId) || t('tree.noName');
  const shown = selected && seen.state.persons[selected] ? selected : null;

  return (
    <div className="tree-page view-as">
      <header className="view-as-bar" role="status">
        <div>
          <strong>{t('viewAs.bar', { name })}</strong>
          <p className="small">
            {t(seen.joined ? 'viewAs.joined' : 'viewAs.notJoined', { role: t(`role.${seen.role}` as MessageKey) })} {t('viewAs.limits')}
          </p>
        </div>
        <button type="button" className="button" onClick={onClose}>
          {t('viewAs.back')}
        </button>
      </header>
      <main className="tree-main">
        <TreeExplorer
          state={seen.state}
          treeId={treeId}
          userId={prefsUser}
          viewerPersonId={personId}
          selectedId={shown}
          namer={namer}
          birthNamer={birthNamer}
          calls={calls}
          variant={variant}
          onVariant={setVariant}
          onSelect={setSelected}
          panelOpen={!!shown}
          rootRequest={root}
          importSeq={0}
          photos={photos}
        />
        <AlbumStrip state={seen.state} />
      </main>
      {shown && (
        <PersonPanel
          key={shown}
          treeId={treeId}
          state={seen.state}
          personId={shown}
          userId={seen.userId}
          role={null}
          viewerPersonId={personId}
          hasPendingClaim={false}
          variant={variant}
          onVariant={setVariant}
          namer={namer}
          submit={nothing}
          undo={nothing}
          readOnly
          onClose={() => setSelected(null)}
          onSelect={setSelected}
          onRootHere={(pid) => {
            setRoot((r) => ({ personId: pid, seq: (r?.seq ?? 0) + 1 }));
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}
