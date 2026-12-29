/**
 * "Copy photos from the old site" (owner and admins; loaded on first use).
 *
 * Right after an import the photos are known already (ParsedImport.photos; the
 * import keeps person ids). For a tree imported earlier the old site's
 * spreadsheet is read again on this device and its people are matched to the
 * tree's (media/matcher.ts): confident matches are taken, the rest are listed
 * for review.
 *
 * A backup's photos (backup/format.ts) are taken from the file itself instead, with their
 * captions, order and who may see them; the people are the backup's own, so none are matched.
 *
 * Each other photo is fetched through the server (POST
 * /trees/:id/media/fetch-remote: the old hosts only, never the browser
 * directly), prepared like any added photo (upright, 2048 px JPEG + thumbnail),
 * uploaded and recorded for its people, three at a time, with pause, stop and
 * retry. A photo whose address was copied before (MediaItem.sourceHash, a hash
 * of the address) is skipped. Addresses, names and captions are never logged.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Id, Op, OpBody, TreeState, UserId } from '@ft/core';
import type { ExternalPhoto } from '@ft/import-export/portable';
import type { BackupPhoto } from '../backup/format';
import { ZipError } from '../backup/zip';
import { ApiError } from '../api/client';
import type { Namer } from '../domain/culture';
import { lifeYears } from '../domain/dates';
import { copiedSources, newPhotoRecord, sourceHashOf } from '../domain/photos';
import { realPersons } from '../domain/roles';
import { localeTag, t } from '../i18n';
import { problemOf } from '../import/ImportDialog';
import { Modal } from '../ui/common';
import { fetchRemote, photoErrorText, preparePhoto, uploadPhoto } from './addPhoto';
import { legacyLabel, matchPeople, type PersonMatch } from './matcher';
import { createQueue, RetryLater, SKIPPED, type JobQueue, type QueueSnapshot } from './queue';

export const COPY_CONCURRENCY = 3;

export interface CopyPhotosProps {
  treeId: string;
  treeName: string;
  state: TreeState;
  userId: UserId;
  namer: Namer;
  submit(body: OpBody): Op | null;
  onClose(): void;
  /** Photos of an import that just finished (person ids are the tree's). */
  initial?: ExternalPhoto[];
  /** Photos of a backup that was just imported. */
  backup?: BackupPhoto[];
}

interface Task {
  /** Where the old site keeps it; '' for a backup's photo. */
  url: string;
  file?: BackupPhoto;
  personIds: Id[];
  caption?: string;
  hash: string;
}

/** A backup's photos of people who are in this tree. */
async function backupTasks(photos: readonly BackupPhoto[], state: TreeState): Promise<Task[]> {
  const live = (p: Id) => state.persons[p] !== undefined && state.persons[p].deletedAt === undefined;
  return Promise.all(
    photos.map(async (file) => ({
      url: '',
      file,
      personIds: file.media.personIds.filter(live),
      ...(file.media.caption ? { caption: file.media.caption } : {}),
      hash: file.media.sourceHash ?? (await sourceHashOf(`backup-photo:${file.media.id}`)),
    })),
  );
}

/** In the tree already: for the old site also when deleted since, for a backup only when it is still there. */
function isThere(task: Task, state: TreeState): boolean {
  if (!task.file) return copiedSources(state).has(task.hash);
  const id = task.file.media.id;
  return Object.values(state.media).some((m) => m.deletedAt === undefined && (m.id === id || m.sourceHash === task.hash));
}

class PersonGone extends Error {}

type Step =
  | { name: 'choose'; problem?: string }
  | { name: 'reading'; fileName: string }
  | { name: 'review'; legacy: TreeState; photos: ExternalPhoto[]; matches: PersonMatch[] }
  | { name: 'preparing' }
  | { name: 'ready'; tasks: Task[]; already: number }
  | { name: 'copying'; tasks: Task[]; already: number };

