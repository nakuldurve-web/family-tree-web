import type { Id, ParentLinkKind, Sex, UnionKind, UnionStatus } from '@ft/core';

/**
 * Step codes from the viewer ("ego") outward.
 *   F father, M mother, P parent of unknown/other sex
 *   S son, D daughter, C child of unknown/other sex
 *   B brother, Z sister, Sb sibling of unknown/other sex
 *   H husband, W wife, Sp spouse of unknown/other sex
 */
export type StepCode = 'F' | 'M' | 'P' | 'S' | 'D' | 'C' | 'B' | 'Z' | 'Sb' | 'H' | 'W' | 'Sp';

/** Relative age of a sibling to the person before it in the path: elder / younger / unknown. */
export type AgeMark = 'e' | 'y' | 'u';

export interface KinStep {
  code: StepCode;
  /** Only for sibling steps (B, Z, Sb). */
  age?: AgeMark;
  /** Sibling shares only one birth parent. */
  half?: boolean;
  /**
   * For parent/child steps: link kind (missing = 'unknown'). Spouse steps: 'union'.
   * Sibling steps: link kind to the shared parent.
   */
  link?: ParentLinkKind | 'union';
  /** Only for spouse steps: the status of the Union crossed, when the union is recorded. */
  unionStatus?: UnionStatus;
  /**
   * Only for spouse steps: the kind of the Union crossed (marriage, partnership, engagement or
   * unknown), when the union is recorded. An engagement is not a marriage: rules see it with
   * "~engaged", and descriptions use the pack's engagement words (KinshipFallback.words).
   */
  unionKind?: UnionKind;
  /** The person reached. */
  personId: Id;
}

export interface KinPath {
  viewerId: Id;
  targetId: Id;
  viewerSex: Sex;
  targetSex: Sex;
  steps: KinStep[];
}

/** Review state of a rule's terms, for native-speaker review of a pack. */
export type KinshipReviewStatus = 'draft' | 'reviewed' | 'disputed';
export type KinshipConfidence = 'low' | 'medium' | 'high';

/** Who checked a rule's terms and how sure they are. Metadata only: it never affects matching. */
export interface KinshipReview {
  status: KinshipReviewStatus;
  /** Confidence per variant id, e.g. { mr: "low", hi: "high" }. */
  confidence?: Partial<Record<string, KinshipConfidence>>;
  /** Who reviewed (free text). */
  by?: string;
  note?: string;
}

/**
 * A rule maps a path pattern to terms.
 *
 * Pattern syntax (dot-separated tokens, matched against the whole path):
 *   token   := atom | "(" atom ("|" atom)* ")" [qual] | "*"
 *   atom    := [age] code [qual]
 *   age     := "e" | "y" | "u"        (only before B, Z, Sb, Sib; omitted = any age)
 *   code    := F M P S D C B Z Sb H W Sp
 *   "Par"   matches F, M or P;  "Ch" matches S, D or C;  "Sib" matches B, Z or Sb;  "Spo" matches H, W or Sp
 *   "*"     matches exactly one step of any kind (it takes no qualifier)
 *   qual    := "~" kind               (omitted = any link, as before qualifiers existed)
 *     parent, child and sibling steps (F M P S D C B Z Sb, Par, Ch, Sib): the step's link kind
 *       (for a sibling, the link through the shared parent: "B~step" is a step-sibling
 *       recorded through a step link)
 *       ~birth ~adoptive ~step ~foster ~dattak ~unknown   (a step without a link counts as unknown)
 *       ~nonbirth                                          (any kind except birth and unknown)
 *     sibling steps (B Z Sb, Sib):
 *       ~half (KinStep.half is true)
 *       ~full (not half and not ~nonbirth: both birth parents shared, as far as the tree records)
 *     spouse steps (H W Sp, Spo): the status of the union (KinStep.unionStatus)
 *       ~current   ~former (divorced, annulled or ended)   ~widowed
 *       (separated, unknown and unrecorded unions match only unqualified spouse tokens)
 *     and the kind of the union (KinStep.unionKind)
 *       ~engaged (an engagement)   ~married (a marriage or a partnership)
 *       (a union of unknown kind, or one not recorded, matches only unqualified spouse tokens)
 *     A spouse step may combine one kind with one status, in either order: "H~engaged~former"
 *     is a broken engagement, "W~married~current" a current marriage or partnership.
 *   A qualifier after a group applies to every alternative; an alternative may instead carry
 *   its own ("(F~step|M~adoptive)"), but not both. A qualifier on a code it does not apply to
 *   ("B~former"), an unknown qualifier, or a second qualifier (other than a spouse step's kind
 *   with its status) is an error (checkPattern, checkRules).
 *   Unqualified spouse tokens match every union, engagements included (as before union kinds
 *   were visible), and "~former" matches a broken engagement too: a pack that names fiancés
 *   puts its "~engaged" rules before its other spouse rules.
 * Examples: "F.eB" (father's elder brother), "(F|M).Z" (any parent's sister),
 *           "M.Sib.Ch" (mother's sibling's child), "Spo.F" (spouse's father),
 *           "F~step" (stepfather), "Par~nonbirth" (an adoptive, step, foster or dattak parent),
 *           "F.eB~half" (father's elder half-brother), "eB~step" (elder stepbrother through a
 *           step link), "H~former" (ex-husband), "H~engaged" (fiancé),
 *           "Spo~engaged~former" (a broken engagement), "Spo~engaged.M" (fiancé(e)'s mother).
 *
 * Rules are first-match-wins, so a qualified rule must come before the unqualified rule for
 * the same path ("F~step" before "F"). Path keys (pathKey) never carry qualifiers, so a
 * family or user override for "F" applies to a father whatever the link kind, and one for
 * "H.M" to a fiancé's mother as well as a husband's.
 *
 * `describe: true` makes a rule final for the paths it matches: a variant it has no term for
 * gets the composed description instead of a later rule's term, and its terms may be empty.
 * It stops general rules from naming paths they do not fit: "Spo~engaged.*" with no terms
 * before "Spo.M" describes a fiancé's mother ("fiancé's mother") rather than calling her
 * mother-in-law.
 */
