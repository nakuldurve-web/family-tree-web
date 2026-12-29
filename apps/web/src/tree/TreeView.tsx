/**
 * The tree canvas: draws a @ft/layout result as SVG and handles pan and zoom.
 *
 * Drag (or one finger) pans, two fingers pinch-zoom, Ctrl+wheel (and trackpad pinch) zooms
 * around the cursor, a plain wheel pans, a double tap or double click zooms in. Panning
 * and zooming only change one transform (written straight to the DOM every frame); the
 * cards re-render only when the view moves far enough to change which cards are on screen
 * (culled with visibleIn) or how much they show (full card, name only, coloured box).
 */
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { Id, TreeState } from '@ft/core';
import { visibleIn, type LayoutEdge, type LayoutNode, type LayoutResult } from '@ft/layout';
import type { Calls, Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { useThumb } from '../media/cache';
import { num, t } from '../i18n';
import { CARD_H, CARD_W, type Chip, type ChipAction, type Chips } from './explorer';
import { Icon } from '../ui/Icon';
import { initialOf } from '../ui/Avatar';
import { letters, letterWidth, textWidth } from '../ui/letters';
import {
  clamp,
  cullRect,
  detailFor,
  easeInOut,
  fitView,
  lerpView,
  MAX_K,
  minZoomFor,
  panBy,
  pinchView,
  placeAt,
  sameView,
  toScreen,
  worldRect,
  zoomAround,
  type Detail,
  type Insets,
  type Size,
  type View,
} from './viewport';

export { CARD_H, CARD_W };

/**
 * Splits a name over at most two lines as wide as about `max` English letters, breaking between
 * words (Marathi full names carry three parts); the second line is clipped.
 */
export function wrapName(text: string, max: number): string[] {
  if (textWidth(text) <= max) return [text];
  const words = text.split(' ');
  let first = '';
  let i = 0;
  for (; i < words.length; i++) {
    const next = first ? `${first} ${words[i]}` : (words[i] ?? '');
    if (textWidth(next) > max && first) break;
    first = next;
  }
  if (i >= words.length) return [clip(first, max)];
  return [clip(first, max), clip(words.slice(i).join(' '), max)];
}

/** Cuts text to the width of about `max` English letters, between letters as they are read, adding "…". */
export function clip(text: string, max: number): string {
  if (textWidth(text) <= max) return text;
  let out = '';
  let w = 0;
  for (const x of letters(text)) {
    w += letterWidth(x);
    if (out && w > max - 1) break;
    out += x;
  }
  return `${out.trimEnd()}…`;
}

/** What the canvas should do after its layout changes. */
export type ViewRequest = { seq: number } & ({ kind: 'fit' } | { kind: 'focus'; personId: Id; highlight: boolean; zoomIn?: boolean });

export interface TreeViewHandle {
  fit(): void;
  zoomBy(factor: number): void;
  /** Animates to the person's card; false when they are not drawn. */
  centreOn(personId: Id, highlight?: boolean): boolean;
  current(): View;
}

interface Props {
  state: TreeState;
  treeId: string;
  /** Profile photo (media id) per person, drawn on cards at full detail. */
  photos?: ReadonlyMap<Id, Id>;
  layout: LayoutResult | null;
  /** When this changes the view is framed again (saved view, else fit or focus). */
  viewKey: string;
  savedView?: View | undefined;
  /** Framing without a saved view: the whole layout, or the focus person at a readable size. */
  frame: 'fit' | 'focus';
  focusId: Id | null;
  /** Height (0–1 of the free area) at which the focus person is placed. */
  focusAt?: number;
  namer: Namer;
  /** A woman's name before marriage, for her card ("": none). */
  birthNamer: Namer;
  calls: Calls;
  selectedId: Id | null;
  viewerPersonId: Id | null;
  /** The viewer's direct line, highlighted. */
  line: ReadonlySet<Id>;
  chips: ReadonlyMap<Id, Chips>;
  request: ViewRequest | null;
  onSelect(personId: Id): void;
  onChip(personId: Id, dir: 'up' | 'down', chip: Chip): void;
  /** "Centre on me" / "Centre on selected" for someone not drawn here. */
  onMissing(personId: Id): void;
  onViewChange?(view: View): void;
  /** A bottom sheet covers the lower part (phones) or a side panel the right (wide screens). */
  panelOpen?: boolean;
  children?: ReactNode;
}

const reducedMotion = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const transformOf = (v: View): string => `translate(${v.x.toFixed(2)},${v.y.toFixed(2)}) scale(${v.k.toFixed(5)})`;

export const TreeView = forwardRef<TreeViewHandle, Props>(function TreeView(props, ref) {
  const { state, treeId, photos, layout, viewKey, namer, birthNamer, calls, selectedId, viewerPersonId, line, chips, onSelect, panelOpen } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const viewRef = useRef<View>({ x: 0, y: 0, k: 1 });
  /** The view the cards were last rendered for (culling and detail). */
  const [committed, setCommitted] = useState<View>({ x: 0, y: 0, k: 1 });
  const committedKey = useRef('');
  const [flash, setFlash] = useState<Id | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const bounds = layout?.bounds ?? null;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const sheet = !!panelOpen && size.w < 896;
  const insets: Insets = useMemo(
    () => ({ top: 16, left: 16, right: panelOpen && !sheet ? 400 : 64, bottom: sheet ? Math.round(size.h * 0.55) : 16 }),
    [panelOpen, sheet, size.h],
  );
  const minK = useMemo(() => minZoomFor(bounds, size.w > 0 ? size : { w: 360, h: 500 }), [bounds, size]);
  const minKRef = useRef(minK);
  minKRef.current = minK;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setSize((s) => {
      const w = el.clientWidth || 360;
      const h = el.clientHeight || 500;
      return s.w === w && s.h === h ? s : { w, h };
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── applying a view ──
  const raf = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commit = useCallback((force = false) => {
    const v = viewRef.current;
    const s = sizeRef.current;
    if (s.w === 0) return;
    const c = cullRect(v, s);
    const b = layoutRef.current?.bounds;
    // The whole tree is inside: nothing changes until the cards' detail does.
    const all = !!b && c.x <= b.minX && c.y <= b.minY && c.x + c.width >= b.maxX && c.y + c.height >= b.maxY;
    const key = all ? `${detailFor(v.k)}|all` : `${detailFor(v.k)}|${c.x}|${c.y}|${c.width}|${c.height}`;
    if (force || key !== committedKey.current) {
      committedKey.current = key;
      setCommitted(v);
    }
  }, []);
  const apply = useCallback(() => {
    const v = viewRef.current;
    gRef.current?.setAttribute('transform', transformOf(v));
    gRef.current?.parentElement?.setAttribute('data-zoom', v.k.toFixed(3));
    if (zoomLabel.current) zoomLabel.current.textContent = `${num(Math.round(v.k * 100))}%`;
    commit();
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => propsRef.current.onViewChange?.(viewRef.current), 400);
  }, [commit]);
  const setView = useCallback(
    (v: View) => {
      if (![v.x, v.y, v.k].every(Number.isFinite) || v.k <= 0) return;
      viewRef.current = v;
      if (!raf.current) {
        raf.current = requestAnimationFrame(() => {
          raf.current = 0;
          apply();
        });
      }
    },
    [apply],
  );
  useEffect(() => () => {
    cancelAnimationFrame(raf.current);
    clearTimeout(saveTimer.current);
  }, []);

  // ── animation ──
  /** The view was moved since it was last framed: do not re-frame it when people are added. */
  const userMoved = useRef(false);
  const anim = useRef(0);
  /** Where a running animation is going (so quick repeated zoom taps add up). */
  const animTarget = useRef<View | null>(null);
  const stopAnim = () => {
    cancelAnimationFrame(anim.current);
    anim.current = 0;
    animTarget.current = null;
  };
  const animateTo = useCallback(
    (target: View) => {
      stopAnim();
      const from = viewRef.current;
      const s = sizeRef.current;
      if (reducedMotion() || sameView(from, target) || s.w === 0) {
        setView(target);
        return;
      }
      const start = performance.now();
      const ms = 320;
      animTarget.current = target;
      const tick = (now: number) => {
        const p = Math.min(1, (now - start) / ms);
        viewRef.current = lerpView(from, target, easeInOut(p), s);
        apply();
        anim.current = p < 1 ? requestAnimationFrame(tick) : 0;
        if (p >= 1) animTarget.current = null;
      };
      anim.current = requestAnimationFrame(tick);
    },
    [apply, setView],
  );

  const nodeOf = useCallback((pid: Id): LayoutNode | undefined => layout?.nodes.find((n) => n.personId === pid && !n.duplicateOf), [layout]);

  const fitTarget = useCallback((): View | null => {
    if (!bounds || sizeRef.current.w === 0) return null;
    return fitView(bounds, sizeRef.current, insets, minKRef.current, 1);
  }, [bounds, insets]);

  /** The focus person at a readable size; the whole layout when that fits at a readable size too. */
  const focusTarget = useCallback(
    (pid: Id | null, zoomIn = false): View | null => {
      const s = sizeRef.current;
      if (!layout || s.w === 0) return null;
      const fit = fitTarget();
      if (!zoomIn && fit && fit.k >= (s.w < 500 ? 0.6 : 0.75)) return fit;
      const n = (pid && nodeOf(pid)) || layout.nodes.find((x) => x.id === layout.rootNodeId);
      if (!n) return fit;
      const k = zoomIn ? Math.max(viewRef.current.k, s.w < 500 ? 0.8 : 1) : s.w < 500 ? 0.8 : 1;
      const cx = insets.left + (s.w - insets.left - insets.right) / 2;
      const cy = insets.top + (s.h - insets.top - insets.bottom) * (pid === propsRef.current.focusId ? (propsRef.current.focusAt ?? 0.42) : 0.42);
      return placeAt(n.x + n.width / 2, n.y + n.height / 2, cx, cy, clamp(k, minKRef.current, MAX_K));
    },
    [layout, nodeOf, fitTarget, insets],
  );

  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const centreOn = useCallback(
    (pid: Id, highlight = false, zoomIn = true): boolean => {
      if (!nodeOf(pid)) return false;
      const v = focusTarget(pid, zoomIn);
      if (v) animateTo(v);
      if (highlight) {
        setFlash(pid);
        clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => setFlash(null), 2600);
      }
      return true;
    },
    [nodeOf, focusTarget, animateTo],
  );
  useEffect(() => () => clearTimeout(flashTimer.current), []);

  const zoomBy = useCallback(
    (f: number) => {
      const s = sizeRef.current;
      userMoved.current = true;
      animateTo(zoomAround(animTarget.current ?? viewRef.current, f, s.w / 2, s.h / 2, minKRef.current, MAX_K));
    },
    [animateTo],
  );
  const fit = useCallback(() => {
    const v = fitTarget();
    if (v) animateTo(v);
    userMoved.current = false;
  }, [fitTarget, animateTo]);

  useImperativeHandle(ref, () => ({ fit, zoomBy, centreOn: (pid, h) => centreOn(pid, h), current: () => viewRef.current }), [fit, zoomBy, centreOn]);

  // ── framing: a new view key (or the first measurement) frames; a resize keeps the centre ──
  const framedFor = useRef('');
  const lastSize = useRef<Size>({ w: 0, h: 0 });
  /** A chip was tapped: keep that card where it was on screen when the layout changes. */
  const anchor = useRef<{ personId: Id; sx: number; sy: number } | null>(null);
  const handledReq = useRef(0);
  const framedLayout = useRef<LayoutResult | null>(null);
  const framedPanel = useRef(!!panelOpen);
  useLayoutEffect(() => {
    if (size.w === 0 || !layout) return;
    const prev = lastSize.current;
    lastSize.current = size;
    const frameNow = () => {
      stopAnim();
      const v = props.frame === 'fit' ? fitTarget() : focusTarget(props.focusId);
      if (v) setView(v);
      userMoved.current = false;
    };
    const layoutChanged = framedLayout.current !== layout || framedPanel.current !== !!panelOpen;
    framedLayout.current = layout;
    framedPanel.current = !!panelOpen;
    if (framedFor.current !== viewKey) {
      framedFor.current = viewKey;
      anchor.current = null;
      const saved = props.savedView;
      if (saved && visibleIn(layout, worldRect(saved, size)).nodes.some((n) => n.kind === 'person')) {
        stopAnim();
        setView(saved);
        userMoved.current = true;
      } else frameNow();
      return;
    }
    // People added or removed: frame again so they come into sight, unless the view was moved.
    if (layoutChanged && !userMoved.current && !anchor.current && (!props.request || props.request.seq === handledReq.current)) {
      frameNow();
      return;
    }
    if (prev.w > 0 && (prev.w !== size.w || prev.h !== size.h)) {
      const v = viewRef.current;
      setView(panBy(v, (size.w - prev.w) / 2, (size.h - prev.h) / 2));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey, layout, size, panelOpen]);

  // After a chip: hold the card still. After a request: fit or go to someone.
  useLayoutEffect(() => {
    if (!layout || size.w === 0) return;
    const a = anchor.current;
    if (a) {
      anchor.current = null;
      const n = nodeOf(a.personId);
      if (n) {
        const v = viewRef.current;
        const now = toScreen(v, n.x + n.width / 2, n.y + n.height / 2);
        stopAnim();
        setView(panBy(v, a.sx - now.x, a.sy - now.y));
      }
    }
    const r = props.request;
    if (r && r.seq !== handledReq.current) {
      handledReq.current = r.seq;
      if (r.kind === 'fit') fit();
      else {
        centreOn(r.personId, r.highlight, r.zoomIn ?? true);
        userMoved.current = true;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, props.request, size.w]);

  // The person panel opened (or another person was chosen): bring their card out from under it.
  useEffect(() => {
    if (!selectedId || !panelOpen || size.w === 0) return;
    const n = nodeOf(selectedId);
    if (!n) return;
    const v = animTarget.current ?? viewRef.current;
    const a = toScreen(v, n.x, n.y);
    const b = toScreen(v, n.x + n.width, n.y + n.height);
    const inside = a.x >= insets.left - 4 && a.y >= insets.top - 4 && b.x <= size.w - insets.right + 4 && b.y <= size.h - insets.bottom + 4;
    if (inside) return;
    const k = Math.max(v.k, 0.6);
    const cx = insets.left + (size.w - insets.left - insets.right) / 2;
    const cy = insets.top + (size.h - insets.top - insets.bottom) / 2;
    animateTo(placeAt(n.x + n.width / 2, n.y + n.height / 2, cx, cy, clamp(k, minKRef.current, MAX_K)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, panelOpen, size.w > 0]);

  // ── gestures ──
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startX: number;
    startY: number;
    moved: boolean;
    pid: Id | null;
    chip: { pid: Id; dir: 'up' | 'down' } | null;
    pinch?: { start: View; a: { x: number; y: number }; b: { x: number; y: number } };
  } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrap.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  function onPointerDown(e: PointerEvent<SVGSVGElement>) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stopAnim();
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 1) {
      const target = e.target as Element;
      const chipEl = target.closest?.('[data-chip]');
      const chip = chipEl ? { pid: chipEl.getAttribute('data-chip') as Id, dir: chipEl.getAttribute('data-dir') as 'up' | 'down' } : null;
      const pid = chip ? null : (target.closest?.('[data-pid]')?.getAttribute('data-pid') ?? null);
      gesture.current = { startX: p.x, startY: p.y, moved: false, pid, chip };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) gesture.current = { startX: 0, startY: 0, moved: true, pid: null, chip: null, pinch: { start: viewRef.current, a, b } };
    }
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (!g) return;
    if (g.pinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      userMoved.current = true;
      if (a && b) setView(pinchView(g.pinch.start, g.pinch.a, g.pinch.b, a, b, minKRef.current, MAX_K));
      return;
    }
    if (!g.moved && Math.hypot(p.x - g.startX, p.y - g.startY) > 6) g.moved = true;
    if (g.moved) {
      userMoved.current = true;
      setView(panBy(viewRef.current, p.x - prev.x, p.y - prev.y));
    }
  }

  function onPointerUp(e: PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    const p = local(e);
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      gesture.current = null;
      commit();
      if (!g || g.moved || e.type !== 'pointerup') return;
      if (g.chip) {
        tapChip(g.chip.pid, g.chip.dir, p);
        lastTap.current = null;
        return;
      }
      const now = performance.now();
      const last = lastTap.current;
      if (last && now - last.t < 320 && Math.hypot(p.x - last.x, p.y - last.y) < 30) {
        lastTap.current = null;
        userMoved.current = true;
        animateTo(zoomAround(viewRef.current, 2, p.x, p.y, minKRef.current, MAX_K));
        return;
      }
      lastTap.current = { t: now, x: p.x, y: p.y };
      if (g.pid) onSelect(g.pid);
    } else if (pointers.current.size === 1) {
      // One finger lifted from a pinch: continue as a pan without a jump.
      const [only] = [...pointers.current.values()];
      gesture.current = only ? { startX: only.x, startY: only.y, moved: true, pid: null, chip: null } : null;
    }
  }

  const tapChip = (pid: Id, dir: 'up' | 'down', at?: { x: number; y: number }) => {
    const chip = propsRef.current.chips.get(pid)?.[dir];
    if (!chip) return;
    userMoved.current = true;
    const n = nodeOf(pid);
    if (n) {
      const s = toScreen(viewRef.current, n.x + n.width / 2, n.y + n.height / 2);
      anchor.current = { personId: pid, sx: s.x, sy: s.y };
    } else if (at) anchor.current = null;
    propsRef.current.onChip(pid, dir, chip);
  };

  // Wheel: native listener (React's is passive) so the page neither scrolls nor zooms.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (ev: globalThis.WheelEvent) => {
      ev.preventDefault();
      stopAnim();
      userMoved.current = true;
      const r = el.getBoundingClientRect();
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? r.height : 1;
      const dx = ev.deltaX * unit;
      const dy = ev.deltaY * unit;
      if (ev.ctrlKey || ev.metaKey) {
        // Trackpad pinches send many small deltas, mouse wheels a few big ones: cap each step.
        setView(zoomAround(viewRef.current, Math.exp(-clamp(dy, -60, 60) * 0.006), ev.clientX - r.left, ev.clientY - r.top, minKRef.current, MAX_K));
      } else if (ev.shiftKey && dx === 0) setView(panBy(viewRef.current, -dy, 0));
      else setView(panBy(viewRef.current, -dx, -dy));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    // Safari's own pinch gesture events would zoom the page.
    const stop = (ev: Event) => ev.preventDefault();
    el.addEventListener('gesturestart', stop);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', stop);
    };
  }, [setView]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const target = e.target as Element;
    if (target.closest?.('button, input, select, [role=button]') && target !== e.currentTarget) {
      if (e.key !== '+' && e.key !== '-' && e.key !== '=' && !e.key.startsWith('Arrow')) return;
      if (target.closest?.('button, input, select')) return;
    }
    const s = sizeRef.current;
    const step = 80;
    const map: Record<string, () => void> = {
      ArrowLeft: () => setView(panBy(viewRef.current, step, 0)),
      ArrowRight: () => setView(panBy(viewRef.current, -step, 0)),
      ArrowUp: () => setView(panBy(viewRef.current, 0, step)),
      ArrowDown: () => setView(panBy(viewRef.current, 0, -step)),
      '+': () => animateTo(zoomAround(viewRef.current, 1.25, s.w / 2, s.h / 2, minKRef.current, MAX_K)),
      '=': () => animateTo(zoomAround(viewRef.current, 1.25, s.w / 2, s.h / 2, minKRef.current, MAX_K)),
      '-': () => animateTo(zoomAround(viewRef.current, 0.8, s.w / 2, s.h / 2, minKRef.current, MAX_K)),
      '0': fit,
    };
    const f = map[e.key];
    if (f && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      userMoved.current = e.key !== '0';
      f();
    }
  }

  // ── what to draw ──
  const detail = detailFor(committed.k);
  const visible = useMemo(() => {
    if (!layout || size.w === 0) return { nodes: [] as LayoutNode[], edges: [] as LayoutEdge[] };
    return visibleIn(layout, cullRect(committed, size));
  }, [layout, committed, size]);
  const lineMarks = useMemo(() => lineMarksOf(layout, line), [layout, line]);
  // Chips grow as cards shrink, so they stay big enough to tap.
  const chipScale = clamp(0.75 / committed.k, 1, 2.2);

  const selectedDrawn = !!selectedId && !!nodeOf(selectedId);
  const viewerDrawn = !!viewerPersonId;

  return (
    <div className={`tree-wrap${sheet ? ' sheet-open' : ''}`} ref={wrap} onKeyDown={onKeyDown}>
      {layout && (
        <svg
          className={`tree-svg detail-${detail}`}
          width={size.w || undefined}
          height={size.h || undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          role="group"
          aria-label={t('tree.canvasHelp')}
          tabIndex={0}
        >
          <defs>
            <clipPath id="ft-avatar-clip" clipPathUnits="objectBoundingBox">
              <circle cx="0.5" cy="0.5" r="0.5" />
            </clipPath>
          </defs>
          <g ref={gRef} transform={transformOf(viewRef.current)}>
            {visible.edges.map((e) => (
              <path
                key={`${e.from}>${e.to}>${e.kind}`}
                className={`edge edge-${e.kind}${e.linkKind && e.linkKind !== 'birth' ? ' edge-nonbirth' : ''}${lineMarks.edges.has(e) ? ' edge-line' : ''}`}
                d={roundedPath(e.points, EDGE_RADIUS)}
              />
            ))}
            {visible.nodes.map((n) =>
              n.kind === 'union' ? (
                <circle key={n.id} className={`union-node${lineMarks.unions.has(n.id) ? ' union-line' : ''}`} cx={n.x + n.width / 2} cy={n.y + n.height / 2} r={Math.min(n.width, n.height) / 2 + 0.5} />
              ) : (
                <Card
                  key={n.id}
                  node={n}
                  state={state}
                  treeId={treeId}
                  photoId={n.personId && n.kind !== 'hidden' && (detail !== 'box' || visible.nodes.length <= MAX_BOX_PHOTOS) ? (photos?.get(n.personId) ?? null) : null}
                  detail={detail}
                  name={n.personId ? namer(n.personId) : ''}
                  before={detail === 'full' && n.personId ? birthNamer(n.personId) : ''}
                  term={detail === 'full' && n.personId && n.personId !== viewerPersonId ? calls(n.personId) : ''}
                  selected={!!n.personId && n.personId === selectedId}
                  isViewer={!!n.personId && n.personId === viewerPersonId}
                  onLine={!!n.personId && line.has(n.personId)}
                  flash={!!n.personId && n.personId === flash && !n.duplicateOf}
                  onSelect={onSelect}
                />
              ),
            )}
            {/* Chips above every card, so a neighbour never covers one. */}
            {detail !== 'box' &&
              visible.nodes.map((n) => {
                const c = n.personId && !n.duplicateOf ? chips.get(n.personId) : undefined;
                return c ? (
                  <NodeChips key={`chips-${n.id}`} node={n} chips={c} scale={chipScale} showClose={n.personId === selectedId} name={n.personId ? namer(n.personId) : ''} onChip={tapChip} />
                ) : null;
              })}
          </g>
        </svg>
      )}
      {props.children}
      <div className={`zoom-controls${sheet ? ' zoom-controls-top' : ''}`}>
        <button type="button" className="icon-button raised" aria-label={t('tree.zoomIn')} title={t('tree.zoomIn')} onClick={() => zoomBy(1.4)}>
          <Icon name="add" />
        </button>
        <span className="zoom-level" aria-hidden="true" ref={zoomLabel}>
          {num(Math.round(viewRef.current.k * 100))}%
        </span>
        <button type="button" className="icon-button raised" aria-label={t('tree.zoomOut')} title={t('tree.zoomOut')} onClick={() => zoomBy(1 / 1.4)}>
          <Icon name="remove" />
        </button>
        <button type="button" className="icon-button raised" aria-label={t('tree.fit')} title={t('tree.fit')} onClick={fit} disabled={!layout}>
          <Icon name="fit" />
        </button>
        {viewerDrawn && (
          <button
            type="button"
            className="icon-button raised"
            aria-label={t('tree.centreMe')}
            title={t('tree.centreMe')}
            onClick={() => {
              userMoved.current = true;
              if (viewerPersonId && !centreOn(viewerPersonId, true)) props.onMissing(viewerPersonId);
            }}
          >
            <Icon name="person" />
          </button>
        )}
        {selectedId && (
          <button
            type="button"
            className="icon-button raised"
            aria-label={t('tree.centreSelected')}
            title={t('tree.centreSelected')}
            onClick={() => {
              userMoved.current = true;
              if (selectedDrawn) centreOn(selectedId, true);
              else props.onMissing(selectedId);
            }}
          >
            <Icon name="target" />
          </button>
        )}
      </div>
    </div>
  );
});

