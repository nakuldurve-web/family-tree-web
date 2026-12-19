/**
 * Full names as typed in the legacy sheet, e.g. "Anant Govind Joshi (Dada)",
 * "Dr.Asha Vinayak Joshi", "Late Shri Narayan Joshi".
 *
 * - Text in (…), […] or <…> is set aside: one word is a nickname, more words
 *   an alternative full name (often a maiden name); the importer decides.
 * - Leading honorifics (Dr., Smt., Shri …) become an 'honorific' part;
 *   "Late"/"Kai." (कै., स्व.) mark the person as deceased and are not stored.
 *   An undotted word counts as an honorific only when at least two name
 *   words follow, so a given name such as "Shree" is not mistaken for one.
 * - The rest is split as given / father's-or-husband's name / surname
 *   (@ft/names splitFullName with the Marathi pattern); the middle word is
 *   returned separately because whether it is stored depends on the tree.
 */
import type { NamePart } from '@ft/core';
import { splitFullName } from '@ft/names';

interface HonorificInfo {
  sex?: 'female' | 'male';
  deceased?: boolean;
  /** May stand undotted before a name. */
  bare?: boolean;
}

const HONORIFICS = new Map<string, HonorificInfo>([
  ['dr', { bare: true }],
  ['prof', { bare: true }],
  ['adv', { bare: true }],
  ['capt', { bare: true }],
  ['col', { bare: true }],
  ['maj', { bare: true }],
  ['mr', { sex: 'male', bare: true }],
  ['shri', { sex: 'male', bare: true }],
  ['shree', { sex: 'male' }],
  ['chi', { sex: 'male' }],
  ['mrs', { sex: 'female', bare: true }],
  ['ms', { sex: 'female', bare: true }],
  ['smt', { sex: 'female', bare: true }],
  ['shrimati', { sex: 'female', bare: true }],
  ['sau', { sex: 'female' }],
  ['sou', { sex: 'female' }],
  ['kum', { sex: 'female' }],
  ['late', { deceased: true, bare: true }],
  ['kai', { deceased: true }],
  ['डॉ', {}],
  ['श्री', { sex: 'male' }],
  ['श्रीमती', { sex: 'female', bare: true }],
  ['सौ', { sex: 'female' }],
  ['कु', { sex: 'female' }],
  ['चि', { sex: 'male' }],
  ['कै', { deceased: true }],
  ['स्व', { deceased: true }],
]);

export interface ParsedLegacyName {
  /** The text as given (trimmed). */
  text: string;
  /** Name words without brackets and honorifics. */
  tokens: string[];
  /** Honorifics as written (e.g. "Dr."), in order. Deceased markers are not included. */
  honorifics: string[];
  /** Contents of (…), […] and <…>, trimmed, in order. */
  bracketed: string[];
  /** A "Late" / "Kai." marker was present. */
  deceased: boolean;
  /** Sex implied by an honorific, with the word that implied it. */
  sexHint?: { sex: 'female' | 'male'; word: string };
  given?: string;
  /** The word(s) between the given name and the surname. */
  middle?: string;
  surname?: string;
  /** Unbalanced brackets or other oddities worth a look. */
  oddities: string[];
}

const BRACKETS = /\(([^()]*)\)|\[([^[\]]*)\]|<([^<>]*)>/g;

export function parseLegacyName(input: string): ParsedLegacyName {
  const text = (input ?? '').replace(/\s+/gu, ' ').trim();
  const out: ParsedLegacyName = { text, tokens: [], honorifics: [], bracketed: [], deceased: false, oddities: [] };
  let rest = text.replace(BRACKETS, (_m, a: string | undefined, b: string | undefined, c: string | undefined) => {
    const inner = (a ?? b ?? c ?? '').replace(/\s+/gu, ' ').trim();
    if (inner) out.bracketed.push(inner);
    return ' ';
  });
  if (/[()[\]<>]/.test(rest)) {
    out.oddities.push('unbalanced brackets');
    rest = rest.replace(/[()[\]<>]/g, ' ');
  }
  let tokens = rest.split(' ').filter(Boolean);

  // Leading honorifics, possibly glued to the name ("Dr.Asha").
  for (;;) {
    const first = tokens[0];
    if (first === undefined) break;
    const glued = /^([^.\s]+)\.(.+)$/u.exec(first);
    const word = (glued ? glued[1] : first.replace(/\.$/u, '')) as string;
    const info = HONORIFICS.get(word.toLowerCase());
    if (!info) break;
    const dotted = glued !== null || first.endsWith('.');
    const remaining = glued ? tokens.length : tokens.length - 1;
    if (!dotted && !(info.bare && remaining >= 2)) break;
    if (dotted && remaining < 1) break;
    const written = glued ? `${word}.` : first;
    if (info.deceased) out.deceased = true;
    else out.honorifics.push(written);
    if (info.sex && !out.sexHint) out.sexHint = { sex: info.sex, word: written };
    tokens = glued ? [glued[2] as string, ...tokens.slice(1)] : tokens.slice(1);
  }
  out.tokens = tokens;
  for (const p of splitFullName(tokens.join(' '), ['given', 'father-name', 'surname'])) {
    if (p.type === 'given') out.given = p.value;
    else if (p.type === 'surname') out.surname = p.value;
    else out.middle = out.middle ? `${out.middle} ${p.value}` : p.value;
  }
  if (tokens.length > 3) out.oddities.push(`${tokens.length} name words`);
  return out;
}

/** Stored parts of a parsed name, with an optional middle part of the chosen type. */
export function legacyParts(n: ParsedLegacyName, middle?: { type: NamePart['type']; value: string }): NamePart[] {
  const parts: NamePart[] = n.honorifics.map((h) => ({ type: 'honorific', value: h }));
  if (n.given) parts.push({ type: 'given', value: n.given });
  if (middle) parts.push(middle);
  if (n.surname) parts.push({ type: 'surname', value: n.surname });
  return parts;
}

/** Key for "the same name": name words only, lower case, without dots. */
export function nameKey(n: ParsedLegacyName): string {
  return n.tokens
    .map((t) => t.replace(/\./g, '').toLowerCase())
    .filter(Boolean)
    .join(' ');
}

/** Case- and dot-insensitive comparison of single name words. */
export function sameWord(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (s: string): string => s.replace(/\./g, '').trim().toLowerCase();
  return norm(a) !== '' && norm(a) === norm(b);
}
