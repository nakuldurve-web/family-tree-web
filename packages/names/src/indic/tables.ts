/**
 * Data for the Brahmic transliteration engine.
 *
 * The nine Indic Unicode blocks share one ISCII-derived layout: a letter has
 * the same offset from its block start in every script that has it (क U+0915,
 * ક U+0A95, க U+0B95 are all offset 0x15). So text is parsed into script-
 * neutral "phones" through one offset table plus a few per-script overrides,
 * and rendered back through the same table, with fallbacks for letters a
 * script lacks (Tamil has no aspirates or voiced stops, Bengali no "va", …).
 */
import type { IndicScript } from '../scripts';

/** Consonant keys, spelled in ISO 15919 / IAST style. */
export type Cons =
  | 'k' | 'kh' | 'g' | 'gh' | 'ṅ'
  | 'c' | 'ch' | 'j' | 'jh' | 'ñ'
  | 'ṭ' | 'ṭh' | 'ḍ' | 'ḍh' | 'ṇ'
  | 't' | 'th' | 'd' | 'dh' | 'n' | 'ṉ'
  | 'p' | 'ph' | 'b' | 'bh' | 'm'
  | 'y' | 'r' | 'ṟ' | 'l' | 'ḷ' | 'ḻ' | 'v'
  | 'ś' | 'ṣ' | 's' | 'h'
  // nukta letters (Perso-Arabic sounds, flaps)
  | 'q' | 'k͟h' | 'ġ' | 'z' | 'ṛ' | 'ṛh' | 'f' | 'ẏ';

/**
 * Vowel keys. Short e/o ('e', 'o') exist in the Dravidian scripts (and as
 * ॆ/ॊ in Devanagari); 'E'/'O' are the ordinary e/o of Hindi and Sanskrit.
 * 'R'/'L' are vocalic r/l (ऋ/ऌ); 'ae'/'aw' are candra e/o (ॅ/ॉ, English
 * loan vowels as in "bank", "doctor").
 */
export type Vowel =
  | 'a' | 'A' | 'i' | 'I' | 'u' | 'U'
  | 'R' | 'RR' | 'L' | 'LL'
  | 'e' | 'E' | 'ai' | 'o' | 'O' | 'au'
  | 'ae' | 'aw';

export type Mod = 'anusvara' | 'candrabindu' | 'visarga' | 'avagraha' | 'om';

/** What a code point means, by its offset in the block. */
export type Entry =
  | { kind: 'C'; key: Cons }
  /** A consonant that never carries a vowel (Malayalam chillu, Bengali khanda ta). */
  | { kind: 'bare'; key: Cons }
  /** Independent vowel letter. */
  | { kind: 'V'; key: Vowel }
  /** Dependent vowel sign (matra). */
  | { kind: 'S'; key: Vowel }
  | { kind: 'virama' }
  | { kind: 'nukta' }
  | { kind: 'M'; key: Mod }
  | { kind: 'D'; digit: number }
  /** Punctuation such as the danda: kept in Indic output, `latin` in Latin output. */
  | { kind: 'P'; latin: string }
  /** Gurmukhi addak: doubles the next consonant. */
  | { kind: 'addak' }
  /** Gurmukhi iri/ura: bearer for an independent vowel written with a vowel sign. */
  | { kind: 'carrier'; key: Vowel }
  /** Gurmukhi yakash: a subjoined "y". */
  | { kind: 'yakash' }
  | { kind: 'skip' };

const CONS_ORDER: readonly Cons[] = [
  'k', 'kh', 'g', 'gh', 'ṅ', 'c', 'ch', 'j', 'jh', 'ñ',
  'ṭ', 'ṭh', 'ḍ', 'ḍh', 'ṇ', 't', 'th', 'd', 'dh', 'n', 'ṉ',
  'p', 'ph', 'b', 'bh', 'm', 'y', 'r', 'ṟ', 'l', 'ḷ', 'ḻ', 'v', 'ś', 'ṣ', 's', 'h',
];

/** Offsets 0x15..0x39 in block order. */
export const CONS_OFFSET: ReadonlyMap<Cons, number> = new Map(CONS_ORDER.map((k, i) => [k, 0x15 + i]));

