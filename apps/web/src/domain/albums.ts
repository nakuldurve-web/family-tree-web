/** Shared albums and folders: the tree-level notes that hold a Google Drive or Google Photos link. */
import type { Id, TreeState } from '@ft/core';
import { notesOf } from '../ui/NoteList';
import { linkify } from '../ui/linkify';

export interface Album {
  key: string;
  noteId: Id;
  /** The note's own words, or '' when it has only the address. */
  title: string;
  href: string;
}

const HOSTS = new Set(['drive.google.com', 'docs.google.com', 'photos.google.com', 'photos.app.goo.gl']);

/** The first line the old site's import puts on every album note. */
const HEADING = /^photo album$/i;

/** Every such link of the family's notes, by title (the notes of one import have no order of their own). */
export function albumsOf(state: TreeState): Album[] {
  const out: Album[] = [];
  for (const n of notesOf(state.notes, null)) {
    const pieces = linkify(n.body);
    const title = pieces
      .map((p) => (p.kind === 'text' ? p.text : ' '))
      .join('')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !HEADING.test(l))
      .join(' · ');
    pieces.forEach((p, i) => {
      if (p.kind === 'link' && HOSTS.has(new URL(p.href).hostname)) out.push({ key: `${n.id}:${i}`, noteId: n.id, title, href: p.href });
    });
  }
  const coll = new Intl.Collator(undefined, { numeric: true });
  return out.sort((a, b) => Number(!a.title) - Number(!b.title) || coll.compare(a.title, b.title) || (a.key < b.key ? -1 : 1));
}
