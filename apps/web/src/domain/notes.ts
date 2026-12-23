/** The family's notes and album links (tree-level notes), as the edit form shows and saves them. */
import type { Note, OpBody } from '@ft/core';
import { linkify, safeHref, trimAddress } from '../ui/linkify';
import type { OpCtx } from './ops';

export type NoteAudience = 'members' | 'admins';

export interface NoteInput {
  text: string;
  link: string;
  audience: NoteAudience;
}

/** The old site's import starts every album note with this line; the form leaves it out and an edit drops it. */
const HEADING = /^photo album$/i;

/** A note with one address at its end is a text and a link; any other is all text. */
export function noteInputOf(n: Note): NoteInput {
  const audience: NoteAudience = n.audience === 'admins' ? 'admins' : 'members';
  const pieces = linkify(n.body.trim());
  const last = pieces.at(-1);
  if (last?.kind !== 'link' || pieces.filter((p) => p.kind === 'link').length !== 1) return { text: n.body, link: '', audience };
  const text = pieces.slice(0, -1).map((p) => p.text).join('');
  return { text: text.split('\n').filter((l, i) => i > 0 || !HEADING.test(l.trim())).join('\n').trim(), link: last.text, audience };
}

/** The typed address as a safe one ("drive.google.com/…" gets https://), null when it is none. */
export function cleanLink(typed: string): string | null {
  const s = typed.trim();
  const url = /^https?:\/\//i.test(s) ? s : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(s) ? `https://${s}` : '';
  // It must be a link to the reader too, whole: a space, say, would cut it short.
  const pieces = linkify(url);
  return url && safeHref(url) && pieces.length === 1 && pieces[0]?.kind === 'link' && trimAddress(url) === url ? url : null;
}

/** Null when there is nothing to save, or nothing changes. */
export function saveNoteOp(ctx: OpCtx, input: NoteInput, existing: Note | null): OpBody | null {
  const link = input.link.trim() ? cleanLink(input.link) : '';
  const body = [input.text.trim(), link].filter(Boolean).join('\n');
  if (link === null || body === '') return null;
  if (!existing) {
    const id = (ctx.newId ?? (() => crypto.randomUUID()))();
    return { type: 'entity.put', entity: 'note', value: { id, body, authorUserId: ctx.userId, createdAt: ctx.now, ...(input.audience === 'admins' ? { audience: 'admins' as const } : {}) } };
  }
  const was = noteInputOf(existing);
  const text = was.text === input.text && was.link === input.link ? {} : { body };
  if (was.audience === input.audience) return 'body' in text ? { type: 'entity.patch', entity: 'note', id: existing.id, patch: text } : null;
  return input.audience === 'admins'
    ? { type: 'entity.patch', entity: 'note', id: existing.id, patch: { ...text, audience: 'admins' } }
    : { type: 'entity.patch', entity: 'note', id: existing.id, patch: text, unset: ['audience'] };
}
