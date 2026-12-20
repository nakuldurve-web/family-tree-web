/**
 * Raw graph paths → kin steps.
 *
 * A raw path only knows parent / child / spouse moves. Kinship terms are built
 * on siblings, so every "up to a parent X, then down to a different child Y"
 * pair becomes one sibling step to Y, carrying Y's age relative to the person
 * before X. A "down to a child, then up to that child's other parent" pair is
 * NOT a sibling relation and stays as two steps (e.g. "S.M": son's mother).
 * Spouse steps carry the crossed union's status (for "~current" / "~former" /
 * "~widowed" qualifiers) and kind (for "~engaged" / "~married"); the path key
 * never shows either.
 */
import { createGraph, type GraphPath, type GraphStep, type Id, type ParentLinkKind, type Sex, type TreeGraph, type TreeState, type Union } from '@ft/core';
import { ageOf, childCode, isSex, isSiblingStep, isUnionKind, isUnionStatus, parentCode, siblingCode, spouseCode } from './codes';
import type { AgeMark, KinPath, KinStep } from './types';

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Sex of any recorded person (deleted ones included: a path may be built from history). */
export function sexIn(state: TreeState, id: Id): Sex {
  if (!hasOwn(state.persons, id)) return 'unknown';
  const sex = state.persons[id]?.sex;
  return isSex(sex) ? sex : 'unknown';
}

function birthParents(g: TreeGraph, id: Id): Set<Id> {
  return new Set(g.parentsOf(id, ['birth']).map((p) => p.personId));
}

/**
 * Half-siblings share exactly one birth parent AND a different second birth
 * parent is recorded for at least one of them. Two brothers with only their
 * father entered are not provably half-siblings, so they count as full.
 */
export function isHalfSibling(g: TreeGraph, a: Id, b: Id): boolean {
  const pa = birthParents(g, a);
  const pb = birthParents(g, b);
  let shared = 0;
  for (const p of pa) if (pb.has(p)) shared++;
  return shared === 1 && (pa.size > 1 || pb.size > 1);
}

function ageMark(g: TreeGraph, sibling: Id, of: Id): AgeMark {
  const r = g.relativeAge(sibling, of);
  return r === 'elder' ? 'e' : r === 'younger' ? 'y' : 'u';
}

const linkOf = (s: GraphStep): ParentLinkKind => s.linkKind ?? 'unknown';

/** A recorded union (deleted ones included, as for sexIn); undefined when the id is missing or unknown. */
function unionIn(state: TreeState, unionId: Id | undefined): Partial<Union> | undefined {
  if (typeof unionId !== 'string' || !hasOwn(state.unions, unionId)) return undefined;
  const u: unknown = state.unions[unionId];
  return typeof u === 'object' && u !== null ? (u as Partial<Union>) : undefined;
}

function simpleStep(state: TreeState, s: GraphStep): KinStep {
  const sex = sexIn(state, s.personId);
  switch (s.kind) {
    case 'parent':
      return { code: parentCode(sex), link: linkOf(s), personId: s.personId };
    case 'child':
      return { code: childCode(sex), link: linkOf(s), personId: s.personId };
    case 'spouse': {
      const step: KinStep = { code: spouseCode(sex), link: 'union', personId: s.personId };
      // Status and kind only when well-formed: a malformed record must not satisfy a qualifier.
      const union = unionIn(state, s.unionId);
      if (isUnionStatus(union?.status)) step.unionStatus = union.status;
      if (isUnionKind(union?.kind)) step.unionKind = union.kind;
      return step;
    }
    default:
      // Unreachable for typed input; a deserialised path could carry anything.
      throw new Error(`@ft/kinship: unknown step kind "${String((s as { kind: unknown }).kind)}" in path`);
  }
}

function siblingStep(g: TreeGraph, prev: Id, up: GraphStep, down: GraphStep): KinStep {
  const y = down.personId;
  const upLink = linkOf(up);
  // The sibling bond is only as "birth" as both links through the shared parent.
  const link = upLink !== 'birth' ? upLink : linkOf(down);
  const step: KinStep = { code: siblingCode(sexIn(g.state, y)), age: ageMark(g, y, prev), link, personId: y };
  if (isHalfSibling(g, y, prev)) step.half = true;
  return step;
}

/** normalizePath with a prebuilt graph (the graph must be built from the state the path came from). */
export function normalizeWithGraph(g: TreeGraph, path: GraphPath): KinPath {
  const raw = path.steps;
  const steps: KinStep[] = [];
  let prev = path.from;
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] as GraphStep;
    const next = raw[i + 1];
    if (s.kind === 'parent' && next !== undefined && next.kind === 'child' && next.personId !== prev) {
      steps.push(siblingStep(g, prev, s, next));
      prev = next.personId;
      i++;
      continue;
    }
    steps.push(simpleStep(g.state, s));
    prev = s.personId;
  }
  return {
    viewerId: path.from,
    targetId: path.to,
    viewerSex: sexIn(g.state, path.from),
    targetSex: sexIn(g.state, path.to),
    steps,
  };
}

/** Pure: turns a raw graph path into kin steps. */
export function normalizePath(state: TreeState, path: GraphPath): KinPath {
  return normalizeWithGraph(createGraph(state), path);
}

/** One token of a path key: the code, with 'e'/'y' in front of sibling codes when the age is known. */
export function stepToken(s: KinStep): string {
  if (!isSiblingStep(s)) return s.code;
  const age = ageOf(s);
  return age === 'u' ? s.code : age + s.code;
}

/** Canonical key, e.g. "F.eB.W". The empty path (self) has the key "". */
export function pathKey(path: KinPath | KinStep[]): string {
  const steps = Array.isArray(path) ? path : path.steps;
  return steps.map(stepToken).join('.');
}
