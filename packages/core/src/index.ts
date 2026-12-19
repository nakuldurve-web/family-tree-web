/* PUBLIC API CONTRACT — implementations replace the stubs; keep these signatures. */
import type { GregorianDay } from '@ft/dates';
import type {
  ApplyResult, Audience, AuthDecision, FieldGroup, GraphPath, Id, Member, Millis, OpBody, ParentLink,
  ParentLinkKind, Person, PrivacyDefaults, RelativeAge, Role, SiblingInfo, TreeSettings, TreeState, Union, UserId,
} from './model';
export * from './model';

const todo = (name: string): never => { throw new Error(`@ft/core: ${name} not implemented`); };

// ── construction & ids ──
export const DEFAULT_PRIVACY: PrivacyDefaults = undefined as unknown as PrivacyDefaults; // replaced by implementation
export function newId(): string { return todo('newId'); }
/** A new, empty tree whose only member is the owner. */
export function emptyTree(_settings: Partial<TreeSettings> & { name: string }, _owner: UserId, _now: Millis, _ownerName?: string): TreeState { return todo('emptyTree'); }

// ── hybrid logical clock ──
export function hlcTick(_prev: string | null, _nodeId: string, _nowMs: Millis): string { return todo('hlcTick'); }
export function hlcReceive(_local: string | null, _remote: string, _nodeId: string, _nowMs: Millis): string { return todo('hlcReceive'); }
export function compareHlc(_a: string, _b: string): number { return todo('compareHlc'); }

// ── applying changes ──
export interface ApplyContext { actor: UserId; now: Millis }
/** Pure: returns a new state (structural sharing) and the inverse bodies, or throws OpError. */
export function applyOp(_state: TreeState, _body: OpBody, _ctx: ApplyContext): ApplyResult { return todo('applyOp'); }
/** Applies bodies in order, atomically. */
export function applyOps(_state: TreeState, _bodies: OpBody[], _ctx: ApplyContext): ApplyResult { return todo('applyOps'); }
/** Permission check for an actor proposing a body. */
export function authorize(_state: TreeState, _actor: UserId, _body: OpBody): AuthDecision { return todo('authorize'); }

export interface StateIssue { code: string; message: string; ids: Id[] }
/** Full integrity check (cycles, dangling refs, >2 birth parents, duplicate primaries…). */
export function validateState(_state: TreeState): StateIssue[] { return todo('validateState'); }

// ── selectors & graph ──
export function getPerson(_state: TreeState, _id: Id): Person | undefined { return todo('getPerson'); }
export function roleOf(_state: TreeState, _userId: UserId): Role | null { return todo('roleOf'); }
export function memberForPerson(_state: TreeState, _personId: Id): Member | undefined { return todo('memberForPerson'); }
export function parentsOf(_state: TreeState, _id: Id, _kinds?: ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> { return todo('parentsOf'); }
export function childrenOf(_state: TreeState, _id: Id, _kinds?: ParentLinkKind[]): Array<{ personId: Id; link: ParentLink }> { return todo('childrenOf'); }
export function siblingsOf(_state: TreeState, _id: Id): SiblingInfo[] { return todo('siblingsOf'); }
export function unionsOf(_state: TreeState, _id: Id): Union[] { return todo('unionsOf'); }
export function spousesOf(_state: TreeState, _id: Id, _opts?: { currentOnly?: boolean }): Array<{ personId: Id; union: Union }> { return todo('spousesOf'); }
/** Age of `a` relative to `b` (e.g. 'elder' = a is older than b). Uses birth dates, then sibling rank. */
export function relativeAge(_state: TreeState, _a: Id, _b: Id): RelativeAge { return todo('relativeAge'); }
export function ancestorsOf(_state: TreeState, _id: Id, _maxDepth?: number): Array<{ personId: Id; depth: number }> { return todo('ancestorsOf'); }
export function descendantsOf(_state: TreeState, _id: Id, _maxDepth?: number): Array<{ personId: Id; depth: number }> { return todo('descendantsOf'); }
export interface FindPathsOptions { maxDepth?: number; maxPaths?: number; includeSpouses?: boolean; linkKinds?: ParentLinkKind[] }
/** Shortest relationship paths (parent/child/spouse steps), shortest first; several when pedigree collapse exists. */
export function findPaths(_state: TreeState, _from: Id, _to: Id, _opts?: FindPathsOptions): GraphPath[] { return todo('findPaths'); }
/** Generation number counting the founder as 1, or null if not descended. */
export function generationOf(_state: TreeState, _id: Id, _founderId?: Id): number | null { return todo('generationOf'); }
export function isMinor(_state: TreeState, _personId: Id, _today: GregorianDay): boolean { return todo('isMinor'); }
export interface AttributeResolution { value: string | number | boolean | null; sourcePersonId: Id; inherited: boolean; attributeId: Id }
/** Own value, else value inherited down the line given by `inherit`. */
export function resolveAttribute(_state: TreeState, _personId: Id, _key: string, _rule: { inherit: 'patrilineal' | 'matrilineal' | 'none'; keepOnMarriage: boolean }): AttributeResolution | null { return todo('resolveAttribute'); }

// ── privacy ──
export function audienceFor(_state: TreeState, _personId: Id, _group: FieldGroup, _today: GregorianDay): Audience { return todo('audienceFor'); }
export function canSee(_state: TreeState, _viewer: UserId, _personId: Id, _group: FieldGroup, _today: GregorianDay): boolean { return todo('canSee'); }
/** The state as `viewer` may see it: hidden fields/records removed. Never leaks hidden data. */
export function projectState(_state: TreeState, _viewer: UserId, _today: GregorianDay): TreeState { return todo('projectState'); }
/**
 * True when applying `body` can change what some viewer may see (privacy fields, roles, claims,
 * living status, guardians, merges, settings.privacy, membership). The server re-sends a fresh
 * projected snapshot to connected viewers after such ops instead of relying on projectOp.
 */
export function opAffectsVisibility(_body: OpBody): boolean { return todo('opAffectsVisibility'); }
/** An applied op as `viewer` may see it (redacted), or null if they should not receive it. `after` is the state after applying. */
export function projectOp(_body: OpBody, _after: TreeState, _viewer: UserId, _today: GregorianDay): OpBody | null { return todo('projectOp'); }
