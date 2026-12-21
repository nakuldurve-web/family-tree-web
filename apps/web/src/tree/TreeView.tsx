/**
 * The tree drawn as SVG from @ft/layout positions: drag to pan, pinch or wheel to zoom,
 * tap a card to select. Cards show the display name, life years, a sex colour accent and
 * the kinship term relative to the viewer.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import type { Id, TreeState } from '@ft/core';
import { layoutAncestors, layoutDescendants, layoutNeighborhood, type LayoutNode, type LayoutResult } from '@ft/layout';
import type { Kinship, Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { t } from '../i18n';

export type TreeMode = 'family' | 'ancestors' | 'descendants';

export const CARD_W = 156;
export const CARD_H = 84;
const MIN_K = 0.2;
const MAX_K = 2.5;

export function computeLayout(state: TreeState, rootId: Id, mode: TreeMode): LayoutResult {
  const opts = { nodeWidth: CARD_W, nodeHeight: CARD_H, hGap: 20, partnerGap: 14, vGap: 56 };
  if (mode === 'ancestors') return layoutAncestors(state, rootId, { ...opts, maxUp: 6 });
  if (mode === 'descendants') return layoutDescendants(state, rootId, { ...opts, maxDown: 6 });
  return layoutNeighborhood(state, rootId, 3, opts);
}

/**
 * Splits a name over at most two lines of about `max` characters, breaking between words
 * (Marathi full names carry three parts); the second line is clipped.
 */
export function wrapName(text: string, max: number): string[] {
  if (Array.from(text).length <= max) return [text];
  const words = text.split(' ');
  let first = '';
  let i = 0;
  for (; i < words.length; i++) {
    const next = first ? `${first} ${words[i]}` : (words[i] ?? '');
    if (Array.from(next).length > max && first) break;
    first = next;
  }
  if (i >= words.length) return [clip(first, max)];
  return [clip(first, max), clip(words.slice(i).join(' '), max)];
}

/** Cuts text to about `max` characters (grapheme-safe enough for names), adding "…". */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}

interface View {
  x: number;
  y: number;
  k: number;
}

interface Props {
  state: TreeState;
  rootId: Id;
  mode: TreeMode;
  namer: Namer;
  kinship: Kinship;
  selectedId: Id | null;
  viewerPersonId: Id | null;
  onSelect(personId: Id): void;
  /** A bottom sheet covers the lower part: centre higher up. */
  panelOpen?: boolean;
}