/** Edges and union nodes on the viewer's direct line (parent to child, both on the line). */
function lineMarksOf(layout: LayoutResult | null, line: ReadonlySet<Id>): { edges: Set<LayoutEdge>; unions: Set<string> } {
  const edges = new Set<LayoutEdge>();
  const unions = new Set<string>();
  if (!layout || line.size === 0) return { edges, unions };
  const person = new Map<string, Id>();
  for (const n of layout.nodes) if (n.personId) person.set(n.id, n.personId);
  const on = (nodeId: string): boolean => {
    const p = person.get(nodeId);
    return !!p && line.has(p);
  };
  const partnersOnLine = new Map<string, LayoutEdge[]>();
  for (const e of layout.edges) if (e.kind === 'partner' && on(e.from)) partnersOnLine.set(e.to, [...(partnersOnLine.get(e.to) ?? []), e]);
  for (const e of layout.edges) {
    if (e.kind === 'parent-child' && on(e.from) && on(e.to)) edges.add(e);
    if (e.kind === 'union-child' && on(e.to)) {
      const ps = partnersOnLine.get(e.from);
      if (!ps) continue;
      edges.add(e);
      unions.add(e.from);
      for (const p of ps) edges.add(p);
    }
  }
  return { edges, unions };
}

/** Corner radius of the elbow connectors. */
const EDGE_RADIUS = 12;

