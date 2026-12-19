/* PUBLIC API CONTRACT — renderer-agnostic tree layout (positions only). */
import type { Id, TreeState } from '@ft/core';

export interface LayoutOptions {
  /** Generations above/below the root to include. */
  maxUp?: number;
  maxDown?: number;
  nodeWidth?: number;
  nodeHeight?: number;
  /** Horizontal gap between sibling nodes / between partners. */
  hGap?: number;
  partnerGap?: number;
  /** Vertical gap between generations. */
  vGap?: number;
  /** Person ids whose descendants (down layouts) / ancestors (up layouts) are collapsed. */
  collapsed?: Id[];
  /** Persons hidden from the viewer (privacy); they are drawn as anonymous placeholders if structurally needed, else omitted. */
  isHidden?: (personId: Id) => boolean;
  /** Include step/adoptive/foster links (default true). */
  includeNonBirth?: boolean;
}

export interface LayoutNode {
  /** Unique per drawn box (a person drawn twice because of pedigree collapse gets two node ids). */
  id: string;
  kind: 'person' | 'union' | 'hidden';
  personId?: Id;
  unionId?: Id;
  /** Top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0 = root generation, negative = ancestors, positive = descendants. */
  generation: number;
  /** When this box repeats a person already drawn elsewhere, the node id of the primary box. */
  duplicateOf?: string;
  /** Has hidden (collapsed) relatives in the layout direction. */
  collapsedBranch?: boolean;
}

export interface LayoutEdge {
  from: string;
  to: string;
  kind: 'partner' | 'union-child' | 'parent-child' | 'same-person';
  linkKind?: 'birth' | 'adoptive' | 'step' | 'foster' | 'dattak' | 'unknown';
  /** Orthogonal polyline points for rendering. */
  points: Array<{ x: number; y: number }>;
}

export interface LayoutResult {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** Node id of the root person's box. */
  rootNodeId: string;
}

const todo = (name: string): never => { throw new Error(`@ft/layout: ${name} not implemented`); };

/** Root and their descendants: couples side by side, children under their union. */
export function layoutDescendants(_state: TreeState, _rootId: Id, _opts?: LayoutOptions): LayoutResult { return todo('layoutDescendants'); }
/** Root and their ancestors (pedigree), both parents per person. */
export function layoutAncestors(_state: TreeState, _rootId: Id, _opts?: LayoutOptions): LayoutResult { return todo('layoutAncestors'); }
/** Ancestors above and descendants below the root. */
export function layoutHourglass(_state: TreeState, _rootId: Id, _opts?: LayoutOptions): LayoutResult { return todo('layoutHourglass'); }
/** Everyone within `steps` relationship steps of the root (parents, children, spouses, siblings…). */
export function layoutNeighborhood(_state: TreeState, _rootId: Id, _steps: number, _opts?: LayoutOptions): LayoutResult { return todo('layoutNeighborhood'); }
/** Only nodes intersecting a viewport (for virtualised rendering). */
export function visibleIn(_layout: LayoutResult, _viewport: { x: number; y: number; width: number; height: number }): { nodes: LayoutNode[]; edges: LayoutEdge[] } { return todo('visibleIn'); }