export interface KinshipRule {
  pattern: string;
  when?: {
    viewerSex?: Sex;
    targetSex?: Sex;
  };
  /**
   * Term per pack variant id, e.g. { mr: "kaka", hi: "chacha", "en-IN": "uncle" }. May be empty
   * only when `describe` is true.
   */
  terms: Record<string, string>;
  /**
   * When true, the rule is final for the paths it matches: a variant without a term here gets
   * the composed description (KinshipResult source "fallback") and later rules are not tried.
   * Absent or false: a matching rule without a term for the variant is skipped, as before.
   * Overrides still come first.
   */
  describe?: boolean;
  /** Optional note shown to the user (e.g. regional variation). */
  note?: string;
  /** Optional review metadata. Never affects matching; copied onto the KinshipResult this rule answers. */
  review?: KinshipReview;
}

/** The grammatical agreement class of a word: which gendered possessive template it takes. */
export type KinshipGender = 'm' | 'f' | 'n';

/**
 * A fallback word: a plain string, or the word with its oblique form, used when the word is
 * the {owner} of a following possessive (Marathi "वडील" → "वडिलां" in "वडिलांचा भाऊ").
 * A missing or blank oblique means the word itself.
 *
 * `gender` (optional) is the word's own agreement class, used to pick the gendered possessive
 * template when this word is the possessed {thing}. Without it the step code decides (see
 * KinshipPossessive). Set it where the word's grammar differs from the code's sex: Hindi
 * संतान (C) is feminine ("पिता की संतान"), जीवनसाथी (Sp) masculine ("पिता का जीवनसाथी"),
 * and Marathi वडील (F) takes the honorific plural, i.e. the n template ("आईचे वडील").
 * Any other value is ignored.
 */
export type KinshipWord = string | { word: string; oblique?: string; gender?: KinshipGender };

/** Possessive templates by the grammatical gender of the possessed {thing}. */
export interface GenderedTemplates {
  m: string;
  f: string;
  /** Sex-neutral steps (P, C, Sb, Sp); missing or blank = m. */
  n?: string;
}

/**
 * A possessive template with {owner} and {thing} placeholders: one string for every
 * {thing}, or chosen by the grammatical gender of the possessed {thing}: the word's own
 * `gender` when it has one (KinshipWord), else the step code's sex: F S B H → m;
 * M D Z W → f; P C Sb Sp → n. A missing or blank n falls back to m.
 *
 * `oblique` (optional) is used instead when the phrase being built is itself the {owner}
 * of a following possessive, e.g. Hindi "पिता के भाई का बेटा" (का → के) or Marathi
 * "वडिलांच्या भावाचा मुलगा" (चा → च्या). Without it the gender templates are used at
 * every level. An unusable oblique (blank, or an object without m and f) is ignored.
 */
export type KinshipPossessive = string | (GenderedTemplates & { oblique?: string | GenderedTemplates });

