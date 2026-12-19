/**
 * GEDCOM line syntax (shared by 5.5.1 and 7.0): `level [@xref@] TAG [payload]`.
 *
 * Reading merges CONT (new line) and CONC (no separator; 5.5.1 only, tolerated
 * in 7.0) into the payload and undoes "@@" escaping: 7.0 doubles only a
 * leading "@", 5.5.1 doubles every "@". Writing does the reverse and, for
 * 5.5.1, splits long payloads with CONC (never at a space, since some readers
 * trim line ends).
 */
import type { GedcomVersion } from '../types';

export interface GedNode {
  level: number;
  xref?: string;
  tag: string;
  /** Payload with CONT/CONC merged and escapes removed. Pointers keep their "@…@" form. */
  value: string;
  /** The payload was a pointer, not text that happens to read "@…@" once unescaped. */
  pointer?: true;
  children: GedNode[];
  /** 1-based line number in the input. */
  line: number;
}

interface RawLine {
  level: number;
  xref?: string;
  tag: string;
  value: string;
  line: number;
}

const LINE_RE = /^\s*(\d{1,2})(?:\s+(@[^@\s][^@]*@))?\s+([A-Za-z0-9_]+)(?: (.*))?$/;
const POINTER_RE = /^@[^@#\s][^@]*@$/;

export function isPointer(value: string): boolean {
  return POINTER_RE.test(value) && value !== '@VOID@';
}

/** The node's payload is a pointer (not @VOID@). */
export function pointerOf(n: GedNode | undefined): string | undefined {
  return n?.pointer === true && n.value !== '@VOID@' ? n.value : undefined;
}

function unescapeValue(v: string, version: GedcomVersion): string {
  if (POINTER_RE.test(v)) return v;
  if (version === '5.5.1') return v.replace(/@@/g, '@');
  return v.startsWith('@@') ? v.slice(1) : v;
}

export interface ParsedGedcom {
  records: GedNode[];
  version: GedcomVersion;
  /** Version text as written in HEAD.GEDC.VERS (may be missing or unusual). */
  versionText?: string;
  warnings: string[];
}

/** Version from HEAD.GEDC.VERS: "7.x" reads as 7.0, everything else as 5.5.1. */
function detectVersion(lines: RawLine[]): { version: GedcomVersion; text?: string } {
  let inHead = false;
  let inGedc = false;
  for (const l of lines) {
    if (l.level === 0) {
      if (inHead) break;
      inHead = l.tag === 'HEAD';
      continue;
    }
    if (!inHead) continue;
    if (l.level === 1) inGedc = l.tag === 'GEDC';
    else if (l.level === 2 && inGedc && l.tag === 'VERS') {
      const text = l.value.trim();
      return { version: /^7(\.|$)/.test(text) ? '7.0' : '5.5.1', text };
    }
  }
  return { version: '5.5.1' };
}

export function parseGedcomLines(text: string): ParsedGedcom {
  const warnings: string[] = [];
  const raw: RawLine[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let bad = 0;
  lines.forEach((s, i) => {
    if (s.trim() === '') return;
    const m = LINE_RE.exec(s);
    if (!m) {
      bad++;
      if (bad <= 10) warnings.push(`line ${i + 1} is not a GEDCOM line and was skipped`);
      return;
    }
    const line: RawLine = { level: Number(m[1]), tag: (m[3] as string).toUpperCase(), value: m[4] ?? '', line: i + 1 };
    if (m[2] !== undefined) line.xref = m[2];
    raw.push(line);
  });
  if (bad > 10) warnings.push(`${bad - 10} more lines were not GEDCOM lines and were skipped`);

  const { version, text: versionText } = detectVersion(raw);
  const records: GedNode[] = [];
  const stack: GedNode[] = [];
  let jumps = 0;
  for (const l of raw) {
    const value = unescapeValue(l.value, version);
    if (l.tag === 'CONT' || l.tag === 'CONC') {
      const target = stack[l.level - 1];
      if (target && stack.length >= l.level) {
        target.value += (l.tag === 'CONT' ? '\n' : '') + value;
        continue;
      }
    }
    let level = l.level;
    if (level > stack.length) {
      jumps++;
      level = stack.length;
    }
    const node: GedNode = { level, tag: l.tag, value, children: [], line: l.line };
    if (l.xref !== undefined) node.xref = l.xref;
    if (POINTER_RE.test(l.value)) node.pointer = true;
    stack.length = level;
    if (level === 0) records.push(node);
    else (stack[level - 1] as GedNode).children.push(node);
    stack.push(node);
  }
  if (jumps) warnings.push(`${jumps} line(s) skipped a level; they were attached to the line above`);
  return { records, version, ...(versionText !== undefined ? { versionText } : {}), warnings };
}

// ───────────────────────────── Writing ─────────────────────────────

export interface OutNode {
  tag: string;
  value?: string;
  /** The value is a pointer ("@I1@") and must not be escaped. */
  pointer?: boolean;
  xref?: string;
  children?: OutNode[];
}

/** Builds a node; `undefined`/empty children are dropped so callers can write conditional lists. */
export function node(tag: string, value?: string, children?: Array<OutNode | undefined | false>): OutNode {
  const n: OutNode = { tag };
  if (value !== undefined && value !== '') n.value = value;
  const kids = (children ?? []).filter((c): c is OutNode => !!c);
  if (kids.length) n.children = kids;
  return n;
}

export function pointerNode(tag: string, xref: string, children?: Array<OutNode | undefined | false>): OutNode {
  return { ...node(tag, undefined, children), value: xref, pointer: true };
}

function escapeValue(v: string, version: GedcomVersion): string {
  if (version === '5.5.1') return v.replace(/@/g, '@@');
  return v.startsWith('@') ? `@${v}` : v;
}

/** 5.5.1 allows 255 characters per line; payload chunks stay well below that once escaped. */
const CONC_CHUNK = 200;

/**
 * Splits unescaped text into CONC pieces (escaping happens per piece, so an
 * "@@" pair is never torn apart). Pieces never start or end with a space,
 * which some readers trim, and never split a surrogate pair.
 */
function concChunks(s: string): string[] {
  const out: string[] = [];
  let rest = s;
  const escapedLength = (t: string): number => t.length + (t.match(/@/g)?.length ?? 0);
  while (escapedLength(rest) > CONC_CHUNK) {
    let cut = 0;
    for (let len = 0; cut < rest.length; cut++) {
      len += rest[cut] === '@' ? 2 : 1;
      if (len > CONC_CHUNK) break;
    }
    const max = cut;
    while (cut > 1 && (rest[cut - 1] === ' ' || rest[cut] === ' ' || /[\uD800-\uDBFF]/.test(rest[cut - 1] as string))) cut--;
    if (cut <= 1) {
      cut = max;
      if (/[\uD800-\uDBFF]/.test(rest[cut - 1] as string)) cut--;
    }
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

export function writeGedcom(nodes: OutNode[], version: GedcomVersion): string {
  const out: string[] = [];
  const emit = (n: OutNode, level: number): void => {
    const head = `${level}${n.xref ? ` ${n.xref}` : ''} ${n.tag}`;
    if (n.value === undefined || n.value === '') {
      out.push(head);
    } else if (n.pointer) {
      out.push(`${head} ${n.value}`);
    } else {
      const lines = n.value.split(/\r\n|\r|\n/);
      lines.forEach((text, i) => {
        const chunks = version === '5.5.1' ? concChunks(text) : [text];
        chunks.forEach((raw, j) => {
          const c = escapeValue(raw, version);
          const prefix = i === 0 && j === 0 ? head : `${level + 1} ${j === 0 ? 'CONT' : 'CONC'}`;
          out.push(c === '' ? prefix : `${prefix} ${c}`);
        });
      });
    }
    for (const c of n.children ?? []) emit(c, level + 1);
  };
  for (const n of nodes) emit(n, 0);
  return `${out.join('\n')}\n`;
}

// ───────────────────────────── Reading helpers ─────────────────────────────

export function child(n: GedNode, tag: string): GedNode | undefined {
  return n.children.find((c) => c.tag === tag);
}

export function childrenOf(n: GedNode, tag: string): GedNode[] {
  return n.children.filter((c) => c.tag === tag);
}

export function childValue(n: GedNode, tag: string): string | undefined {
  const c = child(n, tag);
  return c ? c.value : undefined;
}
