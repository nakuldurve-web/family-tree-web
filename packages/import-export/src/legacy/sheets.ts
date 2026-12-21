/**
 * Sheet names of the legacy family site's workbook (see workbook.ts). Kept
 * apart from the workbook reader, which imports exceljs, so the importer
 * (import.ts) and the portable entry never pull exceljs in.
 */
export const LEGACY_SHEETS = {
  main: 'Main',
  images: 'images',
  links: 'links',
  gdrives: 'gdrives',
} as const;
