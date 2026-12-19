/**
 * Splitting a text into pieces that each fit a byte budget once JSON-escaped
 * inside a string, for `snapshot-chunk` messages. Pieces end on code point
 * boundaries: a surrogate pair is never split, so every piece is as well formed
 * as the text and survives UTF-8 encoding unchanged.
 */

/** The most bytes one code point costs inside a JSON string (`\u0001`, or a lone surrogate as `\udXXX`). */
export const MAX_ESCAPED_CODE_POINT = 6;

/**
 * UTF-8 bytes the code point starting at `s[i]` costs inside a JSON string as
 * JSON.stringify writes it, and how many UTF-16 units it spans.
 */
function costAt(s: string, i: number): [bytes: number, units: number] {
  const c = s.charCodeAt(i);
  if (c === 0x22 || c === 0x5c) return [2, 1]; // \" \\
  if (c < 0x20) return [c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d ? 2 : 6, 1]; // \n … or \u00XX
  if (c < 0x80) return [1, 1];
  if (c < 0x800) return [2, 1];
  if (c >= 0xd800 && c <= 0xdbff) {
    const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
    if (d >= 0xdc00 && d <= 0xdfff) return [4, 2];
    return [6, 1]; // lone high surrogate, escaped as \udXXX
  }
  if (c >= 0xdc00 && c <= 0xdfff) return [6, 1]; // lone low surrogate
  return [3, 1];
}

/** UTF-8 length of `s` once escaped inside a JSON string (without the quotes). */
export function escapedLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; ) {
    const [bytes, units] = costAt(s, i);
    n += bytes;
    i += units;
  }
  return n;
}

/**
 * Splits `text` greedily into non-empty pieces whose escaped length is at most
 * `budget` bytes each, never inside a surrogate pair. Each piece is maximal: the
 * next code point would not fit.
 */
export function splitJsonText(text: string, budget: number): string[] {
  if (!Number.isInteger(budget) || budget < MAX_ESCAPED_CODE_POINT) {
    throw new RangeError(`budget must be an integer of at least ${MAX_ESCAPED_CODE_POINT} bytes`);
  }
  const pieces: string[] = [];
  let start = 0;
  let used = 0;
  for (let i = 0; i < text.length; ) {
    const [bytes, units] = costAt(text, i);
    if (used + bytes > budget) {
      pieces.push(text.slice(start, i));
      start = i;
      used = 0;
    }
    used += bytes;
    i += units;
  }
  if (start < text.length) pieces.push(text.slice(start));
  return pieces;
}

/** True when `s` holds no lone surrogate (String.prototype.isWellFormed, which older runtimes lack). */
export function isWellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c >= 0xdc00) return false;
    const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
    if (d < 0xdc00 || d > 0xdfff) return false;
    i++;
  }
  return true;
}
