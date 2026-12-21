/**
 * The Excel reader, in a chunk of its own (exceljs is about a megabyte): parse.ts
 * loads it only when the chosen file is a spreadsheet.
 */
export { parseLegacyWorkbook } from '@ft/import-export';
