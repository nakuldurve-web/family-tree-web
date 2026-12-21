/**
 * A small job queue for copying photos: runs at most `concurrency` jobs at a
 * time, can be paused (running jobs finish, no new ones start), resumed,
 * cancelled (running jobs are aborted through their signal) and retried (failed
 * jobs only). A job that throws RetryLater (the server's rate limit) goes back
 * to the queue and nothing starts until the wait is over. Pure and
 * framework-free; the UI subscribes to snapshots.
 */

export type JobStatus = 'waiting' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled';

export interface JobState<T> {
  id: string;
  item: T;
  status: JobStatus;
  /** Why it failed (the thrown error). */
  error?: unknown;
  attempts: number;
}

/** Thrown by a job to be tried again after `ms` (e.g. a 429 with Retry-After). */
export class RetryLater extends Error {
  constructor(readonly ms: number) {
    super(`retry in ${ms} ms`);
    this.name = 'RetryLater';
  }
}

/** Returned by a job that had nothing to do (e.g. the photo was copied already). */
export const SKIPPED = Symbol('skipped');

export interface QueueOptions<T> {
  concurrency: number;
  run(item: T, signal: AbortSignal): Promise<void | typeof SKIPPED>;
  /** Called after every change. */
  onChange?(q: QueueSnapshot<T>): void;
  /** Most RetryLater rounds per job before it counts as failed. */
  maxDeferrals?: number;
  /** Timer (tests pass a fake one). */
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

export interface QueueSnapshot<T> {
  jobs: ReadonlyArray<JobState<T>>;
  paused: boolean;
  cancelled: boolean;
  /** Until when nothing starts (a RetryLater), epoch ms; 0 when not waiting. */
  waitingUntil: number;
  counts: Record<JobStatus, number>;
  /** True when no job is waiting or running. */
  finished: boolean;
}

export interface JobQueue<T> {
  start(): void;
  pause(): void;
  resume(): void;
  cancel(): void;
  /** Puts failed jobs (all, or these ids) back in the queue and resumes. */
  retry(ids?: readonly string[]): void;
  snapshot(): QueueSnapshot<T>;
  /** Resolves when the queue is finished (or cancelled). */
  idle(): Promise<void>;
}

export function createQueue<T>(items: ReadonlyArray<{ id: string; item: T }>, opts: QueueOptions<T>): JobQueue<T> {
  const jobs: JobState<T>[] = items.map(({ id, item }) => ({ id, item, status: 'waiting', attempts: 0 }));
  const controllers = new Map<string, AbortController>();
  const deferrals = new Map<string, number>();
  const maxDeferrals = opts.maxDeferrals ?? 8;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let paused = true;
  let cancelled = false;
  let waitingUntil = 0;
  let timer: unknown = null;
  let idleWaiters: Array<() => void> = [];

  const snapshot = (): QueueSnapshot<T> => {
    const counts: Record<JobStatus, number> = { waiting: 0, running: 0, done: 0, skipped: 0, failed: 0, cancelled: 0 };
    for (const j of jobs) counts[j.status]++;
    return { jobs: jobs.map((j) => ({ ...j })), paused, cancelled, waitingUntil, counts, finished: counts.waiting === 0 && counts.running === 0 };
  };

  const changed = (): void => {
    const s = snapshot();
    opts.onChange?.(s);
    if (s.finished || (cancelled && s.counts.running === 0)) {
      const w = idleWaiters;
      idleWaiters = [];
      for (const f of w) f();
    }
  };

  const pump = (): void => {
    if (paused || cancelled || waitingUntil > 0) return;
    let running = jobs.filter((j) => j.status === 'running').length;
    for (const job of jobs) {
      if (running >= opts.concurrency) break;
      if (job.status !== 'waiting') continue;
      running++;
      void runJob(job);
    }
  };

  const runJob = async (job: JobState<T>): Promise<void> => {
    job.status = 'running';
    job.attempts++;
    delete job.error;
    const ctl = new AbortController();
    controllers.set(job.id, ctl);
    changed();
    try {
      const r = await opts.run(job.item, ctl.signal);
      job.status = cancelled ? 'cancelled' : r === SKIPPED ? 'skipped' : 'done';
    } catch (err) {
      if (cancelled) job.status = 'cancelled';
      else if (err instanceof RetryLater && (deferrals.get(job.id) ?? 0) < maxDeferrals) {
        deferrals.set(job.id, (deferrals.get(job.id) ?? 0) + 1);
        job.status = 'waiting';
        job.attempts--;
        defer(err.ms);
      } else {
        job.status = 'failed';
        job.error = err;
      }
    } finally {
      controllers.delete(job.id);
    }
    changed();
    pump();
  };

  const defer = (ms: number): void => {
    const until = Date.now() + Math.max(0, ms);
    if (until <= waitingUntil) return;
    waitingUntil = until;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      waitingUntil = 0;
      changed();
      pump();
    }, Math.max(0, ms));
  };

  return {
    start() {
      if (cancelled) return;
      paused = false;
      changed();
      pump();
    },
    pause() {
      paused = true;
      changed();
    },
    resume() {
      if (cancelled) return;
      paused = false;
      changed();
      pump();
    },
    cancel() {
      cancelled = true;
      paused = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      waitingUntil = 0;
      for (const j of jobs) if (j.status === 'waiting') j.status = 'cancelled';
      for (const c of controllers.values()) c.abort();
      changed();
    },
    retry(ids) {
      if (cancelled) return;
      for (const j of jobs) {
        if (j.status === 'failed' && (!ids || ids.includes(j.id))) {
          j.status = 'waiting';
          delete j.error;
          deferrals.delete(j.id);
        }
      }
      paused = false;
      changed();
      pump();
    },
    snapshot,
    idle() {
      const s = snapshot();
      if (s.finished || (cancelled && s.counts.running === 0)) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
  };
}
