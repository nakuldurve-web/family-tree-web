/**
 * "Family notes & albums": the tree-level notes (not about one person), with clickable
 * links. Those who may edit the tree add, change and remove them here, and choose whether
 * everyone in the tree sees one or only the owner and admins.
 */
import { useId, useState, type FormEvent } from 'react';
import type { Note, Op, OpBody, Role, TreeState, UserId } from '@ft/core';
import { cleanLink, noteInputOf, saveNoteOp, type NoteAudience, type NoteInput } from '../domain/notes';
import { canEditOthers, isAdmin } from '../domain/roles';
import { t } from '../i18n';
import { Field, Modal } from '../ui/common';
import { NoteList, notesOf } from '../ui/NoteList';
import { useToast } from '../ui/toast';

/** As the server takes them (FreeTextSchema). */
const MAX_NOTE_TEXT = 4000;

interface Props {
  state: TreeState;
  userId: UserId;
  role: Role | null;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
  onClose(): void;
}

export function TreeNotes({ state, userId, role, submit, undo, onClose }: Props) {
  const toast = useToast();
  const [editing, setEditing] = useState<{ note: Note | null } | null>(null);
  const notes = notesOf(state.notes, null);
  const mayEdit = canEditOthers(role);

  function send(body: OpBody | null, done: string) {
    if (body) {
      const op = submit(body);
      if (!op) return;
      toast.show(done, { action: { label: t('common.undo'), run: () => undo(op.opId) && toast.show(t('tree.undone')) } });
    }
    setEditing(null);
  }

  if (editing) {
    return (
      <Modal title={t(editing.note ? 'notes.editTitle' : 'notes.addTitle')} onClose={() => setEditing(null)} wide>
        <NoteForm
          initial={editing.note ? noteInputOf(editing.note) : { text: '', link: '', audience: 'members' }}
          canHide={isAdmin(role)}
          onCancel={() => setEditing(null)}
          onSave={(input) => send(saveNoteOp({ state, userId, now: Date.now() }, input, editing.note), t('notes.saved'))}
        />
      </Modal>
    );
  }
  return (
    <Modal title={t('notes.title')} onClose={onClose} wide>
      <div className="stack">
        <p className="muted">{t('notes.intro')}</p>
        {mayEdit && (
          <button type="button" className="button align-start" onClick={() => setEditing({ note: null })}>
            {t('notes.add')}
          </button>
        )}
        {notes.length === 0 ? (
          <p className="muted">{t('notes.none')}</p>
        ) : (
          <NoteList
            notes={notes}
            {...(mayEdit
              ? {
                  actions: (n: Note) => (
                    <>
                      {n.audience === 'admins' && <span className="muted small">{t('notes.adminsOnly')}</span>}
                      <button type="button" className="link-button" onClick={() => setEditing({ note: n })}>
                        {t('notes.edit')}
                      </button>
                      <button type="button" className="link-button" onClick={() => send({ type: 'entity.delete', entity: 'note', id: n.id }, t('notes.removed'))}>
                        {t('notes.remove')}
                      </button>
                    </>
                  ),
                }
              : {})}
          />
        )}
      </div>
    </Modal>
  );
}

function NoteForm({ initial, canHide, onSave, onCancel }: { initial: NoteInput; canHide: boolean; onSave(input: NoteInput): void; onCancel(): void }) {
  const id = useId();
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  function save(e: FormEvent) {
    e.preventDefault();
    if (v.link.trim() && !cleanLink(v.link)) return setError(t('notes.badLink'));
    if (!v.text.trim() && !v.link.trim()) return setError(t('notes.empty'));
    onSave(v);
  }
  return (
    <form className="stack" onSubmit={save} noValidate>
      <Field label={t('notes.text')} help={t('notes.textHelp')} htmlFor={`${id}-t`}>
        <textarea id={`${id}-t`} rows={3} value={v.text} maxLength={MAX_NOTE_TEXT} onChange={(e) => setV({ ...v, text: e.target.value })} autoFocus />
      </Field>
      <Field label={t('notes.link')} help={t('notes.linkHelp')} error={error} htmlFor={`${id}-l`}>
        <input
          id={`${id}-l`}
          type="url"
          inputMode="url"
          value={v.link}
          maxLength={2000}
          autoComplete="off"
          onChange={(e) => {
            setError(null);
            setV({ ...v, link: e.target.value });
          }}
        />
      </Field>
      {canHide && (
        <fieldset className="fieldset">
          <legend>{t('notes.who')}</legend>
          {(['members', 'admins'] as NoteAudience[]).map((a) => (
            <label key={a} className="check">
              <input type="radio" name={`${id}-who`} checked={v.audience === a} onChange={() => setV({ ...v, audience: a })} />
              {t(a === 'members' ? 'notes.who.members' : 'notes.who.admins')}
            </label>
          ))}
        </fieldset>
      )}
      <div className="row-end">
        <button type="button" className="button button-secondary" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="button">
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
