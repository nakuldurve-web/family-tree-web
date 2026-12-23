/** Notes as read-only text with clickable web links (person panel, family notes). */
import type { ReactNode } from 'react';
import type { Note } from '@ft/core';
import { Linkified } from './linkify';

export function NoteList({ notes, actions }: { notes: Note[]; actions?(n: Note): ReactNode }) {
  return (
    <ul className="note-list">
      {notes.map((n) => (
        <li key={n.id} className="note">
          <p className="note-body">
            <Linkified text={n.body} />
          </p>
          {actions && <div className="note-actions">{actions(n)}</div>}
        </li>
      ))}
    </ul>
  );
}

/** Live notes, oldest first; `personId` null for the tree-level ones. */
export function notesOf(notes: Record<string, Note>, personId: string | null): Note[] {
  return Object.values(notes)
    .filter((n) => n.deletedAt === undefined && (personId === null ? n.personId === undefined : n.personId === personId))
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