export function TreeView({ state, rootId, mode, namer, kinship, selectedId, viewerPersonId, onSelect, panelOpen }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 360, h: 500 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const layout = useMemo(() => (state.persons[rootId] ? computeLayout(state, rootId, mode) : null), [state, rootId, mode]);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth || 360, h: el.clientHeight || 500 });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const centre = useCallback(
    (k = 1) => {
      if (!layout) return;
      const root = layout.nodes.find((n) => n.id === layout.rootNodeId);
      if (!root) return;
      const width = layout.bounds.maxX - layout.bounds.minX;
      const fit = (size.w - 24) / Math.max(1, width);
      const kk = Math.max(0.5, Math.min(k, size.w < 500 ? 0.85 : 1, fit));
      const fits = width * kk <= size.w - 16;
      // On phones the person sheet covers the lower half; on wide screens it sits at the side.
      const sheet = panelOpen && size.w < 896;
      const at = mode === 'descendants' ? 0.15 : mode === 'ancestors' ? (sheet ? 0.4 : 0.75) : sheet ? 0.24 : 0.45;
      const xShift = panelOpen && !sheet ? -192 : 0;
      const cx = fits ? (layout.bounds.minX + layout.bounds.maxX) / 2 : root.x + root.width / 2;
      setView({ k: kk, x: size.w / 2 + xShift - cx * kk, y: size.h * at - (root.y + root.height / 2) * kk });
    },
    [layout, size.w, size.h, mode, panelOpen],
  );

  // Re-centre when the root or the view changes, and when people are added or removed unless
  // the user has moved the view since (so a new relative comes into sight).
  const centredFor = useRef('');
  const userMoved = useRef(false);
  const nodeCount = layout?.nodes.length ?? 0;
  useEffect(() => {
    if (!layout) return;
    const key = `${rootId}|${mode}|${size.w}|${size.h}`;
    const keyWithCount = `${key}|${nodeCount}`;
    if (centredFor.current === keyWithCount) return;
    const sameView = centredFor.current.startsWith(`${key}|`);
    centredFor.current = keyWithCount;
    if (sameView && userMoved.current) return;
    userMoved.current = false;
    centre();
  }, [rootId, mode, layout, centre, size.w, size.h, nodeCount]);

  // ── gestures ──
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ startX: number; startY: number; moved: boolean; pid: Id | null; pinch?: { dist: number; k: number; cx: number; cy: number; vx: number; vy: number } } | null>(null);

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    userMoved.current = true;
    setView((v) => {
      const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
      const f = k / v.k;
      return { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f };
    });
  }, []);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrap.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  function onPointerDown(e: PointerEvent<SVGSVGElement>) {
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 1) {
      const pid = (e.target as Element).closest?.('[data-pid]')?.getAttribute('data-pid') ?? null;
      gesture.current = { startX: p.x, startY: p.y, moved: false, pid };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) {
        gesture.current = {
          startX: 0,
          startY: 0,
          moved: true,
          pid: null,
          pinch: { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: view.k, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, vx: view.x, vy: view.y },
        };
      }
    }
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    if (!pointers.current.has(e.pointerId)) return;
    const prev = pointers.current.get(e.pointerId)!;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (!g) return;
    if (g.pinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const k = Math.min(MAX_K, Math.max(MIN_K, g.pinch.k * (dist / g.pinch.dist)));
      const f = k / g.pinch.k;
      userMoved.current = true;
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      setView({ k, x: cx - (g.pinch.cx - g.pinch.vx) * f, y: cy - (g.pinch.cy - g.pinch.vy) * f });
      return;
    }
    if (!g.moved && Math.hypot(p.x - g.startX, p.y - g.startY) > 6) g.moved = true;
    if (g.moved) {
      userMoved.current = true;
      setView((v) => ({ ...v, x: v.x + (p.x - prev.x), y: v.y + (p.y - prev.y) }));
    }
  }

  function onPointerUp(e: PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      if (g && !g.moved && g.pid && e.type === 'pointerup') onSelect(g.pid);
      gesture.current = null;
    } else if (pointers.current.size === 1) {
      // One finger lifted from a pinch: continue as a pan without a jump.
      const [only] = [...pointers.current.values()];
      gesture.current = only ? { startX: only.x, startY: only.y, moved: true, pid: null } : null;
    }
  }

  function onWheel(e: WheelEvent<SVGSVGElement>) {
    const p = local(e);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomAt(factor, p.x, p.y);
  }

  // React's onWheel is passive: stop the page from scrolling or zooming with a native listener.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const stop = (ev: Event) => ev.preventDefault();
    el.addEventListener('wheel', stop, { passive: false });
    return () => el.removeEventListener('wheel', stop);
  }, []);

  if (!layout) return <div className="tree-wrap" ref={wrap} />;

  return (
    <div className="tree-wrap" ref={wrap}>
      <svg
        className="tree-svg"
        width={size.w}
        height={size.h}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        role="group"
        aria-label={t('tree.tabs.tree')}
      >
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {layout.edges.map((e, i) => (
            <polyline key={i} className={`edge edge-${e.kind}${e.linkKind && e.linkKind !== 'birth' ? ' edge-nonbirth' : ''}`} points={e.points.map((p) => `${p.x},${p.y}`).join(' ')} />
          ))}
          {layout.nodes.map((n) =>
            n.kind === 'union' ? (
              <rect key={n.id} className="union-node" x={n.x} y={n.y} width={n.width} height={n.height} rx={n.width / 2} />
            ) : (
              <Card
                key={n.id}
                node={n}
                state={state}
                name={n.personId ? namer(n.personId) : ''}
                term={n.personId && n.personId !== viewerPersonId ? (kinship(n.personId)?.label ?? '') : ''}
                selected={!!n.personId && n.personId === selectedId}
                isViewer={!!n.personId && n.personId === viewerPersonId}
                onSelect={onSelect}
              />
            ),
          )}
        </g>
      </svg>
      <div className="zoom-controls">
        <button type="button" className="icon-button raised" aria-label={t('tree.zoomIn')} onClick={() => zoomAt(1.25, size.w / 2, size.h / 2)}>
          +
        </button>
        <button type="button" className="icon-button raised" aria-label={t('tree.zoomOut')} onClick={() => zoomAt(0.8, size.w / 2, size.h / 2)}>
          −
        </button>
        <button
          type="button"
          className="icon-button raised"
          aria-label={t('tree.recenter')}
          onClick={() => {
            userMoved.current = false;
            centre();
          }}
        >
          ◎
        </button>
      </div>
    </div>
  );
}

