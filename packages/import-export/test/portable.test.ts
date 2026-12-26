/**
 * The portable entry ("@ft/import-export/portable") runs without exceljs (a
 * Cloudflare Worker, a browser): it now also offers the legacy importer
 * (importLegacy, isGenerationPlaceholder, LEGACY_SHEETS), whose sheet names
 * live in legacy/sheets.ts. The package index exports are unchanged.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as index from '../src/index';
import * as portable from '../src/portable';

const SRC = path.join(import.meta.dirname, '../src');

/** Every source file reachable from `entry` through relative imports, with the bare packages each imports. */
function importGraph(entry: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const queue = [path.join(SRC, entry)];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (out.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    const specs = [...text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1] as string);
    const bare: string[] = [];
    for (const s of specs) {
      if (s.startsWith('.')) queue.push(path.resolve(path.dirname(file), s.endsWith('.ts') ? s : `${s}.ts`));
      else bare.push(s);
    }
    out.set(file, bare);
  }
  return out;
}

describe('portable entry', () => {
  it('offers the legacy importer, the same functions as the index', () => {
    expect(portable.importLegacy).toBe(index.importLegacy);
    expect(portable.isGenerationPlaceholder).toBe(index.isGenerationPlaceholder);
    expect(portable.LEGACY_SHEETS).toBe(index.LEGACY_SHEETS);
    expect(portable.LEGACY_SHEETS).toEqual({ main: 'Main', images: 'images', links: 'links', gdrives: 'gdrives' });
    expect('parseLegacyWorkbook' in portable).toBe(false);
  });

  it('never reaches exceljs, while the index still does through the workbook modules', () => {
    const graph = importGraph('portable.ts');
    expect([...graph.keys()].map((f) => path.relative(SRC, f))).toContain(path.join('legacy', 'import.ts'));
    const offenders = [...graph.entries()].filter(([, bare]) => bare.includes('exceljs')).map(([f]) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
    const full = importGraph('index.ts');
    expect([...full.entries()].filter(([, bare]) => bare.includes('exceljs')).map(([f]) => path.relative(SRC, f)).sort()).toEqual([path.join('legacy', 'workbook.ts'), path.join('sheet', 'workbook.ts')]);
  });

  it('keeps to the listed package index exports', () => {
    expect(Object.keys(index).sort()).toEqual(
      [
        'BACKUP_FORMAT',
        'BACKUP_VERSION',
        'GEDCOM_PRODUCT_ID',
        'GEDCOM_SCHEMA_BASE',
        'ImportError',
        'LEGACY_SHEETS',
        'SHEETS',
        'SheetError',
        'classifyTooltip',
        'decodeParts',
        'encodeParts',
        'exportGedcom',
        'externalPhotos',
        'exportJson',
        'formatGedcomDate',
        'formatImportReport',
        'importGedcom',
        'importJson',
        'importLegacy',
        'importSheet',
        'isGenerationPlaceholder',
        'isTooltipPlaceholder',
        'nameLine',
        'parseGedcomDate',
        'parseGedcomLines',
        'parseLegacyName',
        'parseLegacyWorkbook',
        'readFamilyWorkbook',
        'toImportRecords',
        'toSheet',
        'writeFamilyWorkbook',
        'writeGedcom',
      ].sort(),
    );
  });
});
