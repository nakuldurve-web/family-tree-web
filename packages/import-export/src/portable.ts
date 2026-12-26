/*
 * PUBLIC API (portable): everything in the package index except the legacy
 * family-site and family-spreadsheet workbooks, so it runs anywhere (a Cloudflare Worker, a
 * browser) without bundling exceljs. Left out: parseLegacyWorkbook
 * (legacy/workbook.ts imports exceljs), readFamilyWorkbook and writeFamilyWorkbook
 * (sheet/workbook.ts, likewise); import them from the package root
 * ("@ft/import-export") in Node tools. The legacy importer itself
 * (importLegacy, isGenerationPlaceholder) and the sheet names (LEGACY_SHEETS,
 * legacy/sheets.ts) are here: they never touch exceljs.
 */
export * from './types';

export { exportJson, importJson, BACKUP_FORMAT, BACKUP_VERSION } from './json';

export { exportGedcom, nameLine, type GedcomExportOptions } from './gedcom/export';
export { importGedcom } from './gedcom/import';
export { parseGedcomDate, formatGedcomDate, encodeParts, decodeParts, type DateParse } from './gedcom/dates';
export { parseGedcomLines, writeGedcom, type GedNode, type OutNode, type ParsedGedcom } from './gedcom/lines';
export { PRODUCT_ID as GEDCOM_PRODUCT_ID, SCHEMA_BASE as GEDCOM_SCHEMA_BASE } from './gedcom/tags';

export { LEGACY_SHEETS } from './legacy/sheets';
export { importLegacy, isGenerationPlaceholder } from './legacy/import';
export { parseLegacyName, type ParsedLegacyName } from './legacy/names';
export { classifyTooltip, isTooltipPlaceholder, type TooltipParts } from './legacy/tooltip';

export { importSheet, SheetError } from './sheet/import';
export { toSheet, type SheetExport } from './sheet/export';
export { SHEETS, type SheetData } from './sheet/columns';

export { formatImportReport, type FormatReportOptions } from './report';
export { externalPhotos, toImportRecords, type ExternalPhoto, type PreparedImport } from './records';
