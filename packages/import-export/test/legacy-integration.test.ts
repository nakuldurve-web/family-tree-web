/**
 * Migration of the real legacy workbook, when it is present (it is not
 * published with the code). Everything here asserts counts and booleans only:
 * a failure must not print anyone's name or contact details.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TreeStateSchema } from '@ft/api-contract';
import { validateState } from '@ft/core';
import { exportGedcom, exportJson, importGedcom, importJson, importLegacy, isGenerationPlaceholder, parseLegacyWorkbook, type ImportResult, type LegacyData } from '../src';
import { NOW, OWNER, clean, counterIds, structure } from './helpers';

const files = ['legacy/family-site/data.xlsx', 'legacy/family-site/scripts/data_export.xlsx'].map((p) => [p, fileURLToPath(new URL(`../../../${p}`, import.meta.url))] as const);

describe.each(files)('legacy workbook %s', (_label, file) => {
  const present = existsSync(file);

  describe.skipIf(!present)('migration', () => {
    let data: LegacyData;
    let result: ImportResult;
    const load = async (): Promise<ImportResult> => {
      if (!result) {
        data = await parseLegacyWorkbook(new Uint8Array(readFileSync(file)));
        result = importLegacy(data, { owner: OWNER, now: NOW, treeName: 'Family', variant: 'india/mr', newId: counterIds('m') });
      }
      return result;
    };

    it('reads the workbook without problems', async () => {
      await load();
      expect(data.main.length).toBeGreaterThan(0);
      expect(data.warnings.length).toBe(0);
    });

    it('produces a valid tree', async () => {
      const { state } = await load();
      expect(validateState(state).length).toBe(0);
      expect(TreeStateSchema.safeParse(state).success).toBe(true);
      expect(state.settings.defaultVariant).toBe('india/mr');
      expect(state.settings.packs).toEqual(['india']);
      expect((state.settings.founderIds ?? []).length).toBeGreaterThan(0);
    });

    it('accounts for every Main row exactly once', async () => {
      const { report } = await load();
      const mainRows = report.rows.filter((r) => r.source === 'Main');
      expect(mainRows.length).toBe(data.main.length);
      expect(new Set(mainRows.map((r) => r.row)).size).toBe(data.main.length);
      const expected = new Set(data.main.map((r) => r.row));
      expect(mainRows.every((r) => expected.has(r.row))).toBe(true);
      for (const sheet of ['images', 'links', 'gdrives'] as const) {
        expect(report.rows.filter((r) => r.source === sheet).length).toBe(data[sheet].length);
      }
    });

    it('merges the child entered under each parent into one person with two birth parents', async () => {
      const { state, report } = await load();
      // The Lochan / Lochan2 rows named in the migration plan.
      const merge = report.merges.find((m) => isDeepStrictEqual([...m.keys].map((k) => k.toLowerCase()).sort(), ['lochan', 'lochan2']));
      expect(merge !== undefined).toBe(true);
      const births = Object.values(state.parentLinks).filter((l) => l.childId === merge?.keptId && l.kind === 'birth');
      expect(births.length).toBe(2);
      // The two parents are a couple and the links carry their union.
      const unionId = births[0]?.unionId;
      expect(unionId !== undefined && births.every((l) => l.unionId === unionId)).toBe(true);
      const union = unionId !== undefined ? state.unions[unionId] : undefined;
      expect(births.every((l) => union?.partners.includes(l.parentId) === true)).toBe(true);
    });

    it('creates no person for a Generation_N placeholder', async () => {
      const { state, report } = await load();
      const placeholderRows = data.main.filter((r) => isGenerationPlaceholder(r.person)).length;
      expect(placeholderRows).toBeGreaterThan(0);
      expect(report.droppedPlaceholders.length).toBe(placeholderRows);
      const generationNames = Object.values(state.names).filter((n) => n.parts.some((p) => /generation[_ ]?\d/i.test(p.value)));
      expect(generationNames.length).toBe(0);
      expect(Object.values(state.notes).filter((n) => /^generation[_ ]?\d+$/i.test(n.body.trim())).length).toBe(0);
    });

    it('drops the tooltip placeholder sentence and keeps contact details private', async () => {
      const { state } = await load();
      expect(JSON.stringify(state).includes('Report Correction')).toBe(false);
      const emailsInNotes = Object.values(state.notes).filter((n) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(n.body)).length;
      expect(emailsInNotes).toBe(0);
      expect(Object.values(state.attributes).filter((a) => a.key.startsWith('contact.')).length).toBeGreaterThan(0);
    });

    it('stores photos as external media and gives every person a sex or a reported reason', async () => {
      const { state, report } = await load();
      const media = Object.values(state.media);
      expect(media.length).toBeGreaterThan(0);
      expect(media.every((m) => m.storageKey.startsWith('external:'))).toBe(true);
      expect(report.inferredSexes.length + report.unknownSexes.length).toBe(Object.keys(state.persons).length);
    });

    it('survives a JSON backup and a GEDCOM round trip', async () => {
      const { state } = await load();
      expect(isDeepStrictEqual(importJson(exportJson(state, NOW)), state)).toBe(true);
      for (const version of ['7.0', '5.5.1'] as const) {
        const back = importGedcom(exportGedcom(state, { version, now: NOW }), { owner: OWNER, now: NOW, treeName: 'Family', newId: counterIds('g') });
        expect(validateState(back.state).length).toBe(0);
        const a = clean(structure(state)) as Record<string, unknown>;
        const b = clean(structure(back.state)) as Record<string, unknown>;
        // Media come back as notes (GEDCOM OBJE is imported as text).
        delete a.notes;
        delete b.notes;
        expect(isDeepStrictEqual(a, b)).toBe(true);
        expect(back.report.warnings.length).toBe(0);
      }
    });
  });
});
