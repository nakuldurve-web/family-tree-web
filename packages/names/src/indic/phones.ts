/**
 * Script-neutral phone sequences: the intermediate form between scripts.
 * Indic text and Latin (ITRANS / IAST) text are both parsed into phones;
 * renderers turn phones into any Indic script, IAST, or casual Latin.
 */
import { INDIC_BLOCK_BASE, indicScriptOf, type IndicScript } from '../scripts';
import { entryAt, UNASPIRATED, WITH_NUKTA, type Cons, type Entry, type Mod, type Vowel } from './tables';

export type Phone =
  /**
   * A consonant. `bare` forces it vowel-less even if a vowel phone follows
   * (used for a consonant inserted in place of an anusvara).
   */
  | { t: 'C'; k: Cons; s?: IndicScript; bare?: boolean }
  /**
   * A vowel. `inh` marks the unwritten inherent vowel after a consonant
   * (needed for schwa deletion); `ind` marks an independent vowel letter,
   * which stays independent even after a vowel-less consonant (क्अ).
   */
  | { t: 'V'; k: Vowel; s?: IndicScript; inh?: boolean; ind?: boolean }
  | { t: 'M'; k: Mod; s?: IndicScript }
  | { t: 'D'; d: number }
  /** Text that is not part of a word in a known script (spaces, punctuation, other scripts). */
  | { t: 'X'; text: string; latin?: string };

const ZWNJ = 0x200c;
const ZWJ = 0x200d;

/** Parse text containing any of the nine Indic scripts. Other characters become X phones. */
export function parseIndic(input: string): Phone[] {
  const cps = Array.from(input.normalize('NFC'), (c) => c.codePointAt(0)!);
  const out: Phone[] = [];
  let geminate = false;

  const at = (j: number): { s: IndicScript; e: Entry } | undefined => {
    const cp = cps[j];
    if (cp === undefined) return undefined;
    const s = indicScriptOf(cp);
    return s ? { s, e: entryAt(s, cp - INDIC_BLOCK_BASE[s]) } : undefined;
  };

  /** After a consonant: its vowel sign, a virama, or the inherent vowel. Returns the next index. */
  const vowelOf = (j: number, s: IndicScript): number => {
    for (;;) {
      const nx = at(j);
      if (nx?.e.kind === 'S') {
        out.push({ t: 'V', k: nx.e.key, s });
        return j + 1;
      }
      if (nx?.e.kind === 'virama') {
        // A ZWJ/ZWNJ after the virama only selects a glyph form.
        j++;
        while (cps[j] === ZWJ || cps[j] === ZWNJ) j++;
        return j;
      }
      if (nx?.e.kind === 'yakash') {
        out.push({ t: 'C', k: 'y', s });
        j++;
        continue;
      }
      out.push({ t: 'V', k: 'a', s, inh: true });
      return j;
    }
  };

  const consonant = (key: Cons, s: IndicScript, j: number): number => {
    let k = key;
    if (at(j)?.e.kind === 'nukta') {
      k = WITH_NUKTA[k] ?? k;
      j++;
    }
    if (geminate) {
      out.push({ t: 'C', k: UNASPIRATED[k] ?? k, s });
      geminate = false;
    }
    out.push({ t: 'C', k, s });
    return vowelOf(j, s);
  };

  let i = 0;
  while (i < cps.length) {
    const cp = cps[i]!;
    if (cp === ZWJ || cp === ZWNJ) {
      i++;
      continue;
    }
    const here = at(i);
    // An addak doubles the consonant right after it, never one further on.
    if (geminate && here?.e.kind !== 'C' && here?.e.kind !== 'addak') geminate = false;
    if (!here) {
      out.push({ t: 'X', text: String.fromCodePoint(cp) });
      i++;
      continue;
    }
    const { s, e } = here;
    switch (e.kind) {
      case 'C':
        i = consonant(e.key, s, i + 1);
        break;
      case 'bare':
        out.push({ t: 'C', k: e.key, s });
        i++;
        break;
      case 'V': {
        // अ + ॉ / ਅ + ਾ: an independent a carrying a vowel sign is that vowel.
        const nx = at(i + 1);
        if (e.key === 'a' && nx?.e.kind === 'S') {
          out.push({ t: 'V', k: nx.e.key, s, ind: true });
          i += 2;
        } else {
          out.push({ t: 'V', k: e.key, s, ind: true });
          i++;
        }
        break;
      }
      case 'S':
        out.push({ t: 'V', k: e.key, s });
        i++;
        break;
      case 'virama': {
        const last = out[out.length - 1];
        if (last?.t === 'V' && last.inh) out.pop();
        i++;
        break;
      }
      case 'M': {
        // Tamil writes f and z as aytham + pa / ja.
        if (s === 'Taml' && e.key === 'visarga' && (cps[i + 1] === 0x0baa || cps[i + 1] === 0x0b9c)) {
          i = consonant(cps[i + 1] === 0x0baa ? 'f' : 'z', s, i + 2);
        } else {
          out.push({ t: 'M', k: e.key, s });
          i++;
        }
        break;
      }
      case 'D':
        out.push({ t: 'D', d: e.digit });
        i++;
        break;
      case 'P':
        out.push({ t: 'X', text: String.fromCodePoint(cp), latin: e.latin });
        i++;
        break;
      case 'addak':
        geminate = true;
        i++;
        break;
      case 'carrier': {
        const nx = at(i + 1);
        if (nx?.e.kind === 'S') {
          out.push({ t: 'V', k: nx.e.key, s, ind: true });
          i += 2;
        } else {
          out.push({ t: 'V', k: e.key, s, ind: true });
          i++;
        }
        break;
      }
      case 'yakash': {
        const last = out[out.length - 1];
        if (last?.t === 'V' && last.inh) out.pop();
        out.push({ t: 'C', k: 'y', s });
        i = vowelOf(i + 1, s);
        break;
      }
      case 'nukta':
      case 'skip':
        i++;
        break;
    }
  }
  return out;
}

