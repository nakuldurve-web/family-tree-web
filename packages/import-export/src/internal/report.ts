import type { TreeState } from '@ft/core';
import type { ImportCounts, ImportReport } from '../types';

export function emptyReport(source: ImportReport['source']): ImportReport {
  return {
    source,
    counts: {
      inputRows: 0,
      persons: 0,
      names: 0,
      unions: 0,
      parentLinks: 0,
      events: 0,
      places: 0,
      attributes: 0,
      ties: 0,
      merges: 0,
      media: 0,
      notes: 0,
      computedMiddleNames: 0,
    },
    inferredSexes: [],
    unknownSexes: [],
    merges: [],
    droppedPlaceholders: [],
    storedMiddleNames: [],
    warnings: [],
    rows: [],
  };
}

/** Record counts of the finished state (inputRows, merges and computedMiddleNames are the importer's). */
export function stateCounts(state: TreeState): Omit<ImportCounts, 'inputRows' | 'merges' | 'computedMiddleNames'> {
  const n = (o: object): number => Object.keys(o).length;
  return {
    persons: n(state.persons),
    names: n(state.names),
    unions: n(state.unions),
    parentLinks: n(state.parentLinks),
    events: n(state.events),
    places: n(state.places),
    attributes: n(state.attributes),
    ties: n(state.ties),
    media: n(state.media),
    notes: n(state.notes),
  };
}
