/**
 * The review helpers, the "no dead rule" guarantee, and REVIEW.md staying in
 * sync with pack.json. To regenerate the table after editing pack.json:
 *   UPDATE_REVIEW=1 pnpm --filter @ft/pack-india test
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchPattern, termForPath } from '@ft/kinship';
import type { CulturePack } from '@ft/packs';
import { INDIA_VARIANTS, examplePath, indiaPack, noteConfidence, reviewRows, reviewTableMarkdown } from '../src/index';

const REVIEW_PATH = fileURLToPath(new URL('../REVIEW.md', import.meta.url));
const BEGIN = '<!-- BEGIN GENERATED TABLE -->';
const END = '<!-- END GENERATED TABLE -->';

describe('noteConfidence', () => {
  it.each([
    [undefined, 'mr', 'high'],
    ['Address words vary by family.', 'mr', 'high'],
    ['needs native-speaker review (mr: low): text', 'mr', 'low'],
    ['needs native-speaker review (mr: low): text', 'hi', 'high'],
    ['needs native-speaker review (hi: medium; mr: low; en-IN: medium): text', 'en-IN', 'medium'],
    ['needs native-speaker review (hi: medium; mr: low): text', 'india/mr', 'low'],
    ['needs native-speaker review', 'hi', 'low'],
    ['needs native-speaker review: no list', 'mr', 'low'],
    ['Needs native-speaker review (mr: medium)', 'mr', 'medium'],
    // A level that is not high/medium/low for a listed variant is a typo; the note still flags the term.
    ['needs native-speaker review (mr: unsure)', 'mr', 'low'],
    ['needs native-speaker review (mr: unsure)', 'hi', 'high'],
    ['needs native-speaker review (mr: high): confirmed', 'mr', 'high'],
  ] as const)('%j for %s → %s', (note, variant, expected) => {
    expect(noteConfidence(note, variant)).toBe(expected);
  });
});

describe('examplePath', () => {
  it('builds the most generic concrete path for a pattern', () => {
    const p = examplePath({ pattern: 'Par.eSib.Spo', when: { viewerSex: 'female' }, terms: { en: 'x' } });
    expect(p.steps.map((s) => [s.code, s.age])).toEqual([
      ['P', undefined],
      ['Sb', 'e'],
      ['Sp', undefined],
    ]);
    expect(p.viewerSex).toBe('female');
    expect(p.targetSex).toBe('unknown');
    expect(examplePath({ pattern: 'F.B', terms: { en: 'x' } })).toMatchObject({ viewerSex: 'unknown', targetSex: 'male' });
    expect(examplePath({ pattern: 'M.Z', terms: { en: 'x' } }).steps[1]).toMatchObject({ code: 'Z', age: 'u' });
    expect(examplePath({ pattern: '(F|M).*', terms: { en: 'x' } }).steps.map((s) => s.code)).toEqual(['F', 'P']);
    expect(examplePath({ pattern: 'W', when: { targetSex: 'other' }, terms: { en: 'x' } }).targetSex).toBe('other');
  });

  it('rejects invalid patterns', () => {
    expect(() => examplePath({ pattern: 'F..M', terms: { en: 'x' } })).toThrow(/invalid pattern/);
  });

  it('every pack rule matches its own example', () => {
    for (const rule of indiaPack.kinship.rules) expect(matchPattern(rule.pattern, examplePath(rule).steps), rule.pattern).toBe(true);
  });
});

describe('no dead rules', () => {
  it('each rule wins its own example path for every variant it has a term for', () => {
    // A rule shadowed by an earlier, more general rule would never be used; ordering bugs show up here.
    indiaPack.kinship.rules.forEach((rule, i) => {
      const path = examplePath(rule);
      for (const [variant, term] of Object.entries(rule.terms)) {
        expect(termForPath(path, indiaPack.kinship, variant)?.term, `rule ${i + 1} ${rule.pattern} (${variant})`).toBe(term);
      }
    });
  });

  it('no two rules share a pattern, condition and variant', () => {
    const seen = new Set<string>();
    for (const rule of indiaPack.kinship.rules) {
      for (const variant of Object.keys(rule.terms)) {
        const key = `${rule.pattern}|${rule.when?.viewerSex ?? ''}|${rule.when?.targetSex ?? ''}|${variant}`;
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
      }
    }
  });
});

describe('reviewRows', () => {
  const rows = reviewRows(indiaPack);

  it('has one row per rule, in order', () => {
    expect(rows.map((r) => r.pattern)).toEqual(indiaPack.kinship.rules.map((r) => r.pattern));
    expect(rows.map((r) => r.index)).toEqual(rows.map((_, i) => i));
  });

  it('agrees with the kinship engine for every variant', () => {
    for (const row of rows) {
      for (const variant of INDIA_VARIANTS) {
        const engine = termForPath(row.path, indiaPack.kinship, variant);
        expect(row.cells[variant]?.term ?? null, `${row.pattern} ${variant}`).toBe(engine?.term ?? null);
      }
    }
  });

  it('records where a term comes from and how sure we are', () => {
    const fEB = rows.find((r) => r.pattern === 'F.eB' && r.condition === '');
    const fB = indiaPack.kinship.rules.findIndex((r) => r.pattern === 'F.B');
    expect(fEB?.cells.mr).toMatchObject({ term: 'काका', ruleIndex: fB, confidence: 'high' });
    expect(fEB?.cells.hi).toMatchObject({ term: 'ताऊ', ruleIndex: fEB?.index });
    const fZH = rows.find((r) => r.pattern === 'F.Z.H');
    expect(fZH?.cells.mr?.confidence).toBe('low');
    expect(fZH?.cells.hi?.confidence).toBe('high');
    expect(fZH?.meaning).toBe("father's sister's husband");
    // No rule: the cell carries the description instead.
    const parF = rows.find((r) => r.pattern === 'Par.F');
    expect(parF?.cells.hi).toMatchObject({ term: null, ruleIndex: null, confidence: null, description: 'माता/पिता के पिता' });
  });

  it('works for a pack with a single English variant', () => {
    const tiny: CulturePack = {
      ...indiaPack,
      variants: [{ id: 'en', label: { en: 'English' }, locale: 'en', calendar: 'gregorian', script: 'Latn', direction: 'ltr' }],
      kinship: {
        rules: [
          { pattern: 'F', terms: { en: 'father' } },
          { pattern: 'F.M', terms: { en: 'grandmother' }, note: 'needs native-speaker review (en: medium): x' },
        ],
        fallback: { words: { en: { F: 'father', M: 'mother' } }, possessive: { en: "{owner}'s {thing}" }, self: { en: 'you' } },
      },
    };
    const table = reviewTableMarkdown(tiny);
    expect(table.split('\n')).toHaveLength(4);
    expect(table).toContain('| 1 | `F` | father | father | high |  |');
    expect(table).toContain("| 2 | `F.M` | father's mother | grandmother | medium | needs native-speaker review (en: medium): x |");
  });
});

describe('REVIEW.md', () => {
  it('contains the generated table, unchanged', () => {
    const table = reviewTableMarkdown(indiaPack);
    const section = (doc: string): { start: number; end: number } => {
      const start = doc.indexOf(BEGIN);
      const end = doc.indexOf(END);
      expect(start, 'REVIEW.md lacks the BEGIN marker').toBeGreaterThanOrEqual(0);
      expect(end, 'REVIEW.md lacks the END marker').toBeGreaterThan(start);
      return { start: start + BEGIN.length, end };
    };
    let doc = readFileSync(REVIEW_PATH, 'utf8');
    if (process.env.UPDATE_REVIEW === '1') {
      const { start, end } = section(doc);
      doc = `${doc.slice(0, start)}\n${table}\n${doc.slice(end)}`;
      writeFileSync(REVIEW_PATH, doc);
    }
    const { start, end } = section(doc);
    expect(doc.slice(start, end).trim()).toBe(table);
  });

  it('starts with the native-speaker review warning', () => {
    const doc = readFileSync(REVIEW_PATH, 'utf8');
    expect(doc.slice(0, 600)).toMatch(/native-speaker review before launch/i);
  });

  it('lists every rule path and term', () => {
    const doc = readFileSync(REVIEW_PATH, 'utf8');
    for (const rule of indiaPack.kinship.rules) {
      expect(doc).toContain(`\`${rule.pattern}\``);
      for (const term of Object.values(rule.terms)) expect(doc).toContain(term);
    }
  });
});
