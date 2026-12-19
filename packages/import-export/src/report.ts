/**
 * Markdown rendering of an ImportReport, for the family member who checks a
 * migration. The report names people: it is personal data and belongs next
 * to the exported tree, never in a repository or a log.
 */
import type { ImportReport, RowAccount } from './types';

/** Escapes characters that would change the meaning of Markdown inline text. */
function md(s: string): string {
  return s.replace(/\r?\n/g, ' ').replace(/([\\`*_[\]<>|#])/g, '\\$1');
}

function list(items: readonly string[]): string[] {
  return items.length ? items.map((i) => `- ${i}`) : ['- none'];
}

const code = (s: string): string => `\`${s.replace(/`/g, "'").replace(/\|/g, '/').replace(/\r?\n/g, ' ')}\``;

function rowLine(r: RowAccount): string {
  const ref = r.ref ? code(r.ref) : '';
  return `| ${md(r.source)} | ${r.row} | ${ref} | ${r.outcome} | ${r.ids.length} | ${r.detail ? md(r.detail) : ''} |`;
}

export interface FormatReportOptions {
  /** Include the per-row accounting table (default true). */
  rows?: boolean;
  title?: string;
}

export function formatImportReport(report: ImportReport, opts: FormatReportOptions = {}): string {
  const c = report.counts;
  const out: string[] = [];
  out.push(`# ${md(opts.title ?? (report.source === 'gedcom' ? 'GEDCOM import report' : 'Legacy family-site import report'))}`, '');
  out.push(
    '> This report contains personal data (names, notes). Keep it with the exported tree; do not commit it or paste it into public places.',
    '',
  );
  out.push('## Counts', '', '| Item | Count |', '| --- | ---: |');
  const rows: Array<[string, number]> = [
    ['Input rows / records', c.inputRows],
    ['People', c.persons],
    ['Name records', c.names],
    ['Unions', c.unions],
    ['Parent links', c.parentLinks],
    ['Events', c.events],
    ['Places', c.places],
    ['Attributes', c.attributes],
    ['Ties', c.ties],
    ['Merged duplicates', c.merges],
    ['Media items', c.media],
    ['Notes', c.notes],
    ['Middle names left to the naming rule', c.computedMiddleNames],
  ];
  for (const [k, v] of rows) out.push(`| ${k} | ${v} |`);
  out.push('');

  const outcomes = new Map<string, number>();
  for (const r of report.rows) outcomes.set(r.outcome, (outcomes.get(r.outcome) ?? 0) + 1);
  if (outcomes.size) {
    out.push('Row outcomes: ' + [...outcomes].map(([k, v]) => `${k} ${v}`).join(', ') + '.', '');
  }

  out.push('## Merged duplicates', '');
  out.push(...list(report.merges.map((m) => `${md(m.label)}: rows ${m.rows.join(' and ')} (${m.keys.map(code).join(', ')}) — ${md(m.reason)}`)), '');

  out.push('## Dropped placeholders', '');
  out.push(
    ...list(
      report.droppedPlaceholders.map(
        (d) => `${code(d.key)} (${md(d.source)} row ${d.row})${d.childRows.length ? `: rows ${d.childRows.join(', ')} became roots` : ''}`,
      ),
    ),
    '',
  );

  out.push('## Inferred sexes', '', 'Please check these; they come from naming conventions, not from the old data.', '');
  out.push(...list(report.inferredSexes.map((s) => `${md(s.label)}: **${s.sex}** — ${md(s.reasons.join('; '))}`)), '');

  out.push('## Sex unknown', '');
  out.push(...list(report.unknownSexes.map((s) => `${md(s.label)} — ${md(s.reason)}`)), '');

  out.push('## Stored middle names', '', 'Middle names that differ from what the naming rule computes are stored as facts.', '');
  out.push(...list(report.storedMiddleNames.map((m) => `${md(m.label)}: "${md(m.value)}" as ${m.partType} — ${md(m.reason)}`)), '');

  out.push('## Warnings', '');
  out.push(...list(report.warnings.map(md)), '');

  if (opts.rows !== false) {
    out.push('## Row accounting', '', '| Source | Row | Key | Outcome | Records | Detail |', '| --- | ---: | --- | --- | ---: | --- |');
    for (const r of report.rows) out.push(rowLine(r));
    out.push('');
  }
  return out.join('\n');
}