/** A polyline as a path whose corners are rounded (radius r, shrunk on short segments). */
export function roundedPath(points: ReadonlyArray<{ x: number; y: number }>, r: number): string {
  const first = points[0];
  if (!first) return '';
  let d = `M${first.x},${first.y}`;
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    const next = points[i + 1];
    if (!next) {
      d += `L${p.x},${p.y}`;
      break;
    }
    const prev = points[i - 1]!;
    const inLen = Math.hypot(p.x - prev.x, p.y - prev.y);
    const outLen = Math.hypot(next.x - p.x, next.y - p.y);
    const k = Math.min(r, inLen / 2, outLen / 2);
    if (k < 0.5 || inLen === 0 || outLen === 0) {
      d += `L${p.x},${p.y}`;
      continue;
    }
    const ax = p.x - ((p.x - prev.x) / inLen) * k;
    const ay = p.y - ((p.y - prev.y) / inLen) * k;
    const bx = p.x + ((next.x - p.x) / outLen) * k;
    const by = p.y + ((next.y - p.y) / outLen) * k;
    d += `L${round1(ax)},${round1(ay)}Q${p.x},${p.y} ${round1(bx)},${round1(by)}`;
  }
  return d;
}
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * About how wide `text` is in the card chip font (Baloo 2, 12.5px, semibold; scale by size/12.5 for other sizes), for sizing
 * the chip behind it: Devanagari signs above and below a letter add no width, and a joined letter adds half.
 */
