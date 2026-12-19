/**
 * ISO 15924 script codes: the Indic scripts this package transliterates, and
 * detection of a string's script by Unicode block.
 */

/** Indic scripts with built-in transliteration, in Unicode block order. */
export type IndicScript = 'Deva' | 'Beng' | 'Guru' | 'Gujr' | 'Orya' | 'Taml' | 'Telu' | 'Knda' | 'Mlym';

export const INDIC_SCRIPTS: readonly IndicScript[] = ['Deva', 'Beng', 'Guru', 'Gujr', 'Orya', 'Taml', 'Telu', 'Knda', 'Mlym'];

/**
 * ISO 15924 code → scheme name used by `@indic-transliteration/sanscript`.
 * The names are kept identical so data and tests can be cross-checked against
 * that library; the transliteration itself is implemented here in plain
 * TypeScript (see transliterate.ts for why).
 */
export const SCRIPT_SCHEMES: Readonly<Record<IndicScript, string>> = {
  Deva: 'devanagari',
  Beng: 'bengali',
  Guru: 'gurmukhi',
  Gujr: 'gujarati',
  Orya: 'oriya',
  Taml: 'tamil',
  Telu: 'telugu',
  Knda: 'kannada',
  Mlym: 'malayalam',
};

/** First code point of each Indic script's 128-code-point block. The blocks share one ISCII-derived layout. */
export const INDIC_BLOCK_BASE: Readonly<Record<IndicScript, number>> = {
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

const INDIC_SET: ReadonlySet<string> = new Set(INDIC_SCRIPTS);

export function isIndicScript(code: string): code is IndicScript {
  return INDIC_SET.has(code);
}

/** The Indic script whose block contains `cp`, if any. */
export function indicScriptOf(cp: number): IndicScript | undefined {
  if (cp < 0x0900 || cp > 0x0d7f) return undefined;
  return INDIC_SCRIPTS[(cp - 0x0900) >> 7];
}

/**
 * Canonical spelling of a script code: "deva" / "DEVA" → "Deva". ISO 15924
 * codes are title case; callers and imported data are not always careful.
 */
export function canonicalScript(code: string): string {
  const c = code.trim();
  if (c.length !== 4) return c;
  return c[0]!.toUpperCase() + c.slice(1).toLowerCase();
}

/** Unicode ranges by script (non-overlapping, so their order does not matter). */
const RANGES: ReadonlyArray<readonly [number, number, string]> = [
  [0x0041, 0x005a, 'Latn'],
  [0x0061, 0x007a, 'Latn'],
  [0x00c0, 0x024f, 'Latn'],
  [0x1e00, 0x1eff, 'Latn'],
  [0x2c60, 0x2c7f, 'Latn'],
  [0xa720, 0xa7ff, 'Latn'],
  [0xff21, 0xff3a, 'Latn'],
  [0xff41, 0xff5a, 'Latn'],
  [0x0370, 0x03ff, 'Grek'],
  [0x1f00, 0x1fff, 'Grek'],
  [0x0400, 0x052f, 'Cyrl'],
  [0x1c80, 0x1c8f, 'Cyrl'],
  [0x2de0, 0x2dff, 'Cyrl'],
  [0xa640, 0xa69f, 'Cyrl'],
  [0x0530, 0x058f, 'Armn'],
  [0x0590, 0x05ff, 'Hebr'],
  [0xfb1d, 0xfb4f, 'Hebr'],
  [0x0600, 0x06ff, 'Arab'],
  [0x0750, 0x077f, 'Arab'],
  [0x0870, 0x08ff, 'Arab'],
  [0xfb50, 0xfdff, 'Arab'],
  [0xfe70, 0xfeff, 'Arab'],
  [0x0700, 0x074f, 'Syrc'],
  [0x0780, 0x07bf, 'Thaa'],
  [0x07c0, 0x07ff, 'Nkoo'],
  [0x0900, 0x097f, 'Deva'],
  [0xa8e0, 0xa8ff, 'Deva'],
  [0x0980, 0x09ff, 'Beng'],
  [0x0a00, 0x0a7f, 'Guru'],
  [0x0a80, 0x0aff, 'Gujr'],
  [0x0b00, 0x0b7f, 'Orya'],
  [0x0b80, 0x0bff, 'Taml'],
  [0x0c00, 0x0c7f, 'Telu'],
  [0x0c80, 0x0cff, 'Knda'],
  [0x0d00, 0x0d7f, 'Mlym'],
  [0x0d80, 0x0dff, 'Sinh'],
  [0x0e00, 0x0e7f, 'Thai'],
  [0x0e80, 0x0eff, 'Laoo'],
  [0x0f00, 0x0fff, 'Tibt'],
  [0x1000, 0x109f, 'Mymr'],
  [0x10a0, 0x10ff, 'Geor'],
  [0x1c90, 0x1cbf, 'Geor'],
  [0x1100, 0x11ff, 'Hang'],
  [0x3130, 0x318f, 'Hang'],
  [0xa960, 0xa97f, 'Hang'],
  [0xac00, 0xd7af, 'Hang'],
  [0xd7b0, 0xd7ff, 'Hang'],
  [0x1200, 0x139f, 'Ethi'],
  [0x2d80, 0x2ddf, 'Ethi'],
  [0x13a0, 0x13ff, 'Cher'],
  [0x1780, 0x17ff, 'Khmr'],
  [0x1800, 0x18af, 'Mong'],
  [0x3040, 0x309f, 'Hira'],
  [0x30a0, 0x30ff, 'Kana'],
  [0x31f0, 0x31ff, 'Kana'],
  [0xff66, 0xff9f, 'Kana'],
  [0x3100, 0x312f, 'Bopo'],
  [0x31a0, 0x31bf, 'Bopo'],
  [0x2e80, 0x2fdf, 'Hani'],
  [0x3005, 0x3007, 'Hani'],
  [0x3400, 0x4dbf, 'Hani'],
  [0x4e00, 0x9fff, 'Hani'],
  [0xf900, 0xfaff, 'Hani'],
  [0x20000, 0x3134f, 'Hani'],
];

function scriptOfCodePoint(cp: number): string | undefined {
  for (const [lo, hi, s] of RANGES) if (cp >= lo && cp <= hi) return s;
  return undefined;
}

/**
 * Guess the ISO 15924 script of a string: the script with the most letters
 * (by Unicode block; a tie goes to the script that appears first in the
 * text). Han mixed with kana is "Jpan", Han mixed with Hangul is "Kore".
 * Strings without letters of a known script are "Latn".
 */
export function detectScript(text: string): string {
  const counts = new Map<string, number>();
  for (const ch of text) {
    const s = scriptOfCodePoint(ch.codePointAt(0)!);
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  if (counts.size === 0) return 'Latn';
  const han = counts.get('Hani') ?? 0;
  const kana = (counts.get('Hira') ?? 0) + (counts.get('Kana') ?? 0);
  const hangul = counts.get('Hang') ?? 0;
  if (han > 0 && kana > 0) return 'Jpan';
  if (han > 0 && hangul > 0) return 'Kore';
  let best = 'Latn';
  let bestCount = 0;
  for (const [s, n] of counts) {
    if (n > bestCount) {
      best = s;
      bestCount = n;
    }
  }
  return best;
}