/** Groups photos by address (one copy per file, for all its people) and hashes the addresses. */
async function tasksOf(photos: ReadonlyArray<{ url: string; personIds: Id[]; caption?: string }>): Promise<Task[]> {
  const byUrl = new Map<string, Task>();
  for (const p of photos) {
    if (p.personIds.length === 0) continue;
    const cur = byUrl.get(p.url);
    if (cur) {
      for (const id of p.personIds) if (!cur.personIds.includes(id)) cur.personIds.push(id);
      if (!cur.caption && p.caption) cur.caption = p.caption;
    } else {
      byUrl.set(p.url, { url: p.url, personIds: [...p.personIds], ...(p.caption ? { caption: p.caption } : {}), hash: '' });
    }
  }
  const tasks = [...byUrl.values()];
  await Promise.all(tasks.map(async (x) => (x.hash = await sourceHashOf(x.url))));
  return tasks;
}

function copyErrorText(err: unknown): string {
  if (err instanceof PersonGone) return t('copy.error.person');
  if (err instanceof ZipError) return t('import.error.damaged-zip');
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'bad-request':
        return t('copy.error.disallowed');
      case 'gone':
      case 'not-found':
        return t('copy.error.gone');
      case 'unavailable':
        return t('copy.error.unavailable');
      case 'unsupported-media-type':
        return t('copy.error.type');
      case 'payload-too-large':
        return t('copy.error.tooLarge');
    }
  }
  if (err instanceof RetryLater) return t('common.rateLimited', { wait: t('common.aMinute') });
  return photoErrorText(err);
}

