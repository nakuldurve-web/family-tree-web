import { describe, expect, it } from 'vitest';
import { formatImportReport, type ImportReport } from '../src';
import { emptyReport } from '../src/internal/report';

describe('formatImportReport', () => {
  it('renders every section, with "none" for empty lists', () => {
    const md = formatImportReport(emptyReport('gedcom'));
    expect(md).toMatch(/^# GEDCOM import report\n/);
    for (const h of ['## Counts', '## Merged duplicates', '## Dropped placeholders', '## Inferred sexes', '## Sex unknown', '## Stored middle names', '## Warnings', '## Row accounting']) {
      expect(md).toContain(h);
    }
    expect(md.match(/^- none$/gm)).toHaveLength(6);
    expect(md).toContain('personal data');
  });

  it('escapes Markdown in names and keys', () => {
    const r: ImportReport = {
      ...emptyReport('legacy-xlsx'),
      warnings: ['a *bold* | pipe [link](x) <b>'],
      rows: [{ source: 'Main', row: 2, ref: 'a|b`c', outcome: 'person', ids: ['p1'], detail: 'line\nbreak' }],
    };
    const md = formatImportReport(r, { title: 'My #1 tree' });
    expect(md).toMatch(/^# My \\#1 tree/);
    expect(md).toContain('- a \\*bold\\* \\| pipe \\[link\\](x) \\<b\\>');
    expect(md).toContain("| Main | 2 | `a/b'c` | person | 1 | line break |");
  });
});