const VOWEL_LETTER_OFFSET: ReadonlyArray<readonly [Vowel, number]> = [
  ['a', 0x05], ['A', 0x06], ['i', 0x07], ['I', 0x08], ['u', 0x09], ['U', 0x0a],
  ['R', 0x0b], ['L', 0x0c], ['ae', 0x0d], ['e', 0x0e], ['E', 0x0f], ['ai', 0x10],
  ['aw', 0x11], ['o', 0x12], ['O', 0x13], ['au', 0x14], ['RR', 0x60], ['LL', 0x61],
];

const VOWEL_SIGN_OFFSET: ReadonlyArray<readonly [Vowel, number]> = [
  ['A', 0x3e], ['i', 0x3f], ['I', 0x40], ['u', 0x41], ['U', 0x42], ['R', 0x43], ['RR', 0x44],
  ['ae', 0x45], ['e', 0x46], ['E', 0x47], ['ai', 0x48], ['aw', 0x49], ['o', 0x4a], ['O', 0x4b],
  ['au', 0x4c], ['L', 0x62], ['LL', 0x63],
];

export const VOWEL_LETTER: ReadonlyMap<Vowel, number> = new Map(VOWEL_LETTER_OFFSET);
export const VOWEL_SIGN: ReadonlyMap<Vowel, number> = new Map(VOWEL_SIGN_OFFSET);

export const OFF = {
  candrabindu: 0x01,
  anusvara: 0x02,
  visarga: 0x03,
  nukta: 0x3c,
  avagraha: 0x3d,
  virama: 0x4d,
  om: 0x50,
  digit0: 0x66,
} as const;

/** Nukta consonant → base consonant (for scripts that write it as base + nukta). */
export const NUKTA_BASE: Readonly<Partial<Record<Cons, Cons>>> = {
  q: 'k',
  'k͟h': 'kh',
  ġ: 'g',
  z: 'j',
  ṛ: 'ḍ',
  ṛh: 'ḍh',
  f: 'ph',
  ẏ: 'y',
};

/**
 * Base consonant + nukta → consonant. Includes letters that NFC decomposes
 * (ऩ ऱ ऴ compose back, but ਸ਼ ਲ਼ stay decomposed) and Gurmukhi's ś/ḷ.
 */
export const WITH_NUKTA: Readonly<Partial<Record<Cons, Cons>>> = {
  k: 'q',
  kh: 'k͟h',
  g: 'ġ',
  j: 'z',
  ḍ: 'ṛ',
  ḍh: 'ṛh',
  ph: 'f',
  y: 'ẏ',
  n: 'ṉ',
  r: 'ṟ',
  ḷ: 'ḻ',
  s: 'ś',
  l: 'ḷ',
};

function commonTable(): Map<number, Entry> {
  const t = new Map<number, Entry>();
  t.set(OFF.candrabindu, { kind: 'M', key: 'candrabindu' });
  t.set(OFF.anusvara, { kind: 'M', key: 'anusvara' });
  t.set(OFF.visarga, { kind: 'M', key: 'visarga' });
  for (const [v, off] of VOWEL_LETTER_OFFSET) t.set(off, { kind: 'V', key: v });
  for (const [v, off] of VOWEL_SIGN_OFFSET) t.set(off, { kind: 'S', key: v });
  for (const [k, off] of CONS_OFFSET) t.set(off, { kind: 'C', key: k });
  t.set(OFF.nukta, { kind: 'nukta' });
  t.set(OFF.avagraha, { kind: 'M', key: 'avagraha' });
  t.set(OFF.virama, { kind: 'virama' });
  t.set(OFF.om, { kind: 'M', key: 'om' });
  // Precomposed nukta letters (NFC decomposes most of them; kept for unnormalised input).
  const nuktaLetters: ReadonlyArray<readonly [number, Cons]> = [
    [0x58, 'q'], [0x59, 'k͟h'], [0x5a, 'ġ'], [0x5b, 'z'], [0x5c, 'ṛ'], [0x5d, 'ṛh'], [0x5e, 'f'], [0x5f, 'ẏ'],
  ];
  for (const [off, k] of nuktaLetters) t.set(off, { kind: 'C', key: k });
  t.set(0x64, { kind: 'P', latin: '.' });
  t.set(0x65, { kind: 'P', latin: '.' });
  for (let d = 0; d <= 9; d++) t.set(OFF.digit0 + d, { kind: 'D', digit: d });
  return t;
}

const COMMON = commonTable();

