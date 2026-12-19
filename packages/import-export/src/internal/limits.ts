/**
 * The wire schema (@ft/api-contract) bounds every free-text field at
 * MAX_STRING characters; core's validateState does not check lengths. An
 * imported tree must pass the schema, or the server rejects it and a JSON
 * backup of it cannot be restored. This pass shortens overlong text in place
 * and keeps the full text in notes (never a silent loss).
 */
import { MAX_STRING } from '@ft/api-contract';
import type { FamilyDate, GeoLocation } from '@ft/dates';
import type { Id } from '@ft/core';
import type { TreeBuilder } from './builder';
import { chunkText } from './util';

export function enforceTextLimits(b: TreeBuilder, warn: (message: string) => void): void {
  const s = b.state;
  const counts = new Map<string, number>();
  const fit = (text: string, what: string, personIds: readonly Id[]): string => {
    if (text.length <= MAX_STRING) return text;
    const body = `Full text of a ${what} too long to store in place (${text.length} characters):\n${text}`;
    if (personIds.length) for (const p of personIds) b.note(body, p);
    else b.note(body);
    counts.set(what, (counts.get(what) ?? 0) + 1);
    return chunkText(text)[0] ?? '';
  };
  const fitDate = (d: FamilyDate | undefined, what: string, personIds: readonly Id[]): void => {
    if (d?.original !== undefined) d.original = fit(d.original, `${what} date text`, personIds);
  };
  const fitLocation = (loc: GeoLocation | undefined, what: string): void => {
    if (loc?.label !== undefined) loc.label = fit(loc.label, `${what} label`, []);
  };
  const partnersOf = (unionId: Id | undefined): Id[] => (unionId !== undefined ? [...(s.unions[unionId]?.partners ?? [])] : []);

  for (const n of Object.values(s.names)) {
    for (const p of n.parts) p.value = fit(p.value, 'name part', [n.personId]);
  }
  for (const e of Object.values(s.events)) {
    const owners = e.personId !== undefined ? [e.personId] : partnersOf(e.unionId);
    if (e.customType !== undefined) e.customType = fit(e.customType, 'event type', owners);
    if (e.description !== undefined) e.description = fit(e.description, 'event description', owners);
    fitDate(e.date, 'event', owners);
  }
  for (const u of Object.values(s.unions)) {
    fitDate(u.start, 'union start', u.partners);
    fitDate(u.end, 'union end', u.partners);
  }
  for (const p of Object.values(s.places)) {
    p.name = fit(p.name, 'place name', []);
    if (p.names) for (const k of Object.keys(p.names)) p.names[k] = fit(p.names[k] as string, 'place name', []);
    fitLocation(p.location, 'place');
  }
  fitLocation(s.settings.referenceLocation, 'reference location');
  for (const t of Object.values(s.ties)) {
    if (t.label !== undefined) t.label = fit(t.label, 'tie label', [t.fromId]);
    if (t.occasion !== undefined) t.occasion = fit(t.occasion, 'tie occasion', [t.fromId]);
  }
  for (const a of Object.values(s.attributes)) {
    if (typeof a.value === 'string') a.value = fit(a.value, 'attribute value', [a.personId]);
  }
  for (const m of Object.values(s.media)) {
    if (m.caption !== undefined) m.caption = fit(m.caption, 'media caption', m.personIds);
  }
  for (const [what, n] of counts) {
    warn(`${n} ${what}(s) longer than ${MAX_STRING} characters were shortened; the full text was kept in notes`);
  }
}
