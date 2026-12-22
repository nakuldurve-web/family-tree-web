/* Public layout types (renderer-agnostic: positions and edges only). */
import type { Id } from '@ft/core';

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
  /** Side of the square 'union' nodes (default 10). */
  unionSize?: number;
  /** Horizontal gap between the trees of a forest (layoutForest only; default 3 × hGap). */
  treeGap?: number;
  /**
   * layoutForest only: when two people of one tree married each other (or cousins'
   * lines otherwise join), draw their whole family in both branches instead of once.
   * The repeated boxes carry `duplicateOf`; each person's primary box is the one under
   * their own parents, and no same-person line is drawn between boxes of one tree. At
   * most MAX_REPEATS people are expanded again, so data full of such marriages cannot
   * make the drawing explode. Default false: every family is drawn once.
   */
  repeatFamilies?: boolean;
}

export interface LayoutNode {
  /** Unique per drawn box (a person drawn twice because of pedigree collapse gets two node ids). */
  id: string;
  kind: 'person' | 'union' | 'hidden';
  personId?: Id;
  /**
   * The union a 'union' node draws. Two people with several unions (married
   * again) get one node for all of them, carrying the first union's id; absent
   * for an implicit couple (co-parents with no union record) or when a partner is hidden.
   */
  unionId?: Id;
  /** Top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * 0 = root generation, negative = ancestors, positive = descendants.
   * A union node carries its partners' generation; it sits in the gap below their row.
   */
  generation: number;
  /** When this box repeats a person already drawn elsewhere, the node id of the primary box. */
  duplicateOf?: string;
  /**
   * Has hidden (collapsed) relatives in the layout direction: cut by `collapsed`,
   * maxUp/maxDown or the neighbourhood step limit. Only relatives the viewer may
   * see (not isHidden) count, so the flag reveals nothing about hidden people.
   */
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

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
}
