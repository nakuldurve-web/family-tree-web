/**
 * The tree tab: the view picker ("Everyone", "My family", "My branch", "Ancestors",
 * "Descendants"), find-in-tree, the options sheet (expand / collapse all, generations,
 * sides, direct line, language), and the canvas. What each view draws is worked out in
 * explorer.ts; the choices, open branches and zoom are remembered per tree on the device.
 */
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Id, TreeState } from '@ft/core';
import { createSearch, VARIANTS, variantLabel, type Calls, type Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { localeTag, num, t, type MessageKey } from '../i18n';
import { safeLocalStorage } from '../sync/storage';
import { Modal } from '../ui/common';
import { useToast } from '../ui/toast';
import {
  applyChip,
  collapseAll,
  computeView,
  createContext,
  defaultPrefs,
  directLine,
  expandAll,
  parsePrefs,
  planReveal,
  realIds,
  resetRoot,
  rootOn,
  serializePrefs,
  showInEveryone,
  startOf,
  stepDepth,
  VIEW_KINDS,
  type BranchUp,
  type Chip,
  type ExplorerPrefs,
  type RootableView,
  type Side,
  type ViewKind,
} from './explorer';
import { TreeView, type TreeViewHandle, type ViewRequest } from './TreeView';
import { Icon } from '../ui/Icon';
import type { View } from './viewport';

const prefsKey = (userId: string, treeId: string) => `ft.explorer.${userId}.${treeId}`;
const HINT_KEY = 'ft.treeHint.dismissed';

/** Forgets the remembered view of a tree (after an import, so the new family opens as Everyone, fitted). */
export function forgetExplorerPrefs(userId: string, treeId: string): void {
  try {
    safeLocalStorage()?.removeItem(prefsKey(userId, treeId));
  } catch {
    // Nothing remembered.
  }
}

interface Props {
  state: TreeState;
  treeId: string;
  userId: string;
  viewerPersonId: Id | null;
  selectedId: Id | null;
  namer: Namer;
  birthNamer: Namer;
  calls: Calls;
  variant: string;
  onVariant(v: string): void;
  onSelect(personId: Id): void;
  panelOpen: boolean;
  /** "Start the tree from …" in the person panel. */
  rootRequest: { personId: Id; seq: number } | null;
  /** A family file was just imported: show Everyone, fitted. */
  importSeq: number;
  /** Profile photo (media id) per person, for the cards. */
  photos?: ReadonlyMap<Id, Id>;
}

export function TreeExplorer(props: Props) {
  const { state, treeId, userId, viewerPersonId, selectedId, namer, calls, variant } = props;
  const toast = useToast();
  const people = useMemo(() => realIds(state), [state]);
  const storage = safeLocalStorage();
  const key = prefsKey(userId, treeId);
  const [prefs, setPrefs] = useState<ExplorerPrefs>(() => parsePrefs(storage?.getItem(key), people.length) ?? defaultPrefs(people.length));
  const zoomRef = useRef<ExplorerPrefs['zoom']>(prefs.zoom);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const save = useCallback(() => {
    try {
      storage?.setItem(key, serializePrefs({ ...prefsRef.current, zoom: zoomRef.current }));
    } catch {
      // Not remembered on this device.
    }
  }, [storage, key]);
  useEffect(save, [prefs, save]);

  // A stand-in start for the person views when nobody is claimed: the first person added.
  const fallbackId = useMemo(
    () => people.slice().sort((a, b) => (state.persons[a]?.createdAt ?? 0) - (state.persons[b]?.createdAt ?? 0) || (a < b ? -1 : 1))[0] ?? null,
    [people, state],
  );
  const ctx = useMemo(() => createContext(state, viewerPersonId, fallbackId), [state, viewerPersonId, fallbackId]);
  const view = useMemo(() => computeView(ctx, prefs), [ctx, prefs]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const line = useMemo(() => directLine(ctx.graph, ctx.viewerId), [ctx]);

  const tree = useRef<TreeViewHandle>(null);
  const [request, setRequest] = useState<ViewRequest | null>(null);
  const seq = useRef(0);
  const ask = useCallback((r: Omit<ViewRequest, 'seq'> & ({ kind: 'fit' } | { kind: 'focus'; personId: Id; highlight: boolean; zoomIn?: boolean })) => {
    setRequest({ ...r, seq: ++seq.current } as ViewRequest);
  }, []);

  /** Shows someone: changes the view as little as needed to draw them, then centres and highlights them. */
  const reveal = useCallback(
    (personId: Id) => {
      const plan = planReveal(ctx, prefsRef.current, personId, viewRef.current);
      if (!plan) {
        toast.show(t('tree.findNotDrawable', { name: namer(personId) || t('tree.noName') }));
        return;
      }
      if (plan.prefs !== prefsRef.current) setPrefs(plan.prefs);
      ask({ kind: 'focus', personId, highlight: true });
    },
    [ctx, ask, namer, toast],
  );

  // Requests from outside: root on a person, an import just finished.
  const lastRoot = useRef(props.rootRequest?.seq ?? 0);
  useEffect(() => {
    const r = props.rootRequest;
    if (!r || r.seq === lastRoot.current) return;
    lastRoot.current = r.seq;
    setPrefs((p) => rootOn(p, r.personId));
  }, [props.rootRequest]);
  const lastImport = useRef(props.importSeq);
  useEffect(() => {
    if (props.importSeq === lastImport.current) return;
    lastImport.current = props.importSeq;
    zoomRef.current = {};
    setPrefs({ ...defaultPrefs(Math.max(31, people.length)), view: 'everyone' });
    ask({ kind: 'fit' });
  }, [props.importSeq, people.length, ask]);

  const onChip = useCallback(
    (personId: Id, dir: 'up' | 'down', chip: Chip) => {
      setPrefs((p) => applyChip(ctx, p, viewRef.current, personId, dir, chip));
    },
    [ctx],
  );

  const viewKeyRef = useRef('');
  const onViewChange = useCallback(
    (v: View) => {
      zoomRef.current = { ...zoomRef.current, [prefsRef.current.view]: { x: v.x, y: v.y, k: v.k, key: viewKeyRef.current } };
      save();
    },
    [save],
  );

  const setView = (v: ViewKind) => setPrefs((p) => ({ ...p, view: v }));
  const kind = prefs.view;
  const start = kind === 'everyone' || kind === 'branch' ? null : startOf(ctx, prefs, kind);
  const rootedView: RootableView | null = kind === 'branch' ? null : prefs.roots[kind] ? kind : null;
  const viewKey = [kind, rootedView ? prefs.roots[kind as RootableView] : '', start ?? '', kind === 'branch' ? `${prefs.branchUp}${prefs.side}` : '', kind === 'family' ? String(prefs.lineOnly) : '', view.roots.slice(0, 3).join(',')].join('|');
  viewKeyRef.current = viewKey;
  const saved = zoomRef.current[kind];

  const [optionsOpen, setOptionsOpen] = useState(false);
  const [notShownOpen, setNotShownOpen] = useState(false);
  const [hint, setHint] = useState(() => !storage?.getItem(HINT_KEY));
  const dismissHint = () => {
    setHint(false);
    try {
      storage?.setItem(HINT_KEY, '1');
    } catch {
      // Shown again next time.
    }
  };
  const coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

  return (
    <div className="explorer" data-view={kind} data-drawn={view.drawn.size}>
      <div className="tree-toolbar tree-toolbar-2">
        <FindInTree state={state} variant={variant} namer={namer} calls={calls} viewerPersonId={viewerPersonId} onPick={reveal} />
        <button type="button" className="button button-secondary button-small" onClick={() => setOptionsOpen(true)} aria-haspopup="dialog">
          <Icon name="tune" />
          {t('tree.options')}
        </button>
      </div>
      <div className="tree-toolbar">
        <div className="segmented small view-picker" role="radiogroup" aria-label={t('tree.views')}>
          {VIEW_KINDS.map((v) => (
            <label key={v} className={kind === v ? 'seg seg-on' : 'seg'}>
              <input type="radio" name="tree-view" checked={kind === v} onChange={() => setView(v)} />
              {t(`tree.view.${v}` as MessageKey)}
            </label>
          ))}
        </div>
      </div>
      <ViewBar
        prefs={prefs}
        setPrefs={setPrefs}
        start={start}
        rooted={rootedView}
        namer={namer}
        viewerPersonId={viewerPersonId}
        summary={kind === 'everyone' ? summaryOf(view.drawn.size, view.roots.length) : ''}
      />
      <TreeView
        ref={tree}
        state={state}
        treeId={treeId}
        {...(props.photos ? { photos: props.photos } : {})}
        layout={view.layout}
        viewKey={viewKey}
        savedView={saved && saved.key === viewKey ? saved : undefined}
        frame={kind === 'everyone' ? 'fit' : 'focus'}
        focusAt={kind === 'ancestors' ? 0.72 : kind === 'descendants' ? 0.2 : 0.42}
        focusId={view.focusId}
        namer={namer}
        birthNamer={props.birthNamer}
        calls={calls}
        selectedId={selectedId}
        viewerPersonId={viewerPersonId}
        line={line}
        chips={view.chips}
        request={request}
        onSelect={props.onSelect}
        onChip={onChip}
        onMissing={reveal}
        onViewChange={onViewChange}
        panelOpen={props.panelOpen}
      >
        {view.missing && (
          <div className={view.layout ? 'tree-note tree-note-top' : 'tree-note tree-note-center'} role="note">
            {view.missing === 'viewer' ? t('tree.needMe') : t(prefs.side === 'mother' ? 'tree.sideMissing.mother' : 'tree.sideMissing.father')}
          </div>
        )}
        {hint && view.layout && !view.missing && (
          <div className="tree-hint" role="note">
            <span>{coarse ? t('tree.hint') : t('tree.hintMouse')}</span>
            <button type="button" className="link-button" onClick={dismissHint}>
              {t('tree.hintOk')}
            </button>
          </div>
        )}
        {view.notShown.length > 0 && !props.panelOpen && (
          <button type="button" className="not-shown" onClick={() => setNotShownOpen(true)}>
            {view.notShown.length === 1 ? t('tree.notShownOne') : t('tree.notShown', { n: view.notShown.length })}
          </button>
        )}
      </TreeView>

      {optionsOpen && (
        <OptionsSheet
          prefs={prefs}
          maxUp={view.maxUp}
          maxDown={view.maxDown}
          variant={variant}
          onVariant={props.onVariant}
          onClose={() => setOptionsOpen(false)}
          onExpandAll={() => {
            setPrefs((p) => expandAll(p));
            setOptionsOpen(false);
            ask({ kind: 'fit' });
          }}
          onCollapse={() => {
            setPrefs((p) => collapseAll(p));
            setOptionsOpen(false);
            ask({ kind: 'fit' });
          }}
          setPrefs={setPrefs}
          rooted={rootedView}
          start={start}
          namer={namer}
        />
      )}
      {notShownOpen && (
        <NotShownList
          ids={view.notShown}
          state={state}
          namer={namer}
          onClose={() => setNotShownOpen(false)}
          onPick={(pid) => {
            setNotShownOpen(false);
            setPrefs((p) => showInEveryone(ctx, p, pid));
            ask({ kind: 'focus', personId: pid, highlight: true });
          }}
        />
      )}
    </div>
  );
}

function summaryOf(n: number, trees: number): string {
  return trees > 1 ? t('tree.summary.trees', { n, trees }) : t('tree.summary.everyone', { n });
}

/** The line under the toolbar: what the current view starts from, and its quick filters. */
function ViewBar({
  prefs,
  setPrefs,
  start,
  rooted,
  namer,
  viewerPersonId,
  summary,
}: {
  prefs: ExplorerPrefs;
  setPrefs(f: (p: ExplorerPrefs) => ExplorerPrefs): void;
  start: Id | null;
  rooted: RootableView | null;
  namer: Namer;
  viewerPersonId: Id | null;
  summary: string;
}) {
  const id = useId();
  const kind = prefs.view;
  const rootChip = rooted ? (
    <span className="root-chip">
      {t('tree.rootedAt', { name: namer(prefs.roots[rooted] ?? '') || t('tree.noName') })}
      <button type="button" className="root-chip-x" aria-label={t('tree.resetRoot')} title={t('tree.resetRoot')} onClick={() => setPrefs((p) => resetRoot(p, rooted))}>
        <Icon name="close" size={18} />
      </button>
    </span>
  ) : null;
  let body: React.ReactNode = null;
  if (kind === 'everyone') body = <span className="muted small">{summary}</span>;
  else if (kind === 'family')
    body = (
      <div className="segmented small" role="radiogroup" aria-label={t('tree.view.family')}>
        {([false, true] as const).map((only) => (
          <label key={String(only)} className={prefs.lineOnly === only ? 'seg seg-on' : 'seg'}>
            <input type="radio" name={`${id}-line`} checked={prefs.lineOnly === only} onChange={() => setPrefs((p) => ({ ...p, lineOnly: only }))} />
            {t(only ? 'tree.family.line' : 'tree.family.all')}
          </label>
        ))}
      </div>
    );
  else if (kind === 'branch')
    body = (
      <>
        <div className="segmented small" role="radiogroup" aria-label={t('tree.side')}>
          {(['both', 'father', 'mother'] as Side[]).map((s) => (
            <label key={s} className={prefs.side === s ? 'seg seg-on' : 'seg'}>
              <input type="radio" name={`${id}-side`} checked={prefs.side === s} onChange={() => setPrefs((p) => ({ ...p, side: s, expand: { ...p.expand, branch: { open: [], closed: [], extraRoots: [] } } }))} />
              {t(`tree.side.${s}` as MessageKey)}
            </label>
          ))}
        </div>
        <select
          className="small-select"
          aria-label={t('tree.branch.from')}
          value={prefs.branchUp}
          onChange={(e) => setPrefs((p) => ({ ...p, branchUp: Number(e.target.value) as BranchUp, expand: { ...p.expand, branch: { open: [], closed: [], extraRoots: [] } } }))}
        >
          {([1, 2, 3] as BranchUp[]).map((u) => (
            <option key={u} value={u}>
              {t(`tree.branch.up${u}` as MessageKey)}
            </option>
          ))}
        </select>
      </>
    );
  else if (!rooted && start) body = <span className="muted small">{start === viewerPersonId ? t('tree.rootedAt', { name: t('tree.you') }) : t('tree.rootedAt', { name: namer(start) || t('tree.noName') })}</span>;
  return (
    <div className="view-bar">
      {body}
      {rootChip}
    </div>
  );
}

function FindInTree({
  state,
  variant,
  namer,
  calls,
  viewerPersonId,
  onPick,
}: {
  state: TreeState;
  variant: string;
  namer: Namer;
  calls: Calls;
  viewerPersonId: Id | null;
  onPick(id: Id): void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const q = useDeferredValue(query);
  const search = useMemo(() => createSearch(state, variant), [state, variant]);
  const hits = useMemo(() => (q.trim() ? search(q, 8).filter((x) => state.persons[x] && !state.persons[x]!.placeholder) : []), [q, search, state]);
  const pick = (pid: Id) => {
    setOpen(false);
    setQuery('');
    (document.activeElement as HTMLElement | null)?.blur?.();
    onPick(pid);
  };
  return (
    <div className="find" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <label htmlFor={`${id}-q`} className="sr-only">
        {t('tree.find')}
      </label>
      <span className="find-icon">
        <Icon name="search" size={22} />
      </span>
      <input
        id={`${id}-q`}
        type="search"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        value={query}
        placeholder={t('tree.findPlaceholder')}
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && hits[0]) {
            e.preventDefault();
            pick(hits[0]);
          } else if (e.key === 'Escape') {
            setQuery('');
            setOpen(false);
          }
        }}
      />
      {open && q.trim() !== '' && (
        <ul className="find-list" id={`${id}-list`} role="listbox" aria-label={t('tree.find')}>
          {hits.length === 0 && <li className="find-none muted small">{t('tree.findNone')}</li>}
          {hits.map((pid) => (
            <li key={pid} role="option" aria-selected="false">
              <button type="button" className={`person-row sex-${state.persons[pid]?.sex ?? 'unknown'}`} onClick={() => pick(pid)}>
                <span className="person-row-name person-name">{namer(pid) || t('tree.noName')}</span>
                <span className="person-row-meta">{[lifeYears(state, pid), pid === viewerPersonId ? t('tree.you') : calls(pid)].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stepper({ label, value, onStep }: { label: string; value: number; onStep(delta: 1 | -1): void }) {
  const id = useId();
  return (
    <div className="stepper" role="group" aria-labelledby={id}>
      <span id={id} className="stepper-label">
        {label}
      </span>
      <button type="button" className="icon-button raised" aria-label={`${label}: ${t('tree.fewer')}`} disabled={value === 0} onClick={() => onStep(-1)}>
        <Icon name="remove" />
      </button>
      <output className="stepper-value" aria-live="polite">
        {value === Infinity ? t('tree.genAll') : num(value)}
      </output>
      <button type="button" className="icon-button raised" aria-label={`${label}: ${t('tree.more')}`} disabled={value === Infinity} onClick={() => onStep(1)}>
        <Icon name="add" />
      </button>
    </div>
  );
}

function OptionsSheet({
  prefs,
  maxUp,
  maxDown,
  variant,
  onVariant,
  onClose,
  onExpandAll,
  onCollapse,
  setPrefs,
  rooted,
  start,
  namer,
}: {
  prefs: ExplorerPrefs;
  maxUp: number;
  maxDown: number;
  variant: string;
  onVariant(v: string): void;
  onClose(): void;
  onExpandAll(): void;
  onCollapse(): void;
  setPrefs(f: (p: ExplorerPrefs) => ExplorerPrefs): void;
  rooted: RootableView | null;
  start: Id | null;
  namer: Namer;
}) {
  const id = useId();
  const kind = prefs.view;
  const d = prefs.depth[kind];
  const showUp = kind === 'family' || kind === 'ancestors';
  const showDown = kind !== 'ancestors';
  return (
    <Modal title={t('tree.optionsTitle')} onClose={onClose}>
      <div className="stack options">
        <div className="options-row">
          <button type="button" className="button" onClick={onExpandAll}>
            {t('tree.expandAll')}
          </button>
          <button type="button" className="button button-secondary" onClick={onCollapse}>
            {t('tree.collapseAll')}
          </button>
        </div>
        <p className="muted small">
          {t('tree.expandAllHelp')} {t('tree.collapseAllHelp')}
        </p>
        {showUp && <Stepper label={t('tree.genUp')} value={d.up} onStep={(delta) => setPrefs((p) => stepDepth(p, kind, 'up', delta, maxUp))} />}
        {showDown && <Stepper label={t('tree.genDown')} value={d.down} onStep={(delta) => setPrefs((p) => stepDepth(p, kind, 'down', delta, maxDown))} />}
        {kind === 'family' && (
          <label className="check">
            <input type="checkbox" className="switch" checked={prefs.lineOnly} onChange={(e) => setPrefs((p) => ({ ...p, lineOnly: e.target.checked }))} />
            <span>
              {t('tree.lineOnly')}
              <span className="help">{t('tree.lineOnlyHelp')}</span>
            </span>
          </label>
        )}
        {kind === 'branch' && (
          <>
            <fieldset className="fieldset">
              <legend>{t('tree.branch.from')}</legend>
              <div className="segmented small" role="radiogroup">
                {([1, 2, 3] as BranchUp[]).map((u) => (
                  <label key={u} className={prefs.branchUp === u ? 'seg seg-on' : 'seg'}>
                    <input type="radio" name={`${id}-up`} checked={prefs.branchUp === u} onChange={() => setPrefs((p) => ({ ...p, branchUp: u }))} />
                    {t(`tree.branch.up${u}` as MessageKey)}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="fieldset">
              <legend>{t('tree.side')}</legend>
              <div className="segmented small" role="radiogroup">
                {(['both', 'father', 'mother'] as Side[]).map((s) => (
                  <label key={s} className={prefs.side === s ? 'seg seg-on' : 'seg'}>
                    <input type="radio" name={`${id}-side`} checked={prefs.side === s} onChange={() => setPrefs((p) => ({ ...p, side: s }))} />
                    {t(`tree.side.${s}` as MessageKey)}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}
        {rooted && (
          <button type="button" className="button button-secondary" onClick={() => setPrefs((p) => resetRoot(p, rooted))}>
            {t('tree.resetRoot')} ({t('tree.rootedAt', { name: namer(start ?? '') || t('tree.noName') })})
          </button>
        )}
        <div className="field">
          <label htmlFor={`${id}-lang`}>{t('tree.language')}</label>
          <select id={`${id}-lang`} value={variant} onChange={(e) => onVariant(e.target.value)}>
            {VARIANTS.map((v) => (
              <option key={v.id} value={v.id}>
                {variantLabel(v.id)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Modal>
  );
}

function NotShownList({ ids, state, namer, onClose, onPick }: { ids: Id[]; state: TreeState; namer: Namer; onClose(): void; onPick(id: Id): void }) {
  const sorted = useMemo(() => {
    const coll = new Intl.Collator(localeTag(), { sensitivity: 'base' });
    return ids.map((pid) => ({ pid, name: namer(pid) })).sort((a, b) => coll.compare(a.name, b.name));
  }, [ids, namer]);
  return (
    <Modal title={t('tree.notShownTitle')} onClose={onClose}>
      <p className="muted small">{t('tree.notShownHelp')}</p>
      <ul className="people-list">
        {sorted.map(({ pid, name }) => (
          <li key={pid}>
            <button type="button" className={`person-row sex-${state.persons[pid]?.sex ?? 'unknown'}`} onClick={() => onPick(pid)}>
              <span className="person-row-name person-name">{name || t('tree.noName')}</span>
              <span className="person-row-meta">{lifeYears(state, pid)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
