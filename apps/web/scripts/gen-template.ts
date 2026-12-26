/**
 * Writes public/family-tree-template.xlsx, the spreadsheet a new family starts with. Run
 * `pnpm template` after changing its layout (packages/import-export/src/sheet);
 * test/template.test.ts fails while the file is out of date.
 */
import { writeFileSync } from 'node:fs';
import { writeFamilyWorkbook } from '@ft/import-export';

// A fixed date: the file says when its layout was made, not when the script last ran.
writeFileSync(new URL('../public/family-tree-template.xlsx', import.meta.url), await writeFamilyWorkbook(null, new Date(Date.UTC(2026, 11, 26))));
