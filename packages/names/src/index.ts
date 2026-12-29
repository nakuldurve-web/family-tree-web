/* PUBLIC API — typed, multi-script names: display with computed parts, transliteration, search, parsing. */
export * from './types';

export { resolveName, createNameResolver, computedParts, activeNames, type ResolveOptions, type ComputedPartsOptions } from './resolve';
export { formatParts, orderParts, splitFullName } from './format';
export { devanagariName, isListedName } from './deva-names';
export { transliterate, romanize, canTransliterate, type RomanizeStyle } from './transliterate';
export {
  detectScript,
  isIndicScript,
  canonicalScript,
  INDIC_SCRIPTS,
  SCRIPT_SCHEMES,
  type IndicScript,
} from './scripts';
export { searchKeys, normalizeForSearch, looseToken, skeletonToken, keyTiers, type KeyTiers } from './search';
export { personSearchKeys, searchPersons, createSearchIndex, type SearchOptions, type SearchIndex } from './person-search';
