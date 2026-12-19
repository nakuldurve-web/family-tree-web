import type { NamePart, NamePartType, NameKind } from '@ft/core';

/** A display context. Packs may define more; these are the ones the UI uses. */
export type NameContext = 'full' | 'short' | 'formal' | 'sort' | 'initials';

/**
 * A part that is derived from the tree instead of typed in.
 * Example (Marathi): before marriage the middle name is the father's given
 * name; after marriage it is the current husband's given name.
 */
export interface ComputedPartRule {
  /** The part type this rule fills, e.g. 'father-name'. */
  part: Extract<NamePartType, 'father-name' | 'husband-name' | 'patronymic' | 'nasab'>;
  /** Where the value comes from. */
  from: 'birth-father' | 'current-husband' | 'birth-mother' | 'paternal-line';
  /** Which part of the source person's primary name is used. */
  sourcePart: NamePartType;
  /**
   * When the rule applies.
   * - always
   * - unmarried: the person has no current union
   * - married: the person has a current union
   */
  when: 'always' | 'unmarried' | 'married';
  /** Restrict to a sex, e.g. husband-name applies to women. */
  sex?: 'female' | 'male';
  /** For 'paternal-line' (nasab): how many generations to chain. */
  depth?: number;
  /** Text placed before the value, e.g. "bin " / "binti " keyed by the person's sex. */
  prefix?: Partial<Record<'female' | 'male' | 'any', string>>;
}

export interface NameRules {
  /** Ordered part types to show for each context. Missing parts are skipped. */
  display: Record<NameContext, NamePartType[]>;
  /** Separator between parts (default " "). */
  separator?: string;
  /** Rules for parts computed from relationships. */
  computed?: ComputedPartRule[];
  /** Which name kind to show by default: e.g. married name for married women in some cultures. */
  preferKind?: NameKind[];
  /** Scripts this rule set expects, in priority order, e.g. ["Deva", "Latn"]. */
  scripts: string[];
}

/** A name ready for display: stored parts merged with computed parts, in display order. */
export interface ResolvedName {
  nameId: string | null;
  script: string;
  parts: NamePart[];
  text: string;
}
