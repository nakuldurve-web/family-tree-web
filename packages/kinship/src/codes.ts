/** Step-code tables shared by normalisation, pattern matching and descriptions. */
import type { ParentLinkKind, Sex, UnionKind, UnionStatus } from '@ft/core';
import type { AgeMark, EngagedWordKey, FallbackWordKey, KinStep, StepCode } from './types';

export const STEP_CODES: readonly StepCode[] = ['F', 'M', 'P', 'S', 'D', 'C', 'B', 'Z', 'Sb', 'H', 'W', 'Sp'];

export const PARENT_CODES: ReadonlySet<StepCode> = new Set<StepCode>(['F', 'M', 'P']);
export const CHILD_CODES: ReadonlySet<StepCode> = new Set<StepCode>(['S', 'D', 'C']);
export const SIBLING_CODES: ReadonlySet<StepCode> = new Set<StepCode>(['B', 'Z', 'Sb']);
export const SPOUSE_CODES: ReadonlySet<StepCode> = new Set<StepCode>(['H', 'W', 'Sp']);

/** Group aliases usable wherever a code is allowed in a pattern. */
export const ALIASES: ReadonlyMap<string, ReadonlySet<StepCode>> = new Map([
  ['Par', PARENT_CODES],
  ['Ch', CHILD_CODES],
  ['Sib', SIBLING_CODES],
  ['Spo', SPOUSE_CODES],
]);

const SEXES: ReadonlySet<string> = new Set<Sex>(['female', 'male', 'other', 'unknown']);

export function isSex(v: unknown): v is Sex {
  return typeof v === 'string' && SEXES.has(v);
}

export function isStepCode(v: unknown): v is StepCode {
  return typeof v === 'string' && (STEP_CODES as readonly string[]).includes(v);
}

/** 'other' and 'unknown' both map to the sex-neutral code. */
const bySex = (sex: Sex, male: StepCode, female: StepCode, neutral: StepCode): StepCode =>
  sex === 'male' ? male : sex === 'female' ? female : neutral;

export const parentCode = (sex: Sex): StepCode => bySex(sex, 'F', 'M', 'P');
export const childCode = (sex: Sex): StepCode => bySex(sex, 'S', 'D', 'C');
export const siblingCode = (sex: Sex): StepCode => bySex(sex, 'B', 'Z', 'Sb');
export const spouseCode = (sex: Sex): StepCode => bySex(sex, 'H', 'W', 'Sp');

export const isSiblingStep = (s: KinStep): boolean => SIBLING_CODES.has(s.code);
export const isSpouseStep = (s: KinStep): boolean => SPOUSE_CODES.has(s.code);

/** Age mark of a step for matching and keys: missing means unknown. */
export const ageOf = (s: KinStep): AgeMark => s.age ?? 'u';

/** Parent link kinds, in core's order. */
export const LINK_KINDS: readonly ParentLinkKind[] = ['birth', 'adoptive', 'step', 'foster', 'dattak', 'unknown'];

const UNION_STATUSES: ReadonlySet<string> = new Set<UnionStatus>(['current', 'divorced', 'separated', 'widowed', 'annulled', 'ended', 'unknown']);

export function isUnionStatus(v: unknown): v is UnionStatus {
  return typeof v === 'string' && UNION_STATUSES.has(v);
}

const UNION_KINDS: ReadonlySet<string> = new Set<UnionKind>(['marriage', 'partnership', 'engagement', 'unknown']);

export function isUnionKind(v: unknown): v is UnionKind {
  return typeof v === 'string' && UNION_KINDS.has(v);
}

/** Union statuses that "~former" stands for (and that make an engagement a broken one). */
export const FORMER_STATUSES: ReadonlySet<string> = new Set<UnionStatus>(['divorced', 'annulled', 'ended']);

/** A spouse step whose union is recorded as an engagement. */
export const isEngagedStep = (s: KinStep): boolean => isSpouseStep(s) && s.unionKind === 'engagement';

const ENGAGED_WORD_KEYS: readonly EngagedWordKey[] = ['H~engaged', 'W~engaged', 'Sp~engaged', 'H~engaged~former', 'W~engaged~former', 'Sp~engaged~former'];

/** Every key a fallback word table may have (KinshipFallback.words), in a stable order. */
export const FALLBACK_WORD_KEYS: readonly FallbackWordKey[] = [...STEP_CODES, 'eB', 'yB', 'eZ', 'yZ', 'eSb', 'ySb', ...ENGAGED_WORD_KEYS];

/** Grammatical gender of a step's word: m for F S B H, f for M D Z W, n for the sex-neutral codes. */
export type Gender = 'm' | 'f' | 'n';
const MASCULINE: ReadonlySet<StepCode> = new Set<StepCode>(['F', 'S', 'B', 'H']);
const FEMININE: ReadonlySet<StepCode> = new Set<StepCode>(['M', 'D', 'Z', 'W']);

export const genderOf = (code: StepCode): Gender => (MASCULINE.has(code) ? 'm' : FEMININE.has(code) ? 'f' : 'n');
