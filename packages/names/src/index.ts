/* PUBLIC API CONTRACT — implementations replace the stubs; keep these signatures. */
import type { Id, NameKind, NamePart, NamePartType, TreeState } from '@ft/core';
import type { NameContext, NameRules, ResolvedName } from './types';
export * from './types';

const todo = (name: string): never => { throw new Error(`@ft/names: ${name} not implemented`); };

export interface ResolveOptions { context?: NameContext; script?: string; kind?: NameKind }
/** Display name for a person: stored parts + computed parts, ordered by the rules. Falls back sensibly (other scripts, transliteration, "Unknown"). */
export function resolveName(_state: TreeState, _personId: Id, _rules: NameRules, _opts?: ResolveOptions): ResolvedName { return todo('resolveName'); }
/** Parts derived from relationships per `rules.computed` (e.g. Marathi father/husband name). */
export function computedParts(_state: TreeState, _personId: Id, _rules: NameRules, _script?: string): NamePart[] { return todo('computedParts'); }
export function formatParts(_parts: NamePart[], _order: NamePartType[], _separator?: string): string { return todo('formatParts'); }
/** Transliterate between scripts (at least Deva, Gujr, Guru, Beng, Taml, Telu, Knda, Mlym, Orya ⇄ Latn). Unknown pairs return input unchanged. */
export function transliterate(_text: string, _from: string, _to: string): string { return todo('transliterate'); }
/** Guess the ISO 15924 script of a string ("Latn", "Deva", …). */
export function detectScript(_text: string): string { return todo('detectScript'); }
/** Normalised search keys for a string: lower-cased, diacritics stripped, cross-script and loose phonetic forms. */
export function searchKeys(_text: string): string[] { return todo('searchKeys'); }
/** All search keys for every non-deleted name of a person (all scripts). */
export function personSearchKeys(_state: TreeState, _personId: Id): string[] { return todo('personSearchKeys'); }
/** Person ids whose names match a free-text query (every query token must match some key prefix). */
export function searchPersons(_state: TreeState, _query: string): Id[] { return todo('searchPersons'); }
/** Split a free-text full name into typed parts by a pattern, e.g. ["given","father-name","surname"]; extra tokens join the middle. */
export function splitFullName(_full: string, _pattern: NamePartType[]): NamePart[] { return todo('splitFullName'); }