/**
 * Fallback word keys for a spouse step whose union is an engagement, written like the pattern
 * token for that step: "H~engaged" (fiancé), "W~engaged" (fiancée), "Sp~engaged"; and for a
 * broken engagement (status divorced, annulled or ended, as "~former"), "H~engaged~former" etc.
 */
export type EngagedWordKey = 'H~engaged' | 'W~engaged' | 'Sp~engaged' | 'H~engaged~former' | 'W~engaged~former' | 'Sp~engaged~former';

/** Keys of a fallback word table: step codes, age-qualified sibling words and engagement words. */
export type FallbackWordKey = StepCode | 'eB' | 'yB' | 'eZ' | 'yZ' | 'eSb' | 'ySb' | EngagedWordKey;

/** How to describe a path that no rule covers, per variant (e.g. "father's elder brother's son"). */
export interface KinshipFallback {
  /**
   * Word for each step code per variant. Each is a string or { word, oblique, gender }.
   * More specific keys win within each table (the variant's table, then shorter language tags,
   * then English), and a table without them falls back to the next key in the same table:
   *   a sibling of known age: "eB" (elder brother), then "B";
   *   a spouse step whose union is an engagement: "H~engaged" (fiancé), then "H";
   *   a broken engagement: "H~engaged~former" (ex-fiancé), then "H~engaged", then "H".
   * So a pack without engagement words keeps describing an engagement with its spouse word.
   */
  words: Record<string, Partial<Record<FallbackWordKey, KinshipWord>>>;
  /**
   * Optional single words for several plain steps in a row, per variant, keyed by the step
   * codes joined with "." ("F.F": "grandfather"), so a longer path reads "grandfather's
   * sister's son" rather than "father's father's sister's son". The longest run wins, left to
   * right. A run that is the whole path is still spelled out ("father's father"): there the
   * description explains the term. Cousins as a run ("F.B.S") make the next generations
   * read from one's own: "cousin's son", not "father's brother's grandson".
   * Keys may use Par (either parent), Sib and Ch (either sex) as wildcards; an exact key
   * wins over one with wildcards, then the first in the table. Spouse steps are not allowed,
   * and ages are not looked at. A missing gender means the last step's.
   */
  compounds?: Record<string, Record<string, KinshipWord>>;
  /**
   * Possessive template per variant with {owner} and {thing} placeholders,
   * e.g. en: "{owner}'s {thing}", hi: "{owner} ke {thing}", or gendered
   * { m: "{owner} का {thing}", f: "{owner} की {thing}" } (see KinshipPossessive).
   * Applied left to right: the owner of each step is the phrase so far.
   */
  possessive: Record<string, KinshipPossessive>;
  /** Word for "you"/self when the path is empty. */
  self: Record<string, string>;
}

export interface KinshipRuleSet {
  /** Ordered: first matching rule wins. */
  rules: KinshipRule[];
  fallback: KinshipFallback;
}

/**
 * A family's or user's own term for a path key.
 *
 * Matching (termForPath): `path` is compared with the path's key (pathKey), which never
 * carries rule qualifiers, so an override applies whatever the link kind or union status.
 * An override whose key has unknown-age sibling steps, written in the canonical form
 * without an age mark ("F.B", never "F.uB"), also applies to the elder and younger forms of
 * that path ("F.eB", "F.yB") when no exact override exists. Precedence:
 *   exact user > exact family > age-generalized user > age-generalized family > rules.
 * Among age-generalized overrides of one scope, fewer generalized steps win, then the one
 * keeping the earlier steps' ages ("eB.Z" before "B.yZ" for "eB.yZ").
 */
export interface KinTermOverride {
  path: string;
  variant: string;
  term: string;
  /** User-scoped overrides beat family-scoped ones. */
  scope: 'family' | 'user';
}

export interface KinshipResult {
  /** Best term from overrides or rules, or null when no rule matched. */
  term: string | null;
  /** Where the term came from. */
  source: 'override-user' | 'override-family' | 'rule' | 'fallback' | 'self' | 'none';
  /** Always available: the term if any, otherwise a composed description. */
  label: string;
  /** Composed description of the path in the variant language. */
  description: string;
  path: KinPath | null;
  /** Canonical key of the chosen path, e.g. "F.eB.W". */
  pathKey: string | null;
  /** Other paths between the same two people (pedigree collapse), with their terms. */
  alternatives: Array<{ pathKey: string; term: string | null; description: string }>;
  /**
   * Set only when an age-generalized override answered: that override's path key
   * (e.g. "F.B" for the path "F.eB"). Absent for exact overrides, rules and fallbacks.
   */
  overridePath?: string;
  /** Review metadata of the rule that produced the term (a copy); absent when no rule with a review answered. */
  review?: KinshipReview;
}
