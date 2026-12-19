/**
 * Search keys and person search.
 *
 * A name yields three tiers of keys, from strict to loose:
 * 1. exact: lower-cased, diacritics stripped (plus, for Indic text, its casual
 *    romanisation, so "Joshi" finds जोशी and जोशी finds "Joshi");
 * 2. loose: a phonetic spelling that merges common variants (Laxmi/Lakshmi,
 *    Pooja/Puja, Dnyaneshwar/Gyaneshwar, Vishwanath/Vishvanath);
 * 3. skeleton: the loose key without vowels and aspiration (Anupama/Anupma,
 *    Shrikant/Srikanth). Search also folds aspiration in loose keys while
 *    keeping vowels (Geetha/Gita).
 * Loose and skeleton keys use upper-case ASCII letters as single symbols for
 * digraphs (C = ch, X = chh, S = sh, T = th, D = dh, B = bh, K = kh, G = gh),
 * so they never collide with exact keys; compare them case-sensitively.
 */
import type { Id, Name, NamePart, TreeState } from '@ft/core';
import { cleanValue } from './format';
import { romanize } from './transliterate';
import { indicScriptOf } from './scripts';

/**
 * Marks to drop. The Hebrew block's U+05BE maqaf, U+05C0 paseq, U+05C3 sof
 * pasuq and U+05C6 nun hafukha are punctuation, so they are left to split
 * words (בן־גוריון → בן גוריון). U+0640 tatweel only stretches Arabic letters.
 */
const COMBINING_DIACRITICS =
  /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\u064b-\u065f\u0670\u0640\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/gu;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/gu;