/** Per-script deviations from the common table (null = not a letter here, ignore). */
const OVERRIDES: Readonly<Record<IndicScript, ReadonlyArray<readonly [number, Entry]>>> = {
  Deva: [
    [0x00, { kind: 'M', key: 'candrabindu' }],
    [0x04, { kind: 'V', key: 'a' }],
    [0x72, { kind: 'V', key: 'ae' }], // ॲ (Marathi)
    [0x7b, { kind: 'C', key: 'g' }], // Sindhi implosives → plain stops
    [0x7c, { kind: 'C', key: 'j' }],
    [0x7e, { kind: 'C', key: 'ḍ' }],
    [0x7f, { kind: 'C', key: 'b' }],
  ],
  Beng: [
    [0x4e, { kind: 'bare', key: 't' }], // ৎ khanda ta
    [0x70, { kind: 'C', key: 'r' }], // Assamese ৰ
    [0x71, { kind: 'C', key: 'v' }], // Assamese ৱ
  ],
  Guru: [
    [0x70, { kind: 'M', key: 'anusvara' }], // tippi
    [0x71, { kind: 'addak' }],
    [0x72, { kind: 'carrier', key: 'i' }],
    [0x73, { kind: 'carrier', key: 'u' }],
    [0x75, { kind: 'yakash' }],
  ],
  Gujr: [],
  Orya: [[0x71, { kind: 'C', key: 'v' }]], // ୱ
  Taml: [],
  Telu: [
    [0x00, { kind: 'M', key: 'candrabindu' }],
    [0x58, { kind: 'C', key: 'c' }], // ౘ tsa
    [0x59, { kind: 'C', key: 'j' }], // ౙ dza
    [0x5a, { kind: 'C', key: 'ṟ' }],
  ],
  Knda: [
    [0x5d, { kind: 'bare', key: 'n' }], // ೝ nakaara pollu
    [0x5e, { kind: 'C', key: 'ḻ' }], // ೞ
  ],
  Mlym: [
    [0x00, { kind: 'M', key: 'anusvara' }],
    [0x3b, { kind: 'virama' }],
    [0x3c, { kind: 'virama' }],
    [0x4e, { kind: 'bare', key: 'r' }], // ൎ dot reph
    [0x54, { kind: 'bare', key: 'm' }],
    [0x55, { kind: 'bare', key: 'y' }],
    [0x56, { kind: 'bare', key: 'ḻ' }],
    [0x58, { kind: 'skip' }],
    [0x59, { kind: 'skip' }],
    [0x5a, { kind: 'skip' }],
    [0x5b, { kind: 'skip' }],
    [0x5c, { kind: 'skip' }],
    [0x5d, { kind: 'skip' }],
    [0x5e, { kind: 'skip' }],
    [0x5f, { kind: 'V', key: 'I' }],
    // ൗ: NFC turns െ + ൗ into ൌ, so a ൗ still standing alone after a
    // consonant is the reformed-orthography au sign (ഗൗരി = gauri).
    [0x57, { kind: 'S', key: 'au' }],
    [0x7a, { kind: 'bare', key: 'ṇ' }], // chillu letters
    [0x7b, { kind: 'bare', key: 'n' }],
    [0x7c, { kind: 'bare', key: 'r' }],
    [0x7d, { kind: 'bare', key: 'l' }],
    [0x7e, { kind: 'bare', key: 'ḷ' }],
    [0x7f, { kind: 'bare', key: 'k' }],
  ],
};

const OVERRIDE_MAPS: ReadonlyMap<IndicScript, ReadonlyMap<number, Entry>> = new Map(
  (Object.keys(OVERRIDES) as IndicScript[]).map((s) => [s, new Map(OVERRIDES[s])]),
);

/** Meaning of the code point at `offset` in `script`'s block. Unknown offsets are skipped. */
export function entryAt(script: IndicScript, offset: number): Entry {
  return OVERRIDE_MAPS.get(script)?.get(offset) ?? COMMON.get(offset) ?? { kind: 'skip' };
}

// ───────────────────────────── Rendering support ─────────────────────────────

