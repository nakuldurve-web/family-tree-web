/**
 * Notes with web addresses (the old site's links and photo albums came in as
 * notes) shown with those addresses as links. Only http and https addresses
 * become links, opened in a new tab without access to this page
 * (rel="noopener noreferrer"); everything else stays plain text, so a
 * "javascript:" or "data:" address in a note can never run.
 */
import type { ReactNode } from 'react';

export type Piece = { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

/** http(s) addresses; the scheme must be at a word start (not inside "xhttps://"). */
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
/** Drops sentence punctuation after an address; a ")" only when it has no "(" in the address. */
export function trimAddress(raw: string): string {
  let s = raw;
  const count = (c: string) => s.split(c).length - 1;
  while (s.length > 0) {
    const last = s[s.length - 1] as string;
    if (last === ')' && count('(') < count(')')) s = s.slice(0, -1);
    else if ('.,;:!?\'"]}>'.includes(last)) s = s.slice(0, -1);
    else break;
  }
  return s;
}

/** The address as a safe link target, or null (only http and https, parsed by URL). */
export function safeHref(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Splits text into plain pieces and http(s) links. */
export function linkify(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    const raw = trimAddress(m[0]);
    const href = safeHref(raw);
    if (!href) continue;
    if (start > at) out.push({ kind: 'text', text: text.slice(at, start) });
    out.push({ kind: 'link', text: raw, href });
    at = start + raw.length;
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) });
  return out;
}

/** A short label for a long address: host and the start of the path. */
function display(text: string): string {
  if (text.length <= 60) return text;
  try {
    const u = new URL(text);
    const rest = `${u.pathname}${u.search}`;
    return `${u.host}${rest.length > 24 ? `${rest.slice(0, 24)}…` : rest}`;
  } catch {
    return `${text.slice(0, 57)}…`;
  }
}

/** Text with its http(s) addresses as links (new tab, no opener, no referrer). */
export function Linkified({ text }: { text: string }): ReactNode {
  return linkify(text).map((p, i) =>
    p.kind === 'text' ? (
      <span key={i}>{p.text}</span>
    ) : (
      <a key={i} href={p.href} target="_blank" rel="noopener noreferrer" className="note-link" title={p.href}>
        {display(p.text)}
      </a>
    ),
  );
}
