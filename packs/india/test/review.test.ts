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
import { INDIA_VARIANTS, examplePath, indiaPack, noteConfidence, reviewRows, reviewTableMarkdown, ruleConfidence } from '../src/index';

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

describe('ruleConfidence', () => {
  it('reads the structured review field, with variant fallback', () => {
    const rule = { pattern: 'F', terms: { mr: 'x', hi: 'y', 'en-IN': 'z' }, review: { status: 'draft' as const, confidence: { mr: 'low' as const, hi: 'medium' as const, 'en-IN': 'high' as const } } };
    expect(ruleConfidence(rule, 'mr')).toBe('low');
    expect(ruleConfidence(rule, 'india/hi')).toBe('medium');
    expect(ruleConfidence(rule, 'en-IN')).toBe('high');
    expect(ruleConfidence({ ...rule, review: { status: 'draft', confidence: { en: 'low' } } }, 'en-IN')).toBe('low');
  });

  it('falls back to the note convention when the review field does not say (old packs stay readable)', () => {
    const note = 'needs native-speaker review (mr: low; hi: medium): text';
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' }, note }, 'mr')).toBe('low');
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' }, note, review: { status: 'draft', confidence: { hi: 'high' } } }, 'mr')).toBe('low');
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' }, note, review: { status: 'draft', confidence: { mr: 'high' } } }, 'mr')).toBe('high');
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' } }, 'mr')).toBe('high');
  });

  it('a disputed rule without a level for the variant is low', () => {
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' }, review: { status: 'disputed' } }, 'mr')).toBe('low');
    expect(ruleConfidence({ pattern: 'F', terms: { mr: 'x' }, review: { status: 'reviewed' } }, 'mr')).toBe('high');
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
    // Link kinds apply to parent, child and sibling steps ("B~step" is a stepbrother), never to spouse steps.
    expect(() => examplePath({ pattern: 'H~step', terms: { en: 'x' } })).toThrow(/applies only to parent, child and sibling steps/);
  });

  it('gives qualified steps the link kind, half flag or union status the qualifier asks for', () => {
    const ex = (pattern: string) => examplePath({ pattern, terms: { en: 'x' } }).steps;
    expect(ex('F~step')).toEqual([{ code: 'F', link: 'step', personId: 'p1' }]);
    expect(ex('Par~nonbirth.Ch~dattak').map((s) => [s.code, s.link])).toEqual([['P', 'adoptive'], ['C', 'dattak']]);
    expect(ex('eB~half')).toEqual([{ code: 'B', age: 'e', link: 'birth', half: true, personId: 'p1' }]);
    expect(ex('Sib~full')[0]).toMatchObject({ code: 'Sb', half: false });
    expect(ex('H~former.W~current.Sp~widowed').map((s) => s.unionStatus)).toEqual(['divorced', 'current', 'widowed']);
    // Groups: the first alternative, with its own qualifier or the group's.
    expect(ex('(F~step|M~adoptive)')[0]).toMatchObject({ code: 'F', link: 'step' });
    expect(ex('(B|Z)~half')[0]).toMatchObject({ code: 'B', half: true });
    expect(ex(' F ~ step . W ')).toEqual([{ code: 'F', link: 'step', personId: 'p1' }, { code: 'W', link: 'union', personId: 'p2' }]);
    // Unqualified steps stay as generic as before: birth links, no union status, not marked half.
    expect(ex('F.B.W')).toEqual([
      { code: 'F', link: 'birth', personId: 'p1' },
      { code: 'B', age: 'u', link: 'birth', personId: 'p2' },
      { code: 'W', link: 'union', personId: 'p3' },
    ]);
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
    expect(parF?.cells.hi).toMatchObject({ term: null, ruleIndex: null, confidence: null, description: 'माता/पिता का पिता' });
  });

  it('glosses qualifiers in the meaning', () => {
    const meaning = (pattern: string) => rows.find((r) => r.pattern === pattern)?.meaning;
    expect(meaning('F~step')).toBe('father [step link]');
    expect(meaning('B~half')).toBe('brother [half]');
    expect(meaning('H~former')).toBe('husband [former marriage]');
    expect(meaning('H~former.S')).toBe("husband's son [husband: former marriage]");
    expect(meaning('H~current.W~current')).toBe("husband's wife [husband: current marriage; wife: current marriage]");
    expect(meaning('F.B.S')).toBe("father's brother's son");
  });

  it('takes confidence from the structured review field', () => {
    const fZH = rows.find((r) => r.pattern === 'F.Z.H');
    expect(indiaPack.kinship.rules[fZH?.index ?? -1]?.review?.confidence).toMatchObject({ mr: 'low', hi: 'high' });
    expect(fZH?.cells.mr?.confidence).toBe('low');
    for (const row of rows) {
      for (const variant of INDIA_VARIANTS) {
        const cell = row.cells[variant];
        if (cell?.ruleIndex == null) continue;
        expect(cell.confidence).toBe(indiaPack.kinship.rules[cell.ruleIndex]?.review?.confidence?.[variant]);
      }
    }
  });

  it('marks rules whose review status is not draft', () => {
    const one: CulturePack = {
      ...indiaPack,
      variants: [{ id: 'en', label: { en: 'English' }, locale: 'en', calendar: 'gregorian', script: 'Latn', direction: 'ltr' }],
      kinship: {
        rules: [
          { pattern: 'F', terms: { en: 'father' }, review: { status: 'reviewed', confidence: { en: 'high' } } },
          { pattern: 'M', terms: { en: 'mother' }, review: { status: 'disputed', confidence: { en: 'medium' } } },
          { pattern: 'S', terms: { en: 'son' }, review: { status: 'draft', confidence: { en: 'medium' } } },
        ],
        fallback: { words: { en: { F: 'father', M: 'mother', S: 'son' } }, possessive: { en: "{owner}'s {thing}" }, self: { en: 'you' } },
      },
    };
    const table = reviewTableMarkdown(one);
    expect(table).toContain('| 1 | `F` | father | father | high (reviewed) |  |');
    expect(table).toContain('| 2 | `M` | mother | mother | medium (disputed) |  |');
    expect(table).toContain('| 3 | `S` | son | son | medium |  |');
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

  it('explains review metadata, qualifiers and age-generalized overrides, and drops the limitations fixed this round', () => {
    const doc = readFileSync(REVIEW_PATH, 'utf8');
    for (const fixed of [
      'Link kind is not visible to rules',
      '**Half-siblings** get the same terms as full siblings',
      'Union status is not visible to rules',
      'match the exact path',
      'Known gaps: a **widow**',
      'A proper fix needs gender-aware templates',
      'Confidence lives in each rule\'s `note`',
      // Fixed in review: sibling link qualifiers and per-word agreement.
      '**Step-siblings recorded through a step link.**',
      '**Agreement follows the step, not the word.**',
      'the table\'s संतान के संतान should read',
    ]) {
      expect(doc, fixed).not.toContain(fixed);
    }
    for (const topic of ['`review`', '`F~step`', '`Sib~half`', '`H~former`', '`H~widowed`', '`F.Z`', '`F.eZ`', '`F.yZ`', 'latest-husband', 'linkKinds', 'dattak', '`B~step`', '`H~former.W~former`', '"gender"']) {
      expect(doc, topic).toContain(topic);
    }
  });

  it('lists every rule path and term', () => {
    const doc = readFileSync(REVIEW_PATH, 'utf8');
    for (const rule of indiaPack.kinship.rules) {
      expect(doc).toContain(`\`${rule.pattern}\``);
      for (const term of Object.values(rule.terms)) expect(doc).toContain(term);
    }
  });
});
