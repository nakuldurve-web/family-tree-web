/* PUBLIC API — see each module for the rules it implements. */
export * from './model';

// construction & ids
export { sortByBirthOrder, type SiblingKey } from './birth-order';
export { DEFAULT_PRIVACY, newId, emptyTree } from './construction';

// hybrid logical clock
export { hlcTick, hlcReceive, compareHlc, parseHlc, formatHlc, type HlcParts } from './hlc';

// applying changes
export { applyOp, applyOps, type ApplyContext } from './apply';
export { authorize, type AuthorizeOptions } from './authorize';
export { validateState, type StateIssue } from './validate';

// selectors & graph
export { getPerson, roleOf, memberForPerson, activeMember } from './selectors';
export {
  parentsOf,
  childrenOf,
  siblingsOf,
  unionsOf,
  spousesOf,
  relativeAge,
  ancestorsOf,
  descendantsOf,
  findPaths,
  generationOf,
  isMinor,
  resolveAttribute,
  createGraph,
  TreeGraph,
  type FindPathsOptions,
  type AttributeResolution,
} from './graph';

// privacy
export {
  audienceFor,
  canSee,
  visibleGroups,
  createVisibility,
  projectState,
  opAffectsVisibility,
  projectOp,
  type Visibility,
} from './privacy';
