import type { NamePart, NamePartType, NameKind, ParentLinkKind, Sex, UnionStatus } from '@ft/core';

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
  /**
   * Where the value comes from.
   * - 'birth-father' / 'birth-mother': the parent of that sex (see `linkKinds`).
   * - 'current-husband': a male partner in a union with status 'current'.
   * - 'latest-husband': the male partner of the person's most recent union
   *   (by union order, then start date) among unions whose status is in
   *   `statuses`; a widow keeps her late husband's name.
   * - 'paternal-line': father, father's father, … (see `depth`, `linkKinds`).
   * Engagements are never marriages. A placeholder (unknown) source gives no
   * value; 'latest-husband', `linkKinds` and 'paternal-line' do not skip over
   * one in favour of someone else.
   */
  from: 'birth-father' | 'current-husband' | 'latest-husband' | 'birth-mother' | 'paternal-line';
  /** Which part of the source person's primary name is used. */
  sourcePart: NamePartType;
  /**
   * When the rule applies.
   * - always
   * - unmarried: the person has no union with a status in `statuses`
   * - married: the person has a union with a status in `statuses`
   * (default: a current union; engagements never count).
   */
  when: 'always' | 'unmarried' | 'married';
  /**
   * Restrict to a sex, e.g. husband-name applies to women. A person whose
   * sex is unknown (or 'other') never matches a restricted rule, even when
   * married to a man: no union kind says which partner is the wife
   * (marriages and partnerships can be between two men), so nothing is
   * inferred. A rule with `sex` unset applies to anyone; its husband rules
   * take a partner known to be male (a person of unknown sex gets the 'any'
   * prefix).
   */
  sex?: 'female' | 'male';
  /**
   * Union statuses that count as a marriage for this rule: they decide
   * `when`, and for 'latest-husband' which unions the husband is taken from.
   * Default ['current'], or ['current', 'widowed'] for 'latest-husband'; an
   * empty list means the default. Set the same list on an 'unmarried' rule
   * (e.g. the father's name) so that a widow, who keeps her husband's name
   * through 'latest-husband', does not show both.
   */
  statuses?: UnionStatus[];
  /**
   * For rules that read parents ('birth-father', 'birth-mother',
   * 'paternal-line'): parent-link kinds in order of preference, default
   * ['birth']. The first kind with any active parent link (a placeholder
   * counts) is used and the father or mother is chosen among those parents
   * only, so ['dattak', 'adoptive', 'birth'] gives a dattak son his adoptive
   * father's name and a missing adoptive father is not filled in from the
   * birth family. 'paternal-line' applies the preference at each generation.
   * An empty list means the default.
   */
  linkKinds?: ParentLinkKind[];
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
  /**
   * `preferKind` for people of one sex, instead of the general list. In India a man keeps his
   * name when he marries, so a record of his marked 'married' (a nickname or a second surname
   * filed under the wrong kind) must not replace his name.
   */
  preferKindBySex?: Partial<Record<Sex, NameKind[]>>;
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
