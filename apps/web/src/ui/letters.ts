/** Text as a reader sees it, letter by letter: a Devanagari letter keeps its vowel sign and the consonants joined to it. */
const LETTER = /(?:[\u0915-\u0939\u0958-\u095f]\u093c?\u094d)*[\u0904-\u0939\u0958-\u0961]\u093c?[\u0900-\u0903\u093a\u093b\u093e-\u094d\u0951-\u0957\u0962\u0963]*|./gsu;

export const letters = (text: string): string[] => text.match(LETTER) ?? [];

/** About how wide a letter is beside an English one in the fonts names are shown in (Patrick Hand, Baloo 2). */
export function letterWidth(letter: string): number {
  if (!/[\u0900-\u097f]/.test(letter)) return 1;
  const bases = letter.replace(/[^\u0904-\u0939\u0958-\u0961]/g, '').length;
  const joined = Math.max(0, bases - 1);
  return 1.45 + joined * 0.6 + (/[\u093e\u093f\u0940\u0949-\u094c]/.test(letter) ? 0.55 : 0);
}

export const textWidth = (text: string): number => letters(text).reduce((n, x) => n + letterWidth(x), 0);
