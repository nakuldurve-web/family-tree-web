/**
 * The Excel reader and writer, in a chunk of its own (exceljs is about a megabyte): parse.ts
 * loads it only when the chosen file is a spreadsheet, backup/makeSpreadsheet.ts when one is saved.
 */
export { readFamilyWorkbook, writeFamilyWorkbook } from '@ft/import-export';