export function CopyPhotos(props: CopyPhotosProps) {
  const { treeId, state, namer } = props;
  const stateRef = useRef(state);
  stateRef.current = state;
  const [step, setStep] = useState<Step>(() => (props.initial || props.backup ? { name: 'preparing' } : { name: 'choose' }));
  const id = useId();

  async function prepare(photos: ReadonlyArray<{ url: string; personIds: Id[]; caption?: string }>) {
    setStep({ name: 'preparing' });
    ready(await tasksOf(photos));
  }

  function ready(all: Task[]) {
    const tasks = all.filter((x) => !isThere(x, stateRef.current));
    setStep({ name: 'ready', tasks, already: all.length - tasks.length });
  }

  useEffect(() => {
    if (props.initial) void prepare(props.initial);
    // Right after an import the people may still be on their way: all of the backup's are taken.
    if (props.backup) void backupTasks(props.backup, stateRef.current).then((all) => ready(all.map((x) => ({ ...x, personIds: x.file?.media.personIds ?? [] }))));
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choose(file: File | undefined) {
    if (!file) return;
    setStep({ name: 'reading', fileName: file.name });
    try {
      const { readLegacyPhotos } = await import('../import/parse');
      const { state: legacy, photos, backup } = await readLegacyPhotos({ name: file.name, data: file }, { owner: props.userId, now: Date.now(), treeName: props.treeName });
      if (backup.length > 0) {
        const mine = (await backupTasks(backup, stateRef.current)).filter((x) => x.personIds.length > 0);
        if (mine.length === 0) setStep({ name: 'choose', problem: t('copy.otherTree') });
        else ready(mine);
        return;
      }
      if (photos.length === 0) {
        setStep({ name: 'choose', problem: t('copy.noPhotos') });
        return;
      }
      const legacyIds = [...new Set(photos.flatMap((p) => p.personIds))];
      setStep({ name: 'review', legacy, photos, matches: matchPeople(legacy, stateRef.current, legacyIds) });
    } catch (err) {
      setStep({ name: 'choose', problem: problemOf(err).message });
    }
  }

  const fromBackup = props.backup !== undefined || ((step.name === 'ready' || step.name === 'copying') && step.tasks.some((x) => x.file));
  const [queueBusy, setQueueBusy] = useState(false);
  const close = () => {
    if (queueBusy && !window.confirm(t('copy.confirmClose'))) return;
    props.onClose();
  };

  return (
    <Modal title={t(fromBackup ? 'copy.backupTitle' : 'copy.title')} onClose={close} wide>
      {step.name === 'choose' && (
        <div className="stack copy-choose">
          <p>{t('copy.intro')}</p>
          <p className="muted small">{t('copy.chooseHelp')}</p>
          {step.problem && (
            <div className="banner banner-error" role="alert">
              <p>{step.problem}</p>
            </div>
          )}
          <label htmlFor={`${id}-file`} className="button">
            {t('copy.choose')}
          </label>
          <input id={`${id}-file`} className="offscreen" type="file" accept=".zip,.xlsx,.ged,.gedcom,.json" aria-label={t('copy.file')} onChange={(e) => void choose(e.target.files?.[0])} />
        </div>
      )}
      {step.name === 'reading' && (
        <p className="center-page" aria-busy="true">
          {t('copy.reading', { file: step.fileName })}
        </p>
      )}
      {step.name === 'preparing' && (
        <p className="center-page" aria-busy="true">
          {t('common.loading')}
        </p>
      )}
      {step.name === 'review' && (
        <Review
          state={state}
          legacy={step.legacy}
          photos={step.photos}
          matches={step.matches}
          namer={namer}
          onBack={() => setStep({ name: 'choose' })}
          onConfirm={(mapping) =>
            void prepare(
              step.photos.map((p) => ({
                url: p.url,
                personIds: [...new Set(p.personIds.map((x) => mapping.get(x)).filter((x): x is Id => !!x))],
                ...(p.caption ? { caption: p.caption } : {}),
              })),
            )
          }
        />
      )}
      {step.name === 'ready' && (
        <div className="stack">
          <p>{t(step.tasks.some((x) => x.file) ? 'copy.backupIntro' : 'copy.intro')}</p>
          {step.already > 0 && <p className="muted">{t('copy.already', { n: step.already })}</p>}
          {step.tasks.length === 0 ? (
            <>
              <p className="lead">{t('copy.nothing')}</p>
              <button type="button" className="button" onClick={props.onClose}>
                {t('copy.done')}
              </button>
            </>
          ) : (
            <>
              <p className="muted small">{t('copy.keepOpen')}</p>
              <StartButton state={state} tasks={step.tasks} onStart={() => setStep({ name: 'copying', tasks: step.tasks, already: step.already })} />
            </>
          )}
        </div>
      )}
      {step.name === 'copying' && <Copying {...props} tasks={step.tasks} already={step.already} stateRef={stateRef} onBusy={setQueueBusy} />}
    </Modal>
  );
}

/** Starts once the tree holds the photos' people (right after an import they arrive with the next sync). */
function StartButton({ state, tasks, onStart }: { state: TreeState; tasks: Task[]; onStart(): void }) {
  const ready = tasks.some((x) => x.personIds.some((p) => state.persons[p]));
  return (
    <button type="button" className="button" disabled={!ready} aria-busy={!ready} onClick={onStart}>
      {ready ? t(tasks.some((x) => x.file) ? 'copy.backupStart' : 'copy.start', { n: tasks.length }) : t('common.loading')}
    </button>
  );
}

function Copying(props: CopyPhotosProps & { tasks: Task[]; already: number; stateRef: { current: TreeState }; onBusy(busy: boolean): void }) {
  const { treeId, userId, submit, namer, tasks, stateRef, onBusy } = props;
  const [snap, setSnap] = useState<QueueSnapshot<Task> | null>(null);
  const [now, setNow] = useState(Date.now());
  const queue = useRef<JobQueue<Task> | null>(null);
  // The queue lives as long as this step; it reads the latest submit through a ref.
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const q: JobQueue<Task> = createQueue(
      tasks.map((item, i) => ({ id: `p${i}`, item })),
      {
        concurrency: COPY_CONCURRENCY,
        // A queue that was replaced (React may mount twice in development) no longer reports.
        onChange: (s) => {
          if (queue.current === q) setSnap(s);
        },
        run: async (task, signal) => {
          const s = stateRef.current;
          if (isThere(task, s)) return SKIPPED;
          const personIds = task.personIds.filter((p) => s.persons[p] && s.persons[p].deletedAt === undefined);
          if (personIds.length === 0) throw new PersonGone();
          try {
            const was = task.file?.media;
            const blob = task.file ? await task.file.load() : await fetchRemote(treeId, task.url, signal);
            const prepared = await preparePhoto(blob);
            // A backup's photo was prepared when it was first added: it goes back as it was.
            if (was?.mime === 'image/jpeg') prepared.full = blob;
            const up = await uploadPhoto(treeId, prepared, personIds, { signal });
            const op = submitRef.current({
              type: 'entity.put',
              entity: 'media',
              value: {
                ...newPhotoRecord(up, {
                  personIds,
                  uploadedBy: userId,
                  now: was?.createdAt ?? Date.now(),
                  sourceHash: task.hash,
                  ...(task.caption ? { caption: task.caption } : {}),
                  ...(was?.profileFor ? { profileFor: was.profileFor.filter((p) => personIds.includes(p)) } : {}),
                }),
                ...(was?.audience !== undefined ? { audience: was.audience } : {}),
              },
            });
            if (!op) throw new Error(t('photos.error.rejected'));
          } catch (err) {
            if (err instanceof ApiError && err.code === 'rate-limited') throw new RetryLater(Math.max(1, err.retryAfter ?? 30) * 1000);
            throw err;
          }
        },
      },
    );
    queue.current = q;
    q.start();
    return () => q.cancel();
  }, [tasks, treeId, userId, stateRef]);

  const busy = !!snap && !snap.finished && !snap.cancelled;
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => {
    if (!snap?.waitingUntil) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [snap?.waitingUntil]);

  if (!snap) return null;
  const c = snap.counts;
  const total = tasks.length;
  const handled = c.done + c.skipped + c.failed + c.cancelled;
  const failed = snap.jobs.filter((j) => j.status === 'failed');
  const wait = snap.waitingUntil > now ? Math.ceil((snap.waitingUntil - now) / 1000) : 0;
  const names = (ids: Id[]) => ids.map((p) => namer(p) || t('tree.noName')).join(', ');

  return (
    <div className="stack copy-progress">
      <p className="lead" aria-live="polite">
        {t('copy.progress', { done: handled, total })}
      </p>
      <progress className="copy-bar" max={total} value={handled} aria-label={t('copy.progress', { done: handled, total })} />
      <ul className="copy-counts">
        <li>{t('copy.copied', { n: c.done })}</li>
        {c.skipped + props.already > 0 && <li>{t('copy.skipped', { n: c.skipped + props.already })}</li>}
        {c.failed > 0 && <li className="copy-failed-count">{t('copy.failed', { n: c.failed })}</li>}
      </ul>
      <p className="muted small" role="status">
        {snap.cancelled ? t('copy.cancelled') : snap.finished ? t('copy.finished') : wait > 0 ? t('copy.waiting', { s: wait }) : snap.paused ? t('copy.paused') : t('copy.keepOpen')}
      </p>
      <div className="copy-actions">
        {busy && !snap.paused && (
          <button type="button" className="button button-secondary" onClick={() => queue.current?.pause()}>
            {t('copy.pause')}
          </button>
        )}
        {busy && snap.paused && (
          <button type="button" className="button" onClick={() => queue.current?.resume()}>
            {t('copy.resume')}
          </button>
        )}
        {busy && (
          <button type="button" className="button button-danger" onClick={() => queue.current?.cancel()}>
            {t('copy.cancel')}
          </button>
        )}
        {!busy && failed.length > 0 && !snap.cancelled && (
          <button type="button" className="button button-secondary" onClick={() => queue.current?.retry()}>
            {t('copy.retry')}
          </button>
        )}
        {!busy && (
          <button type="button" className="button" onClick={props.onClose}>
            {t('copy.done')}
          </button>
        )}
      </div>
      {failed.length > 0 && (
        <details className="copy-failures" open={failed.length <= 10}>
          <summary>{t('copy.failures')}</summary>
          <ul>
            {failed.map((j) => (
              <li key={j.id}>
                <span className="copy-failure-who">{t('copy.photoOf', { names: names(j.item.personIds) })}</span>
                <span className="muted small">{copyErrorText(j.error)}</span>
                {!busy && (
                  <button type="button" className="chip" onClick={() => queue.current?.retry([j.id])}>
                    {t('common.retry')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Who each person of the spreadsheet is in this tree: confident matches preset, the rest to pick (or skip). */
function Review({
  state,
  legacy,
  photos,
  matches,
  namer,
  onBack,
  onConfirm,
}: {
  state: TreeState;
  legacy: TreeState;
  photos: ExternalPhoto[];
  matches: PersonMatch[];
  namer: Namer;
  onBack(): void;
  onConfirm(mapping: Map<Id, Id>): void;
}) {
  const [choice, setChoice] = useState<Map<Id, Id | ''>>(() => new Map(matches.map((m) => [m.legacyId, m.personId ?? ''])));
  const everyone = useMemo(() => {
    const coll = new Intl.Collator(localeTag(), { sensitivity: 'base' });
    return realPersons(state)
      .map((pid) => ({ pid, label: [namer(pid) || t('tree.noName'), lifeYears(state, pid)].filter(Boolean).join(' · ') }))
      .sort((a, b) => coll.compare(a.label, b.label));
  }, [state, namer]);
  const photoCount = useMemo(() => {
    const n = new Map<Id, number>();
    for (const p of photos) for (const x of p.personIds) n.set(x, (n.get(x) ?? 0) + 1);
    return n;
  }, [photos]);

  const matched = matches.filter((m) => m.status === 'matched');
  const review = matches.filter((m) => m.status !== 'matched');
  const mapping = new Map<Id, Id>();
  for (const [k, v] of choice) if (v) mapping.set(k, v);
  const n = photos.filter((p) => p.personIds.some((x) => mapping.has(x))).length;
  const set = (legacyId: Id, v: Id | '') => setChoice((m) => new Map(m).set(legacyId, v));

  const row = (m: PersonMatch) => (
    <li key={m.legacyId} className="match-row">
      <span className="match-who">
        <strong>{legacyLabel(legacy, m.legacyId) || t('tree.noName')}</strong>
        <span className="muted small">
          {' · '}
          {t('copy.photoCount', { n: photoCount.get(m.legacyId) ?? 0 })}
        </span>
      </span>
      <MatchSelect match={m} value={choice.get(m.legacyId) ?? ''} everyone={everyone} state={state} namer={namer} onChange={(v) => set(m.legacyId, v)} />
      {m.status !== 'matched' && <span className="muted small">{t(m.status === 'missing' ? 'copy.missing' : 'copy.ambiguous')}</span>}
    </li>
  );

  return (
    <div className="stack copy-review">
      <p>{t('copy.found', { n: photos.length, people: photoCount.size })}</p>
      {matched.length > 0 && (
        <details className="match-matched">
          <summary>{t('copy.matched', { n: matched.length })}</summary>
          <ul className="match-list">{matched.map(row)}</ul>
        </details>
      )}
      {review.length > 0 && (
        <>
          <h3>{t('copy.reviewTitle')}</h3>
          <p className="muted small">{t('copy.reviewHelp')}</p>
          <ul className="match-list">{review.map(row)}</ul>
        </>
      )}
      <button type="button" className="button" disabled={n === 0} onClick={() => onConfirm(mapping)}>
        {t('copy.start', { n })}
      </button>
      <button type="button" className="button button-secondary" onClick={onBack}>
        {t('import.back')}
      </button>
    </div>
  );
}

function MatchSelect({
  match,
  value,
  everyone,
  state,
  namer,
  onChange,
}: {
  match: PersonMatch;
  value: Id | '';
  everyone: Array<{ pid: Id; label: string }>;
  state: TreeState;
  namer: Namer;
  onChange(v: Id | ''): void;
}) {
  const cands = new Set(match.candidates.map((c) => c.personId));
  if (match.personId) cands.add(match.personId);
  const label = (pid: Id) => [namer(pid) || t('tree.noName'), lifeYears(state, pid)].filter(Boolean).join(' · ');
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('copy.reviewTitle')}>
      <option value="">{t('copy.skipPerson')}</option>
      {[...cands].map((pid) => (
        <option key={pid} value={pid}>
          {label(pid)}
        </option>
      ))}
      <optgroup label={t('copy.otherPeople')}>
        {everyone
          .filter((x) => !cands.has(x.pid))
          .map((x) => (
            <option key={x.pid} value={x.pid}>
              {x.label}
            </option>
          ))}
      </optgroup>
    </select>
  );
}
