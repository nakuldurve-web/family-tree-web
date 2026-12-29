/**
 * "Tidy up" (owners, admins and editors; loaded on first use): fills in the gaps an imported
 * family file leaves, section by section, one item at a time or as a list. The to-do list is
 * computed from the tree as it is now (domain/tidy.ts), from the viewer's own projection.
 * Every change is an ordinary op with Undo; skipping (and settling an item without a change,
 * such as confirming a marriage as current) is remembered on this device only.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id, NameKind, Op, OpBody, Role, TreeState, UnionStatus, UserId } from '@ft/core';
import type { Namer } from '../domain/culture';
import { lifeYears, type DateInput } from '../domain/dates';
import { BuildError, type OpCtx } from '../domain/ops';
import { realPersons } from '../domain/roles';
import {
  birthOp,
  birthProblem,
  canApply,
  canTidy,
  deceasedOp,
  findTidyItems,
  formatProposed,
  livesInAllOps,
  livesInOp,
  livingOp,
  MARRIAGE_CHOICES,
  middleTypeFor,
  nameFixOp,
  openItems,
  readMarks,
  sexOp,
  TIDY_SECTIONS,
  todayUtc,
  unionStatusOp,
  writeMarks,
  type BirthItem,
  type LivingItem,
  type MarriageItem,
  type NameItem,
  type PlaceItem,
  type ProposedName,
  type SexItem,
  type TidyItem,
  type TidyList,
  type TidyMarks,
  type TidySection,
} from '../domain/tidy';
import { localMessage, num, t, type MessageKey } from '../i18n';
import { safeLocalStorage } from '../sync/storage';
import { Modal } from '../ui/common';
import { Icon } from '../ui/Icon';
import { DateField } from './PersonForm';

export interface TidyScreenProps {
  treeId: string;
  state: TreeState;
  userId: UserId;
  role: Role | null;
  namer: Namer;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
  onClose(): void;
  /** Opens straight at this section (from the Review tab). */
  initialSection?: TidySection;
}

/** Cards shown at once in list mode (more on request). */
const PAGE = 60;

interface Actions {
  state: TreeState;
  userId: UserId;
  namer: Namer;
  ctx(): OpCtx;
  /** Submits a change, offering Undo; false when it was refused. */
  apply(body: OpBody): boolean;
  /** Changes submitted together (move all), offered for Undo as one. */
  applied(ops: Op[], text: string): void;
  skip(key: string): void;
  unskip(key: string): void;
  /** Settled without a change. */
  done(key: string): void;
  skipped: ReadonlySet<string>;
  allowed(body: OpBody | null): boolean;
  /** Plain submit, for "move all". */
  submit(body: OpBody): Op | null;
}

/** The last change, with Undo. Shown inside the dialog (toasts sit below a modal dialog). */
interface LastChange {
  text: string;
  ops: Op[];
  failed?: boolean;
}