/** Consonants a script has no letter for (rendered through CONS_FALLBACK). */
const MISSING_CONS: Readonly<Record<IndicScript, readonly Cons[]>> = {
  Deva: [],
  Beng: ['ṉ', 'ṟ', 'ḷ', 'ḻ', 'v'],
  Guru: ['ṉ', 'ṟ', 'ḻ', 'ṣ'],
  Gujr: ['ṉ', 'ṟ', 'ḻ'],
  Orya: ['ṉ', 'ṟ', 'ḻ'],
  Taml: ['kh', 'g', 'gh', 'ch', 'jh', 'ṭh', 'ḍ', 'ḍh', 'th', 'd', 'dh', 'ph', 'b', 'bh'],
  Telu: ['ṉ'],
  Knda: ['ṉ'],
  // ഩ (U+0D29) exists but few fonts draw it; plain na is how the sound is written.
  Mlym: ['ṉ'],
};

/** Nukta consonants a script writes (as base + nukta unless SPECIAL_CONS says otherwise). */
const NUKTA_CONS: Readonly<Record<IndicScript, readonly Cons[]>> = {
  Deva: ['q', 'k͟h', 'ġ', 'z', 'ṛ', 'ṛh', 'f', 'ẏ'],
  Beng: ['ṛ', 'ṛh', 'ẏ'],
  Guru: ['k͟h', 'ġ', 'z', 'ṛ', 'f'],
  Gujr: ['z', 'f'],
  Orya: ['ṛ', 'ṛh', 'ẏ'],
  Taml: [],
  Telu: [],
  Knda: ['z', 'f'],
  Mlym: [],
};

/** Letters written differently from "block offset" or "base + nukta". */
const SPECIAL_CONS: Readonly<Record<IndicScript, Partial<Record<Cons, string>>>> = {
  Deva: {},
  Beng: {},
  Guru: { ś: '\u0a38\u0a3c', ḷ: '\u0a32\u0a3c', ṛ: '\u0a5c' },
  Gujr: {},
  Orya: { ẏ: '\u0b5f' },
  // Tamil writes f and z with the aytham before pa / ja.
  Taml: { f: '\u0b83\u0baa', z: '\u0b83\u0b9c' },
  Telu: {},
  Knda: { ḻ: '\u0cde' },
  Mlym: {},
};

/** Next-best consonant when a script lacks one. Chains end at a letter every script has. */
export const CONS_FALLBACK: Readonly<Partial<Record<Cons, Cons>>> = {
  q: 'k',
  'k͟h': 'kh',
  ġ: 'g',
  z: 'j',
  ṛ: 'ḍ',
  ṛh: 'ḍh',
  f: 'ph',
  ẏ: 'y',
  ṉ: 'n',
  ṟ: 'r',
  ḻ: 'ḷ',
  ḷ: 'l',
  ṣ: 'ś',
  v: 'b',
  kh: 'k',
  g: 'k',
  gh: 'g',
  ch: 'c',
  jh: 'j',
  ṭh: 'ṭ',
  ḍ: 'ṭ',
  ḍh: 'ḍ',
  th: 't',
  d: 't',
  dh: 'd',
  ph: 'p',
  b: 'p',
  bh: 'b',
};

/** Vowels a script cannot write; they fall back through VOWEL_FALLBACK. */
const MISSING_VOWELS: Readonly<Record<IndicScript, readonly Vowel[]>> = {
  Deva: [],
  Beng: ['e', 'o', 'ae', 'aw'],
  Guru: ['R', 'RR', 'L', 'LL', 'e', 'o', 'ae', 'aw'],
  Gujr: ['e', 'o'],
  Orya: ['e', 'o', 'ae', 'aw'],
  Taml: ['R', 'RR', 'L', 'LL', 'ae', 'aw'],
  Telu: ['ae', 'aw'],
  Knda: ['ae', 'aw'],
  Mlym: ['ae', 'aw'],
};

/**
 * Vowel fallback: a replacement vowel, or a consonant + vowel sequence for
 * vocalic r/l (written ਰਿ in Gurmukhi, ரு in Tamil).
 */
export function vowelFallback(script: IndicScript, v: Vowel): Vowel | readonly [Cons, Vowel] {
  switch (v) {
    case 'e':
    case 'ae':
      return 'E';
    case 'o':
    case 'aw':
      return 'O';
    case 'RR':
      return 'R';
    case 'LL':
      return 'L';
    case 'R':
      return ['r', script === 'Taml' ? 'u' : 'i'];
    case 'L':
      return ['l', 'i'];
    default:
      return v;
  }
}

