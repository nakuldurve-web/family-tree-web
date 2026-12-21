/* PUBLIC API CONTRACT — renderer-agnostic tree layout (positions only). */
export type { LayoutOptions, LayoutNode, LayoutEdge, LayoutResult, Viewport } from './types';
export { DEFAULTS as LAYOUT_DEFAULTS } from './options';
export { layoutDescendants, layoutAncestors, layoutHourglass, layoutNeighborhood, layoutForest } from './views';
export { visibleIn } from './visible';
