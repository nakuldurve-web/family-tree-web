/** "Family notes & albums": the tree-level notes (not about one person), with clickable links. */
import type { TreeState } from '@ft/core';
import { t } from '../i18n';
import { Modal } from '../ui/common';
import { NoteList, notesOf } from '../ui/NoteList';

export function TreeNotes({ state, onClose }: { state: TreeState; onClose(): void }) {
  const notes = notesOf(state.notes, null);
  return (
    <Modal title={t('notes.title')} onClose={onClose} wide>
      <div className="stack">
        <p className="muted">{t('notes.intro')}</p>
        {notes.length === 0 ? <p className="muted">{t('notes.none')}</p> : <NoteList notes={notes} />}
      </div>
    </Modal>
  );
}