export function chipTextWidth(text: string): number {
  let w = 0;
  let last = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    const joined = last === 0x094d;
    last = c;
    if ((c >= 0x0900 && c <= 0x0903) || (c >= 0x093a && c <= 0x094f && c !== 0x093d) || (c >= 0x0951 && c <= 0x0957) || c === 0x0962 || c === 0x0963) w += c === 0x093f || c === 0x0940 ? 2.5 : c === 0x093e || (c >= 0x0949 && c <= 0x094c) ? 3.6 : 0;
    else if (c >= 0x0900 && c <= 0x097f) w += joined ? 4.5 : 8.6;
    else if (ch === ' ') w += 3.2;
    else if (/[A-Z]/.test(ch)) w += 7.4;
    else if (/[mw]/.test(ch)) w += 9.2;
    else if (/[ijlt'().,]/.test(ch)) w += 3.6;
    else w += 6.4;
  }
  return w;
}

const CHIP_KEY: Record<ChipAction, Parameters<typeof t>[0]> = {
  open: 'tree.chip.open',
  close: 'tree.chip.close',
  tree: 'tree.chip.tree',
  parents: 'tree.chip.parents',
  higher: 'tree.chip.higher',
  depth: 'tree.chip.depth',
  remove: 'tree.chip.remove',
};

function chipLabel(chip: Chip, dir: 'up' | 'down', name: string): string {
  if (chip.action === 'open' && dir === 'up') return t('tree.chip.openUp', { n: chip.count, name });
  if (chip.action === 'close' && dir === 'up') return t('tree.chip.closeUp', { name });
  return t(CHIP_KEY[chip.action], { n: chip.count, name });
}

/** The person's picture: a circle around (cx, middle of the card), larger the less text there is beside it. */
const AVATAR: Record<Detail, { cx: number; r: number }> = {
  full: { cx: 33, r: 24 },
  name: { cx: 35, r: 27 },
  box: { cx: CARD_W / 2, r: 38 },
};
/** With more people than this on screen, zoomed-out boxes stay plain rather than load a photo each. */
const MAX_BOX_PHOTOS = 600;
const CHIP_H = 19;
/** A line of the name before marriage. */
const NEE_H = 15;

const Card = memo(function Card({
  node,
  state,
  treeId,
  photoId,
  detail,
  name,
  before,
  term,
  selected,
  isViewer,
  onLine,
  flash,
  onSelect,
}: {
  node: LayoutNode;
  state: TreeState;
  treeId: string;
  /** The person's profile photo (null: none, or not drawn at this zoom). */
  photoId: Id | null;
  detail: Detail;
  name: string;
  /** Her name before marriage, or "". */
  before: string;
  term: string;
  selected: boolean;
  isViewer: boolean;
  onLine: boolean;
  flash: boolean;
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
  const years = !hidden && !placeholder && node.personId && detail === 'full' ? lifeYears(state, node.personId) : '';
  const sex = p?.sex ?? 'unknown';
  const cls = [
    'pcard',
    `sex-${sex}`,
    hidden ? 'card-hidden' : '',
    placeholder ? 'card-placeholder' : '',
    selected ? 'card-selected' : '',
    node.duplicateOf ? 'card-duplicate' : '',
    isViewer ? 'card-viewer' : '',
    onLine ? 'card-line' : '',
    flash ? 'card-flash' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const interactive = !hidden && !!node.personId;
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    if ((e.key === 'Enter' || e.key === ' ') && node.personId) {
      e.preventDefault();
      onSelect(node.personId);
    }
  };
  const nee = !hidden && !placeholder && before ? t('tree.nee', { name: before }) : '';
  const a11y = [label, nee && t('tree.neeLong', { name: before }), lifeYears(state, node.personId ?? ''), isViewer ? t('tree.you') : term].filter(Boolean).join(', ');

  const { src: photoSrc } = useThumb(treeId, photoId);
  // Every real person has a picture on their card: their photo, or their initial. A zoomed-out box is
  // too small for a letter to read, so there it is the photo or nothing.
  const withAvatar = !hidden && !placeholder && (detail !== 'box' || photoSrc !== null);
  const { cx, r } = AVATAR[detail];
  const textX = withAvatar ? cx + r + 8 : detail === 'full' ? 14 : 18;
  const room = node.width - textX - 8;
  // Her whole name before marriage runs across the bottom of the card, below everything else.
  const neeLines = nee && detail === 'full' ? wrapName(nee, /[\u0900-\u097f]/.test(nee) ? 30 : 27) : [];
  const upper = node.height - (neeLines.length > 0 ? neeLines.length * NEE_H + 7 : 0);
  const cy = upper / 2;
  const lines: Array<{ text: string; cls: string; y: number }> = [];
  let chip: { text: string; y: number; you: boolean } | null = null;
  let top = 0;
  if (detail === 'full') {
    // Name (one or two lines), years, term chip: stacked and centred beside the picture.
    let y = 0;
    const nameLines = wrapName(label, withAvatar ? 13 : 19);
    for (const part of nameLines) {
      y += /[\u0900-\u097f]/.test(part) ? 19.5 : 18; // Devanagari has signs above and below the line.
      lines.push({ text: part, cls: 'card-name', y });
    }
    if (years) {
      y += 16;
      lines.push({ text: years, cls: 'card-years', y });
    }
    if (isViewer || term) {
      y += 5;
      chip = { text: isViewer ? t('tree.you') : clip(term, withAvatar ? 15 : 22), y, you: isViewer };
      y += CHIP_H;
    }
    top = (upper - y) / 2 - 1;
  } else if (detail === 'name') {
    const parts = wrapName(label, withAvatar ? 9 : 10);
    let y = 0;
    for (const part of parts) {
      y += 27;
      lines.push({ text: part, cls: 'card-name-big', y });
    }
    top = (node.height - y) / 2 - 4;
  }
  const chipW = chip ? Math.min(room, Math.round(chipTextWidth(chip.text) * 1.04 + 14)) : 0;

  return (
    <g
      className={cls}
      transform={`translate(${node.x},${node.y})`}
      {...(interactive ? { 'data-pid': node.personId, role: 'button', tabIndex: detail === 'box' ? -1 : 0, 'aria-label': a11y, onKeyDown: onKey } : { 'aria-hidden': true })}
    >
      {flash && <rect className="card-flash-ring" x={-8} y={-8} width={node.width + 16} height={node.height + 16} rx={22} />}
      <rect className="card-bg" width={node.width} height={node.height} rx={16} />
      {withAvatar && (
        <g className="card-avatar">
          <circle cx={cx} cy={cy} r={r} />
          {photoSrc ? (
            <image
              href={photoSrc}
              x={cx - r}
              y={cy - r}
              width={r * 2}
              height={r * 2}
              preserveAspectRatio="xMidYMid slice"
              clipPath="url(#ft-avatar-clip)"
            />
          ) : (
            <text fontSize={Math.round(r * 0.95)} x={cx} y={cy + r * 0.36} textAnchor="middle">
              {initialOf(label)}
            </text>
          )}
          {photoSrc && <circle className="card-avatar-ring" cx={cx} cy={cy} r={r} />}
        </g>
      )}
      {lines.map((l, i) => (
        <text key={i} className={l.cls} x={textX} y={top + l.y}>
          {l.text}
        </text>
      ))}
      {neeLines.map((l, i) => (
        <text key={`nee${i}`} className="card-years card-nee" x={node.width / 2} y={upper + (i + 1) * NEE_H - 5} textAnchor="middle">
          {l}
        </text>
      ))}
      {chip && (
        <g transform={`translate(${textX},${top + chip.y})`}>
          <rect className={chip.you ? 'card-you-bg' : 'card-term-bg'} width={chipW} height={CHIP_H} rx={6} />
          <text className={chip.you ? 'card-you' : 'card-term'} x={7} y={13.5}>
            {chip.text}
          </text>
        </g>
      )}
      {detail === 'box' && node.collapsedBranch && <circle className="card-more" cx={node.width / 2} cy={node.height} r={9} />}
    </g>
  );
});

/** A card's expand / collapse chips (collapse chips only on the selected card, to keep the tree uncluttered). */
const NodeChips = memo(function NodeChips({
  node,
  chips,
  scale,
  showClose,
  name,
  onChip,
}: {
  node: LayoutNode;
  chips: Chips;
  scale: number;
  showClose: boolean;
  name: string;
  onChip(id: Id, dir: 'up' | 'down'): void;
}) {
  const shown: Array<['up' | 'down', Chip]> = [];
  if (chips.up && (chips.up.action !== 'close' || showClose)) shown.push(['up', chips.up]);
  if (chips.down && (chips.down.action !== 'close' || showClose)) shown.push(['down', chips.down]);
  if (shown.length === 0) return null;
  return (
    <g transform={`translate(${node.x},${node.y})`}>
      {shown.map(([dir, chip]) => (
        <ChipButton key={dir} node={node} dir={dir} chip={chip} scale={scale} label={chipLabel(chip, dir, name || t('tree.noName'))} onChip={onChip} />
      ))}
    </g>
  );
});

function ChipButton({ node, dir, chip, scale, label, onChip }: { node: LayoutNode; dir: 'up' | 'down'; chip: Chip; scale: number; label: string; onChip(id: Id, dir: 'up' | 'down'): void }) {
  const expand = chip.action !== 'close' && chip.action !== 'remove';
  const text = expand ? (chip.count > 0 ? `+${chip.count > 999 ? '999' : chip.count}` : '+') : chip.action === 'remove' ? '×' : '−';
  const h = 26;
  const w = expand ? Math.max(34, 14 + Array.from(text).length * 9) : 26;
  const cx = node.width / 2;
  // Nudged just outside the card edge, so the chip does not cover the name.
  const cy = dir === 'down' ? node.height + 5 : -5;
  return (
    <g
      className={`chip-btn ${expand ? 'chip-expand' : 'chip-collapse'} chip-${dir}`}
      transform={`translate(${cx},${cy}) scale(${scale})`}
      data-chip={node.personId}
      data-dir={dir}
      role="button"
      tabIndex={0}
      aria-label={label}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && node.personId) {
          e.preventDefault();
          e.stopPropagation();
          onChip(node.personId, dir);
        }
      }}
    >
      <title>{label}</title>
      {/* A larger invisible target, so the chip is easy to tap. */}
      <rect className="chip-hit" x={-Math.max(w, 44) / 2} y={-20} width={Math.max(w, 44)} height={40} />
      <rect className="chip-bg" x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} />
      <text className="chip-text" x={0} y={5.5} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}
