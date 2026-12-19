import type { Id, ParentLinkKind, Sex } from '@ft/core';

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
  /** For parent/child steps: link kind. Spouse steps: 'union'. Sibling steps: link kind to the shared parent. */
  link?: ParentLinkKind | 'union';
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

/**
 * A rule maps a path pattern to terms.
 *
 * Pattern syntax (dot-separated tokens, matched against the whole path):
 *   token   := [age] code | "(" alt ("|" alt)* ")" | "*"
 *   age     := "e" | "y" | "u"        (only before B, Z, Sb; omitted = any age)
 *   code    := F M P S D C B Z Sb H W Sp
 *   "Par"   matches F, M or P;  "Ch" matches S, D or C;  "Sib" matches B, Z or Sb;  "Spo" matches H, W or Sp
 *   "*"     matches exactly one step of any kind
 * Examples: "F.eB" (father's elder brother), "(F|M).Z" (any parent's sister),
 *           "M.Sib.Ch" (mother's sibling's child), "Spo.F" (spouse's father).
 */
export interface KinshipRule {
  pattern: string;
  when?: {
    viewerSex?: Sex;
    targetSex?: Sex;
  };
  /** Term per pack variant id, e.g. { mr: "kaka", hi: "chacha", "en-IN": "uncle" }. */
  terms: Record<string, string>;
  /** Optional note shown to the user (e.g. regional variation). */
  note?: string;
}

/** How to describe a path that no rule covers, per variant (e.g. "father's elder brother's son"). */
export interface KinshipFallback {
  /** Word for each step code per variant; sibling words may be qualified by age. */
  words: Record<string, Partial<Record<StepCode | 'eB' | 'yB' | 'eZ' | 'yZ' | 'eSb' | 'ySb', string>>>;
  /**
   * Possessive template per variant with {owner} and {thing} placeholders,
   * e.g. en: "{owner}'s {thing}", hi: "{owner} ke {thing}". Applied left to right.
   */
  possessive: Record<string, string>;
  /** Word for "you"/self when the path is empty. */
  self: Record<string, string>;
}

export interface KinshipRuleSet {
  /** Ordered: first matching rule wins. */
  rules: KinshipRule[];
  fallback: KinshipFallback;
}

/** A family's or user's own term for a path key. */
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
}