// ───────────────────────────── Latin input ─────────────────────────────

const C = (k: Cons): Phone => ({ t: 'C', k });
const V = (k: Vowel): Phone => ({ t: 'V', k });
const M = (k: Mod): Phone => ({ t: 'M', k });

/**
 * Lower-case ITRANS (with its documented alternates: ee/oo, c, chh, w, x,
 * dny, .n/.m) plus IAST / ISO 15919 letters, so both casual and scholarly
 * spellings parse. Upper-case ITRANS distinctions (T vs t, N vs n) are lost
 * by design: input is lower-cased first. ITRANS "RRi"/"LLi" are left out
 * because lower-cased they read "rri"/"lli", which in names means a double
 * consonant (Valli, Mallika), never a vocalic r/l.
 */
const LATIN_TOKENS: ReadonlyArray<readonly [string, readonly Phone[]]> = [
  // vowels
  ['aa', [V('A')]], ['ā', [V('A')]], ['ai', [V('ai')]], ['au', [V('au')]], ['a', [V('a')]],
  ['ii', [V('I')]], ['ee', [V('I')]], ['ī', [V('I')]], ['i', [V('i')]],
  ['uu', [V('U')]], ['oo', [V('U')]], ['ū', [V('U')]], ['u', [V('u')]],
  ['r^i', [V('R')]], ['ṛ', [V('R')]], ['r̥', [V('R')]], ['ṝ', [V('RR')]], ['r̥̄', [V('RR')]],
  ['l^i', [V('L')]], ['l̥', [V('L')]],
  ['e', [V('E')]], ['ē', [V('E')]], ['è', [V('e')]], ['ĕ', [V('e')]],
  ['o', [V('O')]], ['ō', [V('O')]], ['ò', [V('o')]], ['ŏ', [V('o')]],
  // consonant clusters with their own ITRANS spelling
  ['ksh', [C('k'), C('ṣ')]], ['x', [C('k'), C('ṣ')]], ['dny', [C('j'), C('ñ')]],
  // consonants
  ['kh', [C('kh')]], ['k', [C('k')]], ['gh', [C('gh')]], ['g', [C('g')]], ['ṅ', [C('ṅ')]],
  ['chh', [C('ch')]], ['ch', [C('c')]], ['c', [C('c')]], ['jh', [C('jh')]], ['j', [C('j')]],
  ['~n', [C('ñ')]], ['ñ', [C('ñ')]],
  ['ṭh', [C('ṭh')]], ['ṭ', [C('ṭ')]], ['ḍh', [C('ḍh')]], ['ḍ', [C('ḍ')]], ['ṇ', [C('ṇ')]],
  ['th', [C('th')]], ['t', [C('t')]], ['dh', [C('dh')]], ['d', [C('d')]], ['n', [C('n')]], ['ṉ', [C('ṉ')]],
  ['ph', [C('ph')]], ['p', [C('p')]], ['bh', [C('bh')]], ['b', [C('b')]], ['m̐', [M('candrabindu')]], ['m', [C('m')]],
  ['y', [C('y')]], ['r', [C('r')]], ['ṟ', [C('ṟ')]], ['l', [C('l')]], ['ḷ', [C('ḷ')]], ['ḻ', [C('ḻ')]],
  ['v', [C('v')]], ['w', [C('v')]],
  ['shh', [C('ṣ')]], ['sh', [C('ś')]], ['ś', [C('ś')]], ['ṣ', [C('ṣ')]], ['s', [C('s')]], ['h', [C('h')]],
  ['q', [C('q')]], ['f', [C('f')]], ['z', [C('z')]], ['.dh', [C('ṛh')]], ['.d', [C('ṛ')]],
  // modifiers
  ['.n', [M('anusvara')]], ['.m', [M('anusvara')]], ['ṃ', [M('anusvara')]], ['ṁ', [M('anusvara')]],
  ['ḥ', [M('visarga')]], ['.a', [M('avagraha')]],
];

const BY_FIRST = new Map<string, Array<readonly [string, readonly Phone[]]>>();
for (const tok of LATIN_TOKENS) {
  const first = tok[0][0]!;
  const list = BY_FIRST.get(first) ?? [];
  list.push(tok);
  BY_FIRST.set(first, list);
}
for (const list of BY_FIRST.values()) list.sort((a, b) => b[0].length - a[0].length);

/** Parse Latin text (lower-cased first) into phones; characters outside the scheme become X phones. */
export function parseLatin(input: string): Phone[] {
  const s = input.normalize('NFC').toLowerCase();
  const out: Phone[] = [];
  let i = 0;
  while (i < s.length) {
    const cands = BY_FIRST.get(s[i]!);
    const hit = cands?.find(([tok]) => s.startsWith(tok, i));
    if (hit) {
      for (const p of hit[1]) out.push({ ...p });
      i += hit[0].length;
      continue;
    }
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    out.push({ t: 'X', text: ch });
    i += ch.length;
  }
  return out;
}

export function isLetter(p: Phone | undefined): boolean {
  return p !== undefined && (p.t === 'C' || p.t === 'V' || p.t === 'M');
}