const Card = memo(function Card({
  node,
  state,
  name,
  term,
  selected,
  isViewer,
  onSelect,
}: {
  node: LayoutNode;
  state: TreeState;
  name: string;
  term: string;
  selected: boolean;
  isViewer: boolean;
  onSelect(id: Id): void;
}) {
  const p = node.personId ? state.persons[node.personId] : undefined;
  const hidden = node.kind === 'hidden' || !p;
  const placeholder = !!p?.placeholder;
  const label = hidden
    ? t('tree.hidden')
    : placeholder
      ? p?.sex === 'male'
        ? t('tree.unknownFather')
        : p?.sex === 'female'
          ? t('tree.unknownMother')
          : t('tree.unknownParent')
      : name || t('tree.noName');
  const years = !hidden && !placeholder && node.personId ? lifeYears(state, node.personId) : '';
  const sex = p?.sex ?? 'unknown';
  const cls = ['pcard', `sex-${sex}`, hidden ? 'card-hidden' : '', placeholder ? 'card-placeholder' : '', selected ? 'card-selected' : '', node.duplicateOf ? 'card-duplicate' : '', isViewer ? 'card-viewer' : '']
    .filter(Boolean)
    .join(' ');
  const interactive = !hidden && !!node.personId;
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    if ((e.key === 'Enter' || e.key === ' ') && node.personId) {
      e.preventDefault();
      onSelect(node.personId);
    }
  };
  const a11y = [label, years, isViewer ? t('tree.you') : term].filter(Boolean).join(', ');
  // Name (one or two lines), years, term: stacked and centred vertically.
  const lines: Array<{ text: string; cls: string; y: number }> = [];
  let y = 0;
  for (const part of wrapName(label, 19)) {
    y += 17;
    lines.push({ text: part, cls: 'card-name', y });
  }
  if (years) {
    y += 17;
    lines.push({ text: years, cls: 'card-years', y });
  }
  if (isViewer || term) {
    y += 18;
    lines.push({ text: isViewer ? t('tree.you') : clip(term, 20), cls: isViewer ? 'card-you' : 'card-term', y });
  }
  const top = (node.height - y) / 2 - 3;
  return (
    <g
      className={cls}
      transform={`translate(${node.x},${node.y})`}
      {...(interactive ? { 'data-pid': node.personId, role: 'button', tabIndex: 0, 'aria-label': a11y, onKeyDown: onKey } : { 'aria-hidden': true })}
    >
      <rect className="card-bg" width={node.width} height={node.height} rx={10} />
      {!hidden && !placeholder && <rect className="card-accent" width={6} height={node.height} rx={3} />}
      {lines.map((l, i) => (
        <text key={i} className={l.cls} x={14} y={top + l.y}>
          {l.text}
        </text>
      ))}
      {node.collapsedBranch && <circle className="card-more" cx={node.width - 10} cy={10} r={4} />}
    </g>
  );
});
