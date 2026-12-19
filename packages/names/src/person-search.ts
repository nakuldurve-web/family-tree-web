/** Person search with optional computed name parts (wires search.ts to resolve.ts). */
import type { Id, Name, TreeState } from '@ft/core';
import { cleanValue } from './format';
import { computedPartsWith, createLookup } from './resolve';
import { buildSearchIndex, nameText, personKeys, type KeyBuildOptions, type SearchIndex } from './search';
import type { NameRules } from './types';

export interface SearchOptions {
  /**
   * Name rules whose computed parts (father's / husband's name, nasab) are
   * searchable too, so "Asha Vinayak Joshi" finds Asha whose stored name is
   * only "Asha Joshi".
   */
  rules?: NameRules;
  /** Return at most this many ids. */
  limit?: number;
}

function keyOptions(state: TreeState, rules: NameRules | undefined, batch: boolean): KeyBuildOptions {
  if (!rules || !Array.isArray(rules.computed) || rules.computed.length === 0) return {};
  const lk = createLookup(state, undefined, batch);
  return {
    extraTexts: (personId: Id, names: readonly Name[]) =>
      names.flatMap((n) => {
        const extra = computedPartsWith(lk, personId, rules, n.script, n.kind);
        // As in resolveName, only a non-empty stored part hides a computed one.
        const stored = Array.isArray(n.parts) ? n.parts : [];
        const storedTypes = new Set(stored.filter((p) => cleanValue(p?.value) !== '').map((p) => p.type));
        const added = extra.filter((p) => !storedTypes.has(p.type));
        return added.length ? [nameText([...stored, ...added])] : [];
      }),
  };
}

/** A reusable index over one state; build once, search many times. */
export function createSearchIndex(state: TreeState, opts: Pick<SearchOptions, 'rules'> = {}): SearchIndex {
  return buildSearchIndex(state, keyOptions(state, opts.rules, true));
}

/**
 * All search keys for every non-deleted name of a person (all scripts):
 * exact, cross-script (casual romanisation of Indic names) and loose
 * phonetic forms. Deleted and placeholder persons have none.
 * Each call reads the whole state (a few ms at 5,000 people); for every
 * person of a tree use createSearchIndex(state, { rules }).keysOf(id).
 * With rules, a person's keys also depend on their father's and husband's
 * names, so those changes must refresh them too.
 */
export function personSearchKeys(state: TreeState, personId: Id, rules?: NameRules): string[] {
  return personKeys(state, personId, keyOptions(state, rules, false));
}

/**
 * Person ids whose names match a free-text query: every query token must be
 * a prefix of some key token of the person (any script, any form). Order:
 * best match first (exact token > prefix > loose > skeleton, summed over
 * query tokens), then id. Builds an index per call: for repeated queries
 * on one state use createSearchIndex.
 */
export function searchPersons(state: TreeState, query: string, opts: SearchOptions = {}): Id[] {
  return createSearchIndex(state, opts).search(query, opts.limit);
}

export type { SearchIndex };
