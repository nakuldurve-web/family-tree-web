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

/**
 * Google's own preview page of a Drive folder (its pictures as a grid) or file, for a frame;
 * null for anything else. Only drive.google.com, the one site the page's security policy
 * (public/_headers) lets in a frame.
 */
export function embedUrlOf(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.host !== 'drive.google.com') return null;
  const m = /^\/(?:drive|file)(?:\/u\/\d+)?\/(folders|d)\/([\w-]+)(?:\/|$)/.exec(url.pathname);
  if (!m) return null;
  const key = url.searchParams.get('resourcekey');
  if (m[1] === 'folders') return `https://drive.google.com/embeddedfolderview?${new URLSearchParams({ id: m[2] as string, ...(key ? { resourcekey: key } : {}) })}#grid`;
  return `https://drive.google.com/file/d/${m[2]}/preview${key ? `?${new URLSearchParams({ resourcekey: key })}` : ''}`;
}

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