/** Modifiers a script lacks. */
const MISSING_MODS: Readonly<Record<IndicScript, readonly Mod[]>> = {
  Deva: [],
  Beng: ['om'],
  Guru: ['avagraha', 'om'],
  Gujr: [],
  Orya: ['om'],
  Taml: ['anusvara', 'candrabindu', 'avagraha'],
  Telu: ['om'],
  Knda: ['candrabindu', 'om'],
  Mlym: ['candrabindu', 'om'],
};

export interface ScriptInfo {
  base: number;
  missingCons: ReadonlySet<Cons>;
  nuktaCons: ReadonlySet<Cons>;
  special: Partial<Record<Cons, string>>;
  missingVowels: ReadonlySet<Vowel>;
  missingMods: ReadonlySet<Mod>;
}

const BASES: Readonly<Record<IndicScript, number>> = {
  Deva: 0x0900,
  Beng: 0x0980,
  Guru: 0x0a00,
  Gujr: 0x0a80,
  Orya: 0x0b00,
  Taml: 0x0b80,
  Telu: 0x0c00,
  Knda: 0x0c80,
  Mlym: 0x0d00,
};

const INFO: ReadonlyMap<IndicScript, ScriptInfo> = new Map(
  (Object.keys(BASES) as IndicScript[]).map((s) => [
    s,
    {
      base: BASES[s],
      missingCons: new Set(MISSING_CONS[s]),
      nuktaCons: new Set(NUKTA_CONS[s]),
      special: SPECIAL_CONS[s],
      missingVowels: new Set(MISSING_VOWELS[s]),
      missingMods: new Set(MISSING_MODS[s]),
    },
  ]),
);

export function scriptInfo(script: IndicScript): ScriptInfo {
  return INFO.get(script)!;
}

/** Whether `script` can write consonant `k` directly (as a letter, base + nukta, or a special sequence). */
export function hasCons(info: ScriptInfo, k: Cons): boolean {
  if (info.special[k] !== undefined) return true;
  if (NUKTA_BASE[k] !== undefined) return info.nuktaCons.has(k);
  return !info.missingCons.has(k);
}

/** Text for a consonant the script has (see hasCons). */
export function consText(info: ScriptInfo, k: Cons): string {
  const special = info.special[k];
  if (special !== undefined) return special;
  const base = NUKTA_BASE[k];
  if (base !== undefined) return consText(info, base) + String.fromCodePoint(info.base + OFF.nukta);
  return String.fromCodePoint(info.base + CONS_OFFSET.get(k)!);
}

/** Malayalam chillu letters: the vowel-less form used at the end of a word. */
export const MLYM_CHILLU: Readonly<Partial<Record<Cons, string>>> = {
  ṇ: '\u0d7a',
  n: '\u0d7b',
  r: '\u0d7c',
  l: '\u0d7d',
  ḷ: '\u0d7e',
  k: '\u0d7f',
};

/** Aspirated consonant → its unaspirated partner (for gemination: ddh, cch, ਦੁੱਧ). */
export const UNASPIRATED: Readonly<Partial<Record<Cons, Cons>>> = {
  kh: 'k',
  gh: 'g',
  ch: 'c',
  jh: 'j',
  ṭh: 'ṭ',
  ḍh: 'ḍ',
  th: 't',
  dh: 'd',
  ph: 'p',
  bh: 'b',
  'k͟h': 'k',
  ṛh: 'ṛ',
};

export const NASALS: ReadonlySet<Cons> = new Set<Cons>(['ṅ', 'ñ', 'ṇ', 'n', 'ṉ', 'm']);
export const LABIALS: ReadonlySet<Cons> = new Set<Cons>(['p', 'ph', 'b', 'bh', 'm', 'f']);

/** Place of articulation, used to pick the nasal that replaces an anusvara (Tamil). */
export function homorganicNasal(next: Cons | undefined): Cons {
  switch (next) {
    case 'k':
    case 'kh':
    case 'g':
    case 'gh':
      return 'ṅ';
    case 'c':
    case 'ch':
    case 'j':
    case 'jh':
      return 'ñ';
    case 'ṭ':
    case 'ṭh':
    case 'ḍ':
    case 'ḍh':
      return 'ṇ';
    case 't':
    case 'th':
    case 'd':
    case 'dh':
      return 'n';
    default:
      return 'm';
  }
}
