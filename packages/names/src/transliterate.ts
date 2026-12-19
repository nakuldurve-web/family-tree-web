/**
 * Transliteration between the nine Indic scripts and Latin.
 *
 * Implemented in plain TypeScript rather than by calling
 * `@indic-transliteration/sanscript` at runtime: sanscript 2.x compiles a
 * WebAssembly module synchronously when it is imported, which Cloudflare
 * Workers forbid, and this package must run in the Worker, the browser and
 * React Native. The scheme names (SCRIPT_SCHEMES) and the IAST output follow
 * sanscript, and the tests cross-check against it.
 */
import { parseIndic, parseLatin } from './indic/phones';
import { renderCasual, renderIast, renderIndic } from './indic/render';
import { canonicalScript, isIndicScript } from './scripts';

/** Whether `transliterate(text, from, to)` converts anything (rather than returning the input). */
export function canTransliterate(from: string, to: string): boolean {
  const f = canonicalScript(from);
  const t = canonicalScript(to);
  if (f === t) return false;
  return (isIndicScript(f) || f === 'Latn') && (isIndicScript(t) || t === 'Latn');
}

/**
 * Transliterate between ISO 15924 scripts.
 * - Indic → Indic: letter for letter through a shared phone model; letters the
 *   target lacks are approximated (ख → க in Tamil).
 * - Indic → Latn: casual romanisation as people write names ("Joshi",
 *   "Kulkarni", "Chitnis"), see `romanize`.
 * - Latn → Indic: best effort from lower-cased ITRANS (IAST letters also read).
 * - Anything else (same script, unknown codes, other scripts): the input unchanged.
 * Characters that are not in the source script pass through.
 */
export function transliterate(text: string, from: string, to: string): string {
  const f = canonicalScript(from);
  const t = canonicalScript(to);
  if (!canTransliterate(f, t)) return text;
  if (f === 'Latn') return isIndicScript(t) ? renderIndic(parseLatin(text), t, { fromLatin: true }) : text;
  if (t === 'Latn') return renderCasual(parseIndic(text));
  return isIndicScript(t) ? renderIndic(parseIndic(text), t) : text;
}

export type RomanizeStyle = 'casual' | 'iast';

/**
 * Latin form of Indic text (any of the nine scripts; other characters pass through).
 * - 'casual' (default): via IAST, then c → ch, ch → chh, ś/ṣ → sh, ṛ → ri,
 *   nasals → n (m before p/b/m and at the end of a word), dots and vowel
 *   length dropped, schwa deletion for Devanagari, Bengali, Gurmukhi,
 *   Gujarati and Odia, "th" for the dental t in South Indian scripts, words
 *   capitalised.
 * - 'iast': scholarly IAST without schwa deletion (कुलकर्णी → kulakarṇī).
 */
export function romanize(text: string, style: RomanizeStyle = 'casual', opts: { capitalise?: boolean } = {}): string {
  const phones = parseIndic(text);
  return style === 'iast' ? renderIast(phones) : renderCasual(phones, opts);
}
