/**
 * What the signed-in person can bring from their own account into a tree: their
 * name (to start the "add yourself" form), and their email address as a contact
 * detail on their own card. Always their choice, and ordinary ops: it can be
 * undone or removed like anything else, and a name already in the tree is never
 * changed.
 */
import { DEFAULT_DISPLAY_NAME } from '@ft/api-contract';
import { audienceFor, type Attribute, type Audience, type Id, type OpBody, type TreeState } from '@ft/core';
import { splitFullName } from '@ft/names';
import type { OpCtx } from './ops';

export const EMAIL_KEY = 'contact.email';

/** Given name(s) and surname for the form, from an account's display name; empty for the placeholder name. */
export function nameFromAccount(displayName: string): { given: string; surname: string } {
  if (displayName.trim() === DEFAULT_DISPLAY_NAME) return { given: '', surname: '' };
  const parts = splitFullName(displayName, ['given', 'middle', 'surname']);
  return {
    // The form has one field for everything before the surname.
    given: parts.filter((p) => p.type !== 'surname').map((p) => p.value).join(' '),
    surname: parts.find((p) => p.type === 'surname')?.value ?? '',
  };
}

/** The person's email addresses the viewer can see (their copy holds no others), in a stable order. */
export function emailsOf(state: TreeState, personId: Id): (Attribute & { value: string })[] {
  return Object.values(state.attributes)
    .filter((a): a is Attribute & { value: string } => a.deletedAt === undefined && a.personId === personId && a.key === EMAIL_KEY && typeof a.value === 'string' && a.value.trim() !== '')
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The card's own copy of `email`, if there is one. */
export function emailOnCard(state: TreeState, personId: Id, email: string): Attribute | null {
  return emailsOf(state, personId).find((a) => sameAddress(a.value, email)) ?? null;
}

/** Puts `email` on the person's card; null when it is there already. "contact.*" fields follow the contact privacy group. */
export function addEmailOp(ctx: OpCtx, personId: Id, email: string): OpBody | null {
  if (emailOnCard(ctx.state, personId, email)) return null;
  const id = (ctx.newId ?? (() => crypto.randomUUID()))();
  return { type: 'entity.put', entity: 'attribute', value: { id, personId, key: EMAIL_KEY, value: email.trim(), sensitivity: 'normal' } };
}

export function removeAttributeOp(attributeId: Id): OpBody {
  return { type: 'entity.delete', entity: 'attribute', id: attributeId };
}

export type ContactAudience = 'members' | 'editors' | 'admins' | 'self' | 'custom';

/** Who, besides the person, sees contact details on their card (the person's own setting, else the tree's). */
export function contactAudienceOf(state: TreeState, personId: Id, now = new Date()): ContactAudience {
  const a: Audience = audienceFor(state, personId, 'contact', { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() });
  return typeof a === 'string' ? a : 'custom';
}

/** A mailto: link for an address that looks like one, else null (imported text can be anything). */
export function mailtoHref(value: string): string | null {
  const v = value.trim();
  return /^[^\s@<>"',;:?&]+@[^\s@<>"',;:?&]+\.[^\s@<>"',;:?&]+$/.test(v) ? `mailto:${encodeURIComponent(v).replace('%40', '@')}` : null;
}