export function TidyScreen(props: TidyScreenProps) {
  const { treeId, state, userId, role, namer, submit, undo, onClose, initialSection } = props;
  const [last, setLast] = useState<LastChange | null>(null);
  const [marks, setMarks] = useState<TidyMarks>(() => readMarks(safeLocalStorage(), userId, treeId));
  const [section, setSection] = useState<TidySection | null>(initialSection ?? null);
  const today = useMemo(() => todayUtc(), []);
  const list = useMemo<TidyList>(() => findTidyItems(state, { userId, today }), [state, userId, today]);
  const empty = useMemo(() => realPersons(state).length === 0, [state]);

  const update = (f: (m: TidyMarks) => TidyMarks) => {
    setMarks((m) => {
      const next = f(m);
      writeMarks(safeLocalStorage(), userId, treeId, next);
      return next;
    });
  };
  const without = (xs: string[], key: string) => xs.filter((x) => x !== key);

  const actions: Actions = {
    state,
    userId,
    namer,
    ctx: () => ({ state, userId, now: Date.now() }),
    apply(body) {
      const op = submit(body);
      setLast(op ? { text: t('tidy.saved'), ops: [op] } : { text: t('tidy.failed'), ops: [], failed: true });
      return !!op;
    },
    applied: (ops, text) => setLast({ text, ops }),
    skip: (key) => update((m) => ({ ...m, skipped: [...without(m.skipped, key), key] })),
    unskip: (key) => update((m) => ({ ...m, skipped: without(m.skipped, key) })),
    done: (key) => update((m) => ({ skipped: without(m.skipped, key), done: [...without(m.done, key), key] })),
    skipped: new Set(marks.skipped),
    allowed: (body) => body === null || canApply(state, userId, body, today),
    submit,
  };

  const undoLast = () => {
    if (!last) return;
    for (const op of [...last.ops].reverse()) undo(op.opId);
    setLast({ text: t('tree.undone'), ops: [] });
  };
  useEffect(() => {
    if (!last || last.ops.length > 0) return;
    const timer = setTimeout(() => setLast(null), 5000);
    return () => clearTimeout(timer);
  }, [last]);

  const title = section ? t(`tidy.section.${section}` as MessageKey) : t('tidy.title');
  return (
    <Modal title={title} onClose={onClose} wide tall>
      {!canTidy(role) ? (
        <p className="muted">{t('tidy.notEditor')}</p>
      ) : empty ? (
        <p className="center-page" aria-busy="true">
          {t('tidy.loading')}
        </p>
      ) : section === null ? (
        <Overview list={list} marks={marks} onOpen={setSection} />
      ) : (
        <SectionView key={section} section={section} items={list[section]} marks={marks} actions={actions} onBack={() => setSection(null)} />
      )}
      <div className="tidy-undo-slot" role="status" aria-live="polite">
        {last && (
          <div className={last.failed ? 'tidy-undo tidy-undo-failed' : 'tidy-undo'}>
            <span>{last.text}</span>
            {last.ops.length > 0 && (
              <button type="button" className="link-button tidy-undo-button" onClick={undoLast}>
                {t('common.undo')}
              </button>
            )}
            <button type="button" className="icon-button" aria-label={t('tidy.dismiss')} onClick={() => setLast(null)}>
              <Icon name="close" />
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Overview({ list, marks, onOpen }: { list: TidyList; marks: TidyMarks; onOpen(s: TidySection): void }) {
  const counts = TIDY_SECTIONS.map((s) => [s, openItems<{ key: string }>(list[s], marks).length] as const);
  const total = counts.reduce((n, [, c]) => n + c, 0);
  return (
    <div className="stack tidy-overview">
      <p className="muted">{t('tidy.intro')}</p>
      {total === 0 && <p className="banner">{t('tidy.allDone')}</p>}
      <ul className="tidy-sections" aria-label={t('tidy.sections')}>
        {counts.map(([s, n]) => (
          <li key={s}>
            <button type="button" className="tidy-section-button" onClick={() => onOpen(s)}>
              <span className="tidy-section-text">
                <strong>{t(`tidy.section.${s}` as MessageKey)}</strong>
                <span className="muted small">{t(`tidy.section.${s}.short` as MessageKey)}</span>
              </span>
              <span className={n > 0 ? 'badge tidy-count' : 'tidy-count tidy-count-zero'} aria-label={t('tidy.left', { n })}>
                {n > 0 ? num(n) : '✓'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SectionView({ section, items, marks, actions, onBack }: { section: TidySection; items: TidyItem[]; marks: TidyMarks; actions: Actions; onBack(): void }) {
  const id = useId();
  const [mode, setMode] = useState<'one' | 'list'>('one');
  const [showSkipped, setShowSkipped] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const open = openItems<TidyItem>(items, marks);
  const doneSet = new Set(marks.done);
  const skippedItems = items.filter((x) => actions.skipped.has(x.key) && !doneSet.has(x.key));
  const shown = mode === 'list' && showSkipped ? [...open, ...skippedItems] : open;

  return (
    <div className="stack tidy-section">
      <div className="tidy-section-head">
        <button type="button" className="link-button" onClick={onBack}>
          ‹ {t('tidy.back')}
        </button>
        <span className="muted small" role="status">
          {t('tidy.left', { n: open.length })}
        </span>
      </div>
      <p className="muted small">{t(`tidy.section.${section}.help` as MessageKey)}</p>
      {section === 'living' && <p className="help">{t('tidy.section.living.privacy')}</p>}
      {open.length + skippedItems.length > 0 && (
        <div className="segmented small" role="radiogroup" aria-label={t('tidy.mode')}>
          {(['one', 'list'] as const).map((m) => (
            <label key={m} className={mode === m ? 'seg seg-on' : 'seg'}>
              <input type="radio" name={`${id}-mode`} value={m} checked={mode === m} onChange={() => setMode(m)} />
              {t(`tidy.mode.${m}` as MessageKey)}
            </label>
          ))}
        </div>
      )}
      {section === 'places' && mode === 'list' && open.length > 1 && <MoveAll items={open as PlaceItem[]} actions={actions} />}

      {open.length === 0 && <p className="banner">{t('tidy.sectionDone')}</p>}
      {mode === 'one' ? (
        open[0] && <OneAtATime item={open[0]} actions={actions} />
      ) : (
        <ul className="tidy-list">
          {shown.slice(0, limit).map((item) => (
            <li key={item.key}>
              <ItemCard item={item} actions={actions} />
            </li>
          ))}
        </ul>
      )}
      {mode === 'list' && shown.length > limit && (
        <button type="button" className="button button-secondary" onClick={() => setLimit((l) => l + PAGE)}>
          {t('tidy.more', { n: Math.min(PAGE, shown.length - limit) })}
        </button>
      )}
      {skippedItems.length > 0 && (
        <p className="muted small tidy-skipped">
          {t('tidy.skippedCount', { n: skippedItems.length })}{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setMode('list');
              setShowSkipped((x) => mode !== 'list' || !x);
            }}
          >
            {mode === 'list' && showSkipped ? t('tidy.hideSkipped') : t('tidy.showSkipped')}
          </button>
        </p>
      )}
    </div>
  );
}

/** The first open item; focus moves to each next one so keyboard users can carry on. */
function OneAtATime({ item, actions }: { item: TidyItem; actions: Actions }) {
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    ref.current?.querySelector<HTMLElement>('.tidy-item-title')?.focus();
  }, [item.key]);
  return (
    <div ref={ref}>
      <ItemCard key={item.key} item={item} actions={actions} />
    </div>
  );
}

function ItemCard({ item, actions }: { item: TidyItem; actions: Actions }) {
  switch (item.section) {
    case 'sex':
      return <SexCard item={item} a={actions} />;
    case 'names':
      return <NameCard item={item} a={actions} />;
    case 'marriages':
      return <MarriageCard item={item} a={actions} />;
    case 'living':
      return <LivingCard item={item} a={actions} />;
    case 'birth':
      return <BirthCard item={item} a={actions} />;
    case 'places':
      return <PlaceCard item={item} a={actions} />;
  }
}

const nameOf = (a: Actions, id: Id): string => a.namer(id) || t('tree.noName');
const names = (a: Actions, ids: Id[]): string => (ids.length ? ids.map((x) => nameOf(a, x)).join(', ') : t('tidy.none'));

function Card({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  const id = useId();
  return (
    <article className="card tidy-item" aria-labelledby={id}>
      <h3 id={id} className="tidy-item-title person-name" tabIndex={-1}>
        {title}
      </h3>
      {sub && <p className="muted small tidy-item-sub">{sub}</p>}
      {children}
    </article>
  );
}

function SkipButton({ k, a }: { k: string; a: Actions }) {
  return a.skipped.has(k) ? (
    <button type="button" className="button button-secondary small" onClick={() => a.unskip(k)}>
      {t('tidy.unskip')}
    </button>
  ) : (
    <button type="button" className="button button-secondary small" onClick={() => a.skip(k)}>
      {t('tidy.skip')}
    </button>
  );
}

function NotAllowed() {
  return <p className="muted small">{t('tidy.notAllowed')}</p>;
}

function SexCard({ item, a }: { item: SexItem; a: Actions }) {
  const ok = useMemo(() => a.allowed(sexOp(item.personId, 'male')), [a.state, item.personId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card title={nameOf(a, item.personId)} sub={lifeYears(a.state, item.personId)}>
      <dl className="tidy-context">
        <dt>{t('tidy.parents')}</dt>
        <dd>{names(a, item.parents)}</dd>
        <dt>{t('tidy.spouses')}</dt>
        <dd>{names(a, item.spouses)}</dd>
        <dt>{t('tidy.children')}</dt>
        <dd>{names(a, item.children)}</dd>
      </dl>
      {item.spouseSex && <p className="tidy-hint">{t(`tidy.sex.spouseIs.${item.spouseSex}` as MessageKey)}</p>}
      {!ok && <NotAllowed />}
      <div className="tidy-actions">
        {ok &&
          (['male', 'female'] as const).map((s) => (
            <button key={s} type="button" className={`chip tidy-chip tidy-${s}`} onClick={() => a.apply(sexOp(item.personId, s))}>
              {t(`tidy.sex.${s}` as MessageKey)}
            </button>
          ))}
        <SkipButton k={item.key} a={a} />
      </div>
    </Card>
  );
}

const KINDS: NameKind[] = ['birth', 'married', 'alias', 'nickname', 'religious'];

function NameCard({ item, a }: { item: NameItem; a: Actions }) {
  const id = useId();
  const [choice, setChoice] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ProposedName[]>(() => item.proposals[0]?.names.map((n) => ({ ...n })) ?? []);
  const [error, setError] = useState<string | null>(null);
  const word = item.reason === 'nickname' ? (item.proposals.find((p) => p.id === 'nickname')?.names[0]?.nickname ?? '') : '';

  const op = useMemo((): { body: OpBody | null; error?: string } => {
    try {
      return { body: nameFixOp(a.ctx(), item, draft) };
    } catch (err) {
      return { body: null, error: localMessage(err instanceof Error ? err.message : String(err)) };
    }
  }, [a.state, item, draft]); // eslint-disable-line react-hooks/exhaustive-deps
  const ok = op.error !== undefined || a.allowed(op.body);

  const pick = (i: number) => {
    setChoice(i);
    setDraft(item.proposals[i]?.names.map((n) => ({ ...n })) ?? []);
    setError(null);
  };
  const set = (i: number, patch: Partial<ProposedName>) =>
    setDraft((d) =>
      d.map((n, j) => {
        if (j !== i) return n;
        const next = { ...n, ...patch };
        // The middle name's meaning follows the kind (father's name before marriage, husband's after).
        if (patch.kind && (n.middleType === 'father-name' || n.middleType === 'husband-name' || n.middleType === middleTypeFor(n.kind))) next.middleType = middleTypeFor(patch.kind);
        return next;
      }),
    );

  function accept() {
    try {
      const body = nameFixOp(a.ctx(), item, draft);
      if (body === null) {
        a.done(item.key);
        return;
      }
      if (a.apply(body)) setEditing(false);
    } catch (err) {
      setError(localMessage(err instanceof Error ? err.message : String(err)));
    }
  }

  return (
    <Card title={nameOf(a, item.personId)} sub={lifeYears(a.state, item.personId)}>
      <p className="tidy-written">
        <span className="muted small">{t('tidy.names.written')}</span> <strong>{item.text}</strong>
      </p>
      <p className="small">{t(`tidy.names.reason.${item.reason}` as MessageKey, { word })}</p>
      {item.proposals.length > 1 && (
        <div className="segmented small" role="radiogroup" aria-label={t('tidy.names.proposal')}>
          {item.proposals.map((p, i) => (
            <label key={`${p.id}-${i}`} className={choice === i ? 'seg seg-on' : 'seg'}>
              <input type="radio" name={`${id}-p`} checked={choice === i} onChange={() => pick(i)} />
              {t(`tidy.names.proposal.${p.id}` as MessageKey)}
            </label>
          ))}
        </div>
      )}
      {!editing ? (
        <ul className="tidy-names" aria-label={t('tidy.names.proposal')}>
          {draft.map((n, i) => (
            <li key={i}>
              <span className="muted small">{t(`name.kind.${n.kind}` as MessageKey)}</span> <strong>{formatProposed(n) || '—'}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <div className="stack">
          {draft.map((n, i) => (
            <fieldset key={i} className="fieldset tidy-name-edit">
              <legend>{t('tidy.names.nameN', { n: i + 1 })}</legend>
              <div className="field">
                <label htmlFor={`${id}-${i}-kind`}>{t('tidy.names.kind')}</label>
                <select id={`${id}-${i}-kind`} value={n.kind} onChange={(e) => set(i, { kind: e.target.value as NameKind })}>
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`name.kind.${k}` as MessageKey)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid-2">
                {(['given', 'middle', 'surname', 'nickname'] as const).map((f) => (
                  <div key={f} className="field">
                    <label htmlFor={`${id}-${i}-${f}`}>{t(`tidy.names.${f}` as MessageKey)}</label>
                    <input id={`${id}-${i}-${f}`} value={n[f]} maxLength={200} autoComplete="off" onChange={(e) => set(i, { [f]: e.target.value })} />
                  </div>
                ))}
              </div>
              {i > 0 && n.nameId === undefined && (
                <button type="button" className="link-button align-start" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
                  {t('tidy.names.remove')}
                </button>
              )}
            </fieldset>
          ))}
          <button
            type="button"
            className="link-button align-start"
            onClick={() => setDraft((d) => [...d, { kind: 'alias', given: d[0]?.given ?? '', middle: '', middleType: 'middle', surname: '', nickname: '' }])}
          >
            + {t('tidy.names.add')}
          </button>
        </div>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {!ok && <NotAllowed />}
      <div className="tidy-actions">
        {ok && (
          <button type="button" className="button small" onClick={accept}>
            {t('tidy.names.accept')}
          </button>
        )}
        {ok && (
          <button type="button" className="button button-secondary small" aria-expanded={editing} onClick={() => setEditing((e) => !e)}>
            {editing ? t('tidy.names.doneEditing') : t('tidy.names.edit')}
          </button>
        )}
        <SkipButton k={item.key} a={a} />
      </div>
    </Card>
  );
}

function MarriageCard({ item, a }: { item: MarriageItem; a: Actions }) {
  const ok = useMemo(() => a.allowed(unionStatusOp(item.unionId, 'divorced')), [a.state, item.unionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [x, y] = item.partners;
  return (
    <Card title={t('tidy.marriages.couple', { a: nameOf(a, x), b: nameOf(a, y) })}>
      {item.deceased.map((p) => (
        <p key={p} className="tidy-hint">
          {t('tidy.marriages.deceased', { name: nameOf(a, p) })}
        </p>
      ))}
      {!ok && <NotAllowed />}
      <div className="tidy-actions" role="group" aria-label={t('tidy.marriages.choose')}>
        {ok &&
          MARRIAGE_CHOICES.map((s: UnionStatus) => (
            <button
              key={s}
              type="button"
              className="chip tidy-chip"
              onClick={() => (s === 'current' ? a.done(item.key) : a.apply(unionStatusOp(item.unionId, s)))}
            >
              {t(`tidy.marriages.${s}` as MessageKey)}
            </button>
          ))}
        <SkipButton k={item.key} a={a} />
      </div>
    </Card>
  );
}

const MAX_YEAR = new Date().getUTCFullYear();

function LivingCard({ item, a }: { item: LivingItem; a: Actions }) {
  const id = useId();
  const [year, setYear] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ok = useMemo(() => {
    try {
      return a.allowed(deceasedOp(a.ctx(), item.personId));
    } catch {
      return false;
    }
  }, [a.state, item.personId]); // eslint-disable-line react-hooks/exhaustive-deps
  const reason =
    item.reason === 'old'
      ? t('tidy.living.reason.old', { year: item.birthYear ?? '?' })
      : item.reason === 'death-date'
        ? item.deathYear !== undefined
          ? t('tidy.living.reason.death-date', { year: item.deathYear })
          : t('tidy.living.reason.death-dateNoYear')
        : t('tidy.living.reason.unknown');
  const family = item.descendants > 0 ? t('tidy.living.descendants', { n: item.descendants }) : item.generation === 0 ? t('tidy.living.generation0') : '';

  function deceased() {
    const y = year.trim();
    const n = y === '' ? undefined : Number(y);
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > MAX_YEAR)) {
      setError(t('tidy.living.badYear', { max: MAX_YEAR }));
      return;
    }
    setError(null);
    try {
      a.apply(deceasedOp(a.ctx(), item.personId, n));
    } catch (err) {
      setError(localMessage(err instanceof Error ? err.message : String(err)));
    }
  }

  return (
    <Card title={nameOf(a, item.personId)} sub={lifeYears(a.state, item.personId)}>
      <p className="small">{reason}</p>
      {family && <p className="muted small">{family}</p>}
      {!ok && <NotAllowed />}
      {ok && (
        <div className={`field tidy-year${error ? ' field-error' : ''}`}>
          <label htmlFor={`${id}-y`}>{t('tidy.living.deathYear')}</label>
          <input
            id={`${id}-y`}
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            value={year}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-err` : undefined}
            onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') deceased();
            }}
          />
          {error && (
            <p id={`${id}-err`} className="error-text" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      <div className="tidy-actions">
        {ok && (
          <button type="button" className="button small" onClick={deceased}>
            {t('tidy.living.deceased')}
          </button>
        )}
        {ok && (
          <button type="button" className="button button-secondary small" onClick={() => (item.living === 'living' ? a.done(item.key) : a.apply(livingOp(item.personId)))}>
            {t('tidy.living.living')}
          </button>
        )}
        <SkipButton k={item.key} a={a} />
      </div>
    </Card>
  );
}

function BirthCard({ item, a }: { item: BirthItem; a: Actions }) {
  const [date, setDate] = useState<DateInput>({});
  const [error, setError] = useState<string | null>(null);
  const ok = useMemo(() => {
    try {
      return a.allowed(birthOp(a.ctx(), item.personId, { year: 1950 }));
    } catch {
      return false;
    }
  }, [a.state, item.personId]); // eslint-disable-line react-hooks/exhaustive-deps

  function save() {
    const problem = birthProblem(a.state, item.personId, date, todayUtc());
    if (problem) {
      setError(t(`tidy.birth.problem.${problem}` as MessageKey));
      return;
    }
    setError(null);
    try {
      a.apply(birthOp(a.ctx(), item.personId, date));
    } catch (err) {
      setError(localMessage(err instanceof Error ? err.message : String(err)));
    }
  }

  return (
    <Card title={nameOf(a, item.personId)} sub={lifeYears(a.state, item.personId)}>
      <dl className="tidy-context">
        <dt>{t('tidy.parents')}</dt>
        <dd>{names(a, item.parents)}</dd>
        <dt>{t('tidy.spouses')}</dt>
        <dd>{names(a, item.spouses)}</dd>
      </dl>
      {!ok && <NotAllowed />}
      {/* A form, so Enter (or "Go" on a phone keyboard) saves. */}
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) save();
        }}
      >
        {ok && (
          <DateField
            label={t('tidy.birth.date')}
            value={date}
            onChange={(d) => {
              setDate(d);
              setError(null);
            }}
            error={error}
          />
        )}
        <div className="tidy-actions">
          {ok && (
            <button type="submit" className="button small">
              {t('tidy.birth.save')}
            </button>
          )}
          <SkipButton k={item.key} a={a} />
        </div>
      </form>
    </Card>
  );
}

function PlaceCard({ item, a }: { item: PlaceItem; a: Actions }) {
  const op = useMemo(() => {
    try {
      return livesInOp(a.ctx(), item);
    } catch {
      return null;
    }
  }, [a.state, item]); // eslint-disable-line react-hooks/exhaustive-deps
  const ok = op !== null && a.allowed(op);
  return (
    <Card title={nameOf(a, item.personId)} sub={lifeYears(a.state, item.personId)}>
      <p className="tidy-written">
        <span className="muted small">{t('tidy.places.note')}</span> <strong>“{a.state.notes[item.noteId]?.body.trim()}”</strong>
      </p>
      <p className="small">
        {item.already ? t('tidy.places.already') : t('tidy.places.becomes', { place: item.place, which: t(item.placeId ? 'tidy.places.existing' : 'tidy.places.new') })}
      </p>
      {!ok && <NotAllowed />}
      <div className="tidy-actions">
        {ok && op && (
          <button type="button" className="button small" onClick={() => a.apply(op)}>
            {t('tidy.places.move')}
          </button>
        )}
        <SkipButton k={item.key} a={a} />
      </div>
    </Card>
  );
}

/** "Move all": one batch per chunk of notes; one Undo takes them all back. */
function MoveAll({ items, actions }: { items: PlaceItem[]; actions: Actions }) {
  const ops = useMemo(() => {
    try {
      return livesInAllOps(actions.ctx(), items);
    } catch {
      return [];
    }
  }, [actions.state, items]); // eslint-disable-line react-hooks/exhaustive-deps
  if (ops.length === 0 || !ops.every((op) => actions.allowed(op))) return null;
  return (
    <button
      type="button"
      className="button button-secondary"
      onClick={() => {
        const done: Op[] = [];
        for (const body of ops) {
          const op = actions.submit(body);
          if (!op) break;
          done.push(op);
        }
        if (done.length) actions.applied(done, t('tidy.places.movedAll', { n: items.length }));
      }}
    >
      {t('tidy.places.moveAll', { n: items.length })}
    </button>
  );
}