const APOSTROPHES = /['’ʼ`´]/gu;
const HAS_APOSTROPHE = /['’ʼ`´]/u;
const SEPARATORS = /[^\p{L}\p{M}\p{N}]+/u;

const FOLDS: Readonly<Record<string, string>> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ł: 'l',
  ı: 'i',
  ħ: 'h',
  // ς is the word-final form of σ: "ΝΙΚΟΣ" lower-cases to "νικος", but people also type "νικοσ".
  ς: 'σ',
};
const FOLD_RE = new RegExp(`[${Object.keys(FOLDS).join('')}]`, 'gu');

/**
 * Lower-case, strip diacritics (Latin, Greek, Cyrillic accents and Arabic /
 * Hebrew vowel points; Indic vowel signs are letters and are kept), drop
 * apostrophes, and reduce everything else that is not a letter or digit to
 * single spaces.
 */
export function normalizeForSearch(text: string): string {
  return tokensOf(text).join(' ');
}

function tokensOf(text: string): string[] {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(COMBINING_DIACRITICS, '')
    .normalize('NFC')
    .replace(FOLD_RE, (c) => FOLDS[c] ?? c)
    .replace(ZERO_WIDTH, '')
    .replace(APOSTROPHES, '');
  return s.split(SEPARATORS).filter((t) => t !== '');
}

function hasIndic(text: string): boolean {
  for (const ch of text) if (indicScriptOf(ch.codePointAt(0)!) !== undefined) return true;
  return false;
}

function hasTamil(text: string): boolean {
  for (const ch of text) if (indicScriptOf(ch.codePointAt(0)!) === 'Taml') return true;
  return false;
}

const ASCII_WORD = /^[a-z0-9]+$/u;

/**
 * Loose phonetic key of one lower-case ASCII token. Order matters: letter
 * folds, then vowel spellings, then digraphs, then doubled letters.
 */
export function looseToken(token: string): string {
  if (!ASCII_WORD.test(token)) return token;
  let s = token
    .replace(/q/gu, 'k')
    .replace(/z/gu, 'j')
    .replace(/w/gu, 'v')
    .replace(/x/gu, 'ksh')
    .replace(/^jn/u, 'gy')
    .replace(/[dj]ny/gu, 'gy');
  s = s.replace(/ee/gu, 'i').replace(/oo/gu, 'u');
  s = s
    .replace(/chh/gu, 'X')
    .replace(/ch/gu, 'C')
    .replace(/sh/gu, 'S')
    .replace(/th/gu, 'T')
    .replace(/dh/gu, 'D')
    .replace(/bh/gu, 'B')
    .replace(/kh/gu, 'K')
    .replace(/gh/gu, 'G')
    .replace(/ph/gu, 'f');
  s = s.replace(/(.)\1+/gu, '$1');
  // Anusvara before a labial is written m or n (Sambhaji / Sanbhaji).
  s = s.replace(/m(?=[pbBf])/gu, 'n');
  return s;
}

const SKELETON_FOLD: Readonly<Record<string, string>> = { C: 'c', X: 'c', S: 's', T: 't', D: 'd', B: 'b', K: 'k', G: 'g' };

/** A loose key with aspiration and sh/s merged (Geetha ~ Gita, Shrikant ~ Srikanth); vowels kept. */
function foldLoose(loose: string): string {
  return loose.replace(/[CXSTDBKG]/gu, (c) => SKELETON_FOLD[c] ?? c).replace(/(.)\1+/gu, '$1');
}

const TAMIL_FOLD: Readonly<Record<string, string>> = { g: 'k', d: 't', b: 'p', j: 'c', s: 'c' };

/**
 * A folded loose key or skeleton with the distinctions Tamil script does not
 * make merged: one letter each writes k/g, t/d, p/b and (ச) s/ch/j, so Devi ~
 * Thevi, Ganesh ~ Kanesh, Chitnis ~ Sitanis.
 */
function tamilFold(folded: string): string {
  return folded.replace(/[gdbjs]/gu, (c) => TAMIL_FOLD[c] ?? c).replace(/(.)\1+/gu, '$1');
}

/** Consonant skeleton of one token: loose key, aspiration folded, vowels after the first letter removed. */
export function skeletonToken(token: string): string {
  if (!ASCII_WORD.test(token)) return token;
  const folded = foldLoose(looseToken(token));
  const first = folded[0] ?? '';
  return (first + folded.slice(1).replace(/[aeiou]/gu, '')).replace(/(.)\1+/gu, '$1');
}

export interface KeyTiers {
  exact: string[];
  loose: string[];
  skeleton: string[];
}

function uniq(xs: readonly string[]): string[] {
  return [...new Set(xs.filter((x) => x !== ''))];
}

/** Search keys of a text by tier; each key is a space-separated token string. */
export function keyTiers(text: string): KeyTiers {
  const base = tokensOf(text);
  if (base.length === 0) return { exact: [], loose: [], skeleton: [] };
  const exact = [base.join(' ')];
  // D'Souza is keyed "dsouza" and also "d souza", so "Souza" and "D Souza" find it.
  if (HAS_APOSTROPHE.test(text)) {
    const split = tokensOf(text.replace(APOSTROPHES, ' '));
    if (split.length) exact.push(split.join(' '));
  }
  if (hasIndic(text)) {
    const rom = tokensOf(romanize(text, 'casual', { capitalise: false }));
    if (rom.length) exact.push(rom.join(' '));
  }
  const ascii = exact.map((k) => k.split(' ').filter((t) => ASCII_WORD.test(t))).filter((ts) => ts.length > 0);
  return {
    exact: uniq(exact),
    loose: uniq(ascii.map((ts) => ts.map(looseToken).join(' '))),
    skeleton: uniq(ascii.map((ts) => ts.map(skeletonToken).join(' '))),
  };
}

/** Normalised search keys for a string: exact, cross-script and loose phonetic forms, unique. */
export function searchKeys(text: string): string[] {
  const t = keyTiers(text);
  return uniq([...t.exact, ...t.loose, ...t.skeleton]);
}

// ───────────────────────────── Person search ─────────────────────────────

/** Text of a name record: its non-empty part values in stored order. */
export function nameText(parts: readonly NamePart[] | undefined): string {
  return (Array.isArray(parts) ? parts : [])
    .map((p) => cleanValue(p?.value))
    .filter((v) => v !== '')
    .join(' ');
}

export interface KeyBuildOptions {
  /** Extra searchable texts per person (computed name parts; see person-search.ts). */
  extraTexts?: (personId: Id, names: readonly Name[]) => string[];
}

/** tamilFold applied to folded-loose tokens and to skeletons. */
interface TamilFolded {
  folded: string[];
  skeleton: string[];
}

interface PersonKeys {
  id: Id;
  exact: string[];
  loose: string[];
  folded: string[];
  skeleton: string[];
  /** Tamil-folded forms of every token, and of the tokens that come from Tamil text. */
  tamilFolded: { all: TamilFolded; tamil: TamilFolded };
  keys: string[];
}

export interface SearchIndex {
  /** Person ids matching `query`, best match first (ties by id). */
  search(query: string, limit?: number): Id[];
  /** All search keys of a person (empty for unknown, deleted or nameless persons). */
  keysOf(personId: Id): string[];
}

function activeNamesByPerson(state: TreeState): Map<Id, Name[]> {
  const by = new Map<Id, Name[]>();
  for (const n of Object.values(state.names ?? {})) {
    if (!n || n.deletedAt !== undefined || typeof n.personId !== 'string') continue;
    const list = by.get(n.personId) ?? [];
    list.push(n);
    by.set(n.personId, list);
  }
  for (const list of by.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return by;
}

function isSearchablePerson(state: TreeState, id: Id): boolean {
  const p = Object.prototype.hasOwnProperty.call(state.persons ?? {}, id) ? state.persons[id] : undefined;
  return p !== undefined && p.deletedAt === undefined && p.placeholder !== true;
}

function buildPersonKeys(id: Id, names: readonly Name[], opts: KeyBuildOptions): PersonKeys {
  const texts = names.map((n) => nameText(n.parts));
  if (opts.extraTexts) texts.push(...opts.extraTexts(id, names));
  const exact: string[] = [];
  const loose: string[] = [];
  const skeleton: string[] = [];
  const tamilLoose: string[] = [];
  const tamilSkeleton: string[] = [];
  for (const t of texts) {
    const k = keyTiers(t);
    exact.push(...k.exact);
    loose.push(...k.loose);
    skeleton.push(...k.skeleton);
    if (hasTamil(t)) {
      tamilLoose.push(...k.loose);
      tamilSkeleton.push(...k.skeleton);
    }
  }
  const keys = uniq([...exact, ...loose, ...skeleton]);
  const tokens = (xs: string[]): string[] => uniq(xs.flatMap((x) => x.split(' ')));
  const fold = (looseKeys: string[], skeletonKeys: string[]): TamilFolded => ({
    folded: uniq(tokens(looseKeys).map((t) => tamilFold(foldLoose(t)))),
    skeleton: uniq(tokens(skeletonKeys).map(tamilFold)),
  });
  const looseTokens = tokens(loose);
  return {
    id,
    exact: tokens(exact),
    loose: looseTokens,
    folded: uniq(looseTokens.map(foldLoose)),
    skeleton: tokens(skeleton),
    tamilFolded: { all: fold(loose, skeleton), tamil: fold(tamilLoose, tamilSkeleton) },
    keys,
  };
}

/**
 * A skeleton needs this many consonant symbols to be meaningful: "as" (Ashu)
 * must not match Asha, Ashok and Asif.
 */
const MIN_SKELETON = 3;

interface QueryToken {
  exact: string[];
  loose: string[];
  folded: string[];
  skeleton: string[];
  /** The token is Tamil text. */
  tamil: boolean;
  tamilFolded: TamilFolded;
}

function queryToken(raw: string): QueryToken {
  const k = keyTiers(raw);
  const folded = uniq(k.loose.map(foldLoose));
  const skeleton = k.skeleton.filter((s) => s.length >= MIN_SKELETON);
  return {
    ...k,
    folded,
    skeleton,
    tamil: hasTamil(raw),
    tamilFolded: { folded: uniq(folded.map(tamilFold)), skeleton: uniq(skeleton.map(tamilFold)).filter((s) => s.length >= MIN_SKELETON) },
  };
}

/**
 * Best tier at which one query token matches a person:
 * 4 = equals an exact token, 3 = prefix of an exact token, 2 = loose prefix,
 * 1 = folded-loose or skeleton prefix (or the same after tamilFold, when the
 * query or the name is Tamil), 0 = no match.
 */
function tokenScore(q: QueryToken, pk: PersonKeys): number {
  let best = 0;
  for (const e of q.exact) {
    for (const t of pk.exact) {
      if (t === e) return 4;
      if (t.startsWith(e)) best = 3;
    }
  }
  if (best) return best;
  for (const l of q.loose) for (const t of pk.loose) if (t.startsWith(l)) return 2;
  for (const f of q.folded) for (const t of pk.folded) if (t.startsWith(f)) return 1;
  for (const s of q.skeleton) for (const t of pk.skeleton) if (t.startsWith(s)) return 1;
  // Tamil has one letter for k/g, t/d, p/b, s/ch/j (தேவி reads "Thevi", கணேஷ் "Kanesh"),
  // so Devi, Ganesh and Chitnis only match a Tamil spelling after tamilFold.
  // Two Latin spellings are never compared this way (Pandu is not Bandu).
  const pool = q.tamil ? pk.tamilFolded.all : pk.tamilFolded.tamil;
  for (const f of q.tamilFolded.folded) for (const t of pool.folded) if (t.startsWith(f)) return 1;
  for (const s of q.tamilFolded.skeleton) for (const t of pool.skeleton) if (t.startsWith(s)) return 1;
  return 0;
}

/** Build an index once and run many searches against one state. */
export function buildSearchIndex(state: TreeState, opts: KeyBuildOptions = {}): SearchIndex {
  const byPerson = activeNamesByPerson(state);
  const people: PersonKeys[] = [];
  const byId = new Map<Id, PersonKeys>();
  const ids = [...byPerson.keys()].filter((id) => isSearchablePerson(state, id)).sort();
  for (const id of ids) {
    const pk = buildPersonKeys(id, byPerson.get(id) ?? [], opts);
    people.push(pk);
    byId.set(id, pk);
  }
  return {
    keysOf: (personId) => [...(byId.get(personId)?.keys ?? [])],
    search(query, limit) {
      const qTokens = tokensOf(query);
      if (qTokens.length === 0) return [];
      // Each query token is matched on its own (all its forms), so word order does not matter.
      const qs = qTokens.map(queryToken);
      const hits: Array<{ id: Id; score: number }> = [];
      for (const pk of people) {
        let score = 0;
        let ok = true;
        for (const q of qs) {
          const s = tokenScore(q, pk);
          if (s === 0) {
            ok = false;
            break;
          }
          score += s;
        }
        if (ok) hits.push({ id: pk.id, score });
      }
      hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const ids = hits.map((h) => h.id);
      return limit !== undefined && limit >= 0 ? ids.slice(0, limit) : ids;
    },
  };
}

/** Keys of one person without building a whole index. */
export function personKeys(state: TreeState, personId: Id, opts: KeyBuildOptions = {}): string[] {
  if (!isSearchablePerson(state, personId)) return [];
  const names = Object.values(state.names ?? {})
    .filter((n) => n && n.personId === personId && n.deletedAt === undefined)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (names.length === 0) return [];
  return buildPersonKeys(personId, names, opts).keys;
}
