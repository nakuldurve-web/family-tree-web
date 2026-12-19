/**
 * The legacy "tooltip" column mixed several things: the site's placeholder
 * sentence, bare generation numbers, contact details and free text (usually
 * the town a person lives in).
 */

export interface TooltipParts {
  /** Why the whole tooltip was dropped, if it was. */
  dropped?: 'empty' | 'placeholder' | 'generation-number' | 'generation-label';
  /** The placeholder sentence was present (and removed). */
  hadPlaceholder: boolean;
  emails: string[];
  phones: string[];
  /** What is left once the above is taken out; '' when nothing. */
  rest: string;
}

/** The sentence the legacy site showed when no tooltip had been entered. */
const PLACEHOLDER_RE = /to\s+enter\s+tooltip\s+data\s+here.*?report\s+correction(?:\s+on\s+top\s+right)?\.?/is;

export function isTooltipPlaceholder(text: string): boolean {
  const t = text.trim();
  return t !== '' && t.replace(PLACEHOLDER_RE, '').trim() === '';
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const PHONE_CANDIDATE_RE = /(?:\+|\()?\d[\d\s().-]{5,}\d/g;
const DATE_LIKE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/;
const YEAR_RANGE = /^\d{4}\s*[-–]\s*\d{4}$/;

function cleanRest(s: string): string {
  return s
    .replace(/\s*([,;|/])\s*(?:[,;|/]\s*)+/g, '$1 ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:|/\-–—]+|[\s,;:|/\-–—]+$/g, '')
    .trim();
}

export function classifyTooltip(text: string, ownKey?: string): TooltipParts {
  const out: TooltipParts = { hadPlaceholder: false, emails: [], phones: [], rest: '' };
  let t = (text ?? '').trim();
  if (t === '') return { ...out, dropped: 'empty' };
  if (PLACEHOLDER_RE.test(t)) {
    out.hadPlaceholder = true;
    t = t.replace(PLACEHOLDER_RE, ' ').trim();
    if (t === '') return { ...out, dropped: 'placeholder' };
  }
  if (/^\d{1,2}$/.test(t)) return { ...out, dropped: 'generation-number' };
  if (/^generation[_ ]?\d+$/i.test(t) || (ownKey !== undefined && t === ownKey && /^generation/i.test(t))) {
    return { ...out, dropped: 'generation-label' };
  }
  t = t.replace(EMAIL_RE, (m) => {
    if (!out.emails.includes(m)) out.emails.push(m);
    return ' , ';
  });
  t = t.replace(PHONE_CANDIDATE_RE, (m) => {
    const s = m.trim();
    const digits = s.replace(/\D/g, '').length;
    if (digits < 8 || digits > 15 || DATE_LIKE.test(s) || YEAR_RANGE.test(s)) return m;
    const phone = s.replace(/\s+/g, ' ');
    if (!out.phones.includes(phone)) out.phones.push(phone);
    return ' , ';
  });
  out.rest = cleanRest(t);
  return out;
}
