/**
 * Photos in the web app: resize and thumbnail planning, file types, profile
 * photo choice and its ops, the copy queue (concurrency, rate-limit waits,
 * retry, cancel), linkified notes, and the legacy photo matcher. Fictional
 * people and made-up addresses only.
 */
import { describe, expect, it } from 'vitest';
import { applyOp, emptyTree, validateState, type MediaItem, type OpBody, type TreeState } from '@ft/core';
import { ClientOpBodySchema } from '@ft/api-contract';
import { FULL_MAX, THUMB_MAX, fitWithin, planPhoto, sniffKind, sourceKind } from '../src/media/images';
import { audienceOp, captionOp, copiedSources, newPhotoRecord, photosOf, profilePhotoMap, profilePhotoOf, setProfilePhotoOp, sourceHashOf } from '../src/domain/photos';
import { createQueue, RetryLater, SKIPPED, type QueueSnapshot } from '../src/media/queue';
import { linkify, safeHref, trimAddress } from '../src/ui/linkify';
import { matchPeople, nameWords, legacyLabel } from '../src/media/matcher';

const OWNER = 'u-owner';
const NOW = Date.UTC(2026, 11, 1);

describe('resize planning', () => {
  it('fits the long side within the limit and keeps the aspect ratio', () => {
    expect(fitWithin(4032, 3024, FULL_MAX)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032, FULL_MAX)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(4000, 4000, THUMB_MAX)).toEqual({ width: 320, height: 320 });
    expect(planPhoto(6000, 1000)).toEqual({ full: { width: 2048, height: 341 }, thumb: { width: 320, height: 53 } });
  });
  it('never enlarges, never goes below one pixel, and refuses nonsense', () => {
    expect(fitWithin(640, 480, FULL_MAX)).toEqual({ width: 640, height: 480 });
    expect(fitWithin(100000, 10, THUMB_MAX)).toEqual({ width: 320, height: 1 });
    expect(fitWithin(0, 10, 320)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(Number.NaN, 10, 320)).toEqual({ width: 0, height: 0 });
  });
});

describe('file types', () => {
  it('reads the type, then the name', () => {
    expect(sourceKind({ type: 'image/jpeg', name: 'a.jpg' })).toBe('jpeg');
    expect(sourceKind({ type: 'image/png' })).toBe('png');
    expect(sourceKind({ type: 'image/heic', name: 'IMG_0001.HEIC' })).toBe('heic');
    expect(sourceKind({ type: '', name: 'IMG_0001.HEIC' })).toBe('heic');
    expect(sourceKind({ type: 'application/octet-stream', name: 'scan.jpeg' })).toBe('jpeg');
    expect(sourceKind({ type: 'application/pdf', name: 'x.jpg' })).toBe('unsupported');
    expect(sourceKind({ type: 'text/html', name: 'x.html' })).toBe('unsupported');
    expect(sourceKind({ type: '', name: 'notes.txt' })).toBe('unsupported');
  });
  it('sniffs images by their first bytes', () => {
    const b = (...x: number[]) => new Uint8Array(x);
    expect(sniffKind(b(0xff, 0xd8, 0xff, 0xdb))).toBe('jpeg');
    expect(sniffKind(b(0x89, 0x50, 0x4e, 0x47))).toBe('png');
    expect(sniffKind(new TextEncoder().encode('GIF89a'))).toBe('gif');
    expect(sniffKind(new TextEncoder().encode('RIFF....WEBP'))).toBe('webp');
    expect(sniffKind(new TextEncoder().encode('\0\0\0\x18ftypheic'))).toBe('heic');
    expect(sniffKind(new TextEncoder().encode('<html>'))).toBe('unsupported');
  });
});

// ───────────── profile photos ─────────────

function tree(): TreeState {
  let s = emptyTree({ name: 'Fictionalkar family' }, OWNER, NOW, 'Owner');
  const put = (b: OpBody) => (s = applyOp(s, b, { actor: OWNER, now: NOW }).state);
  for (const id of ['asha', 'ravi']) put({ type: 'entity.put', entity: 'person', value: { id, sex: 'unknown', living: 'living', createdBy: OWNER, createdAt: NOW } });
  const photo = (id: string, personIds: string[], createdAt: number, extra: Partial<MediaItem> = {}): MediaItem => ({
    id,
    kind: 'photo',
    storageKey: `trees/t1/media/${id}`,
    mime: 'image/jpeg',
    bytes: 10,
    personIds,
    uploadedBy: OWNER,
    createdAt,
    ...extra,
  });
  put({ type: 'entity.put', entity: 'media', value: photo('m-old', ['asha'], NOW - 2000) });
  put({ type: 'entity.put', entity: 'media', value: photo('m-group', ['asha', 'ravi'], NOW - 1000) });
  put({ type: 'entity.put', entity: 'media', value: photo('m-new', ['asha'], NOW) });
  put({ type: 'entity.put', entity: 'media', value: photo('m-legacy', ['asha'], NOW - 5000, { storageKey: 'external:https://images.example.com/a.jpg', bytes: 0 }) });
  put({ type: 'entity.put', entity: 'media', value: photo('m-doc', ['asha'], NOW - 6000, { kind: 'document', mime: 'application/pdf' }) });
  return s;
}

const run = (s: TreeState, b: OpBody | null) => (b ? applyOp(s, b, { actor: OWNER, now: NOW + 1 }).state : s);

describe('profile photo', () => {
  it('lists private photos oldest first and defaults to the first', () => {
    const s = tree();
    expect(photosOf(s, 'asha').map((m) => m.id)).toEqual(['m-old', 'm-group', 'm-new']);
    expect(profilePhotoOf(s, 'asha')?.id).toBe('m-old');
    expect(profilePhotoOf(s, 'ravi')?.id).toBe('m-group');
    expect(profilePhotoMap(s).get('asha')?.id).toBe('m-old');
  });

  it('choosing one takes the choice off the others, in one valid op', () => {
    let s = tree();
    s = run(s, setProfilePhotoOp(s, 'm-new', 'asha'));
    expect(profilePhotoOf(s, 'asha')?.id).toBe('m-new');
    const op = setProfilePhotoOp(s, 'm-group', 'asha');
    expect(op?.type).toBe('batch');
    expect(ClientOpBodySchema.safeParse(op).success).toBe(true);
    s = run(s, op);
    expect(profilePhotoOf(s, 'asha')?.id).toBe('m-group');
    expect(s.media['m-new']?.profileFor).toBeUndefined();
    // Ravi's default is unaffected by Asha's choice … and his own choice is separate.
    expect(profilePhotoOf(s, 'ravi')?.id).toBe('m-group');
    expect(setProfilePhotoOp(s, 'm-group', 'asha')).toBeNull();
    expect(setProfilePhotoOp(s, 'm-old', 'ravi')).toBeNull(); // not a photo of Ravi
    expect(validateState(s)).toEqual([]);
    expect(profilePhotoMap(s).get('asha')?.id).toBe('m-group');
  });

  it('a hidden photo is simply absent from the copy, so it is never anyone’s avatar', () => {
    const s = tree();
    const { ['m-old']: _hidden, ...rest } = s.media;
    const projected = { ...s, media: rest };
    expect(profilePhotoOf(projected, 'asha')?.id).toBe('m-group');
  });

  it('builds caption, audience and record ops that core accepts', () => {
    let s = tree();
    s = run(s, captionOp('m-new', '  At the fictional fair '));
    expect(s.media['m-new']?.caption).toBe('At the fictional fair');
    s = run(s, captionOp('m-new', ' '));
    expect(s.media['m-new']?.caption).toBeUndefined();
    s = run(s, audienceOp('m-new', 'admins'));
    expect(s.media['m-new']?.audience).toBe('admins');
    s = run(s, audienceOp('m-new', 'default'));
    expect(s.media['m-new']?.audience).toBeUndefined();
    const rec = newPhotoRecord(
      { mediaId: 'm-up', storageKey: 'trees/t1/media/m-up', bytes: 900, thumb: { storageKey: 'trees/t1/media/m-th', bytes: 90 } },
      { personIds: ['ravi'], uploadedBy: OWNER, now: NOW, sourceHash: `sha256:${'1'.repeat(64)}` },
    );
    s = run(s, { type: 'entity.put', entity: 'media', value: rec });
    expect(s.media['m-up']).toMatchObject({ uploadedBy: OWNER, thumb: { mime: 'image/jpeg', bytes: 90 }, sourceHash: `sha256:${'1'.repeat(64)}` });
    expect(copiedSources(s).has(`sha256:${'1'.repeat(64)}`)).toBe(true);
  });

  it('hashes source addresses, never keeping them', async () => {
    const h = await sourceHashOf('https://lh3.googleusercontent.com/fictional');
    expect(h).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await sourceHashOf(' https://lh3.googleusercontent.com/fictional ')).toBe(h);
  });
});

// ───────────── copy queue ─────────────

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('copy queue', () => {
  it('runs at most `concurrency` jobs and finishes them all', async () => {
    let running = 0;
    let peak = 0;
    const q = createQueue(
      Array.from({ length: 10 }, (_, i) => ({ id: `j${i}`, item: i })),
      {
        concurrency: 3,
        run: async () => {
          running++;
          peak = Math.max(peak, running);
          await tick();
          running--;
        },
      },
    );
    q.start();
    await q.idle();
    expect(peak).toBe(3);
    expect(q.snapshot().counts).toMatchObject({ done: 10, failed: 0, waiting: 0 });
  });

  it('pauses (running jobs finish, none start) and resumes', async () => {
    const gates = new Map<number, ReturnType<typeof deferred<void>>>();
    const started: number[] = [];
    const q = createQueue(
      [1, 2, 3, 4].map((i) => ({ id: `j${i}`, item: i })),
      {
        concurrency: 2,
        run: (i) => {
          started.push(i);
          const g = deferred<void>();
          gates.set(i, g);
          return g.promise;
        },
      },
    );
    q.start();
    expect(started).toEqual([1, 2]);
    q.pause();
    gates.get(1)?.resolve();
    gates.get(2)?.resolve();
    await tick();
    expect(started).toEqual([1, 2]);
    expect(q.snapshot().counts.done).toBe(2);
    q.resume();
    expect(started).toEqual([1, 2, 3, 4]);
  });

  it('records failures, skips, and retries only the failed jobs', async () => {
    let attempt = 0;
    const q = createQueue(
      [
        { id: 'ok', item: 'ok' },
        { id: 'flaky', item: 'flaky' },
        { id: 'skip', item: 'skip' },
      ],
      {
        concurrency: 1,
        run: async (item) => {
          if (item === 'skip') return SKIPPED;
          if (item === 'flaky' && attempt++ === 0) throw new Error('gone');
        },
      },
    );
    q.start();
    await q.idle();
    let s = q.snapshot();
    expect(s.counts).toMatchObject({ done: 1, failed: 1, skipped: 1 });
    expect((s.jobs.find((j) => j.id === 'flaky')?.error as Error).message).toBe('gone');
    q.retry();
    await q.idle();
    s = q.snapshot();
    expect(s.counts).toMatchObject({ done: 2, failed: 0, skipped: 1 });
    expect(s.jobs.find((j) => j.id === 'flaky')?.attempts).toBe(2);
  });

  it('waits after a rate limit before starting anything, then carries on', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    let limited = true;
    const q = createQueue(
      [1, 2, 3].map((i) => ({ id: `j${i}`, item: i })),
      {
        concurrency: 1,
        setTimer: (fn, ms) => timers.push({ fn, ms }),
        clearTimer: () => {},
        run: async (i) => {
          if (i === 2 && limited) {
            limited = false;
            throw new RetryLater(5000);
          }
        },
      },
    );
    q.start();
    await tick();
    await tick();
    let s: QueueSnapshot<number> = q.snapshot();
    expect(s.waitingUntil).toBeGreaterThan(0);
    expect(s.counts).toMatchObject({ done: 1, waiting: 2 });
    expect(timers[0]?.ms).toBe(5000);
    timers[0]?.fn();
    await q.idle();
    s = q.snapshot();
    expect(s.counts).toMatchObject({ done: 3, failed: 0 });
  });

  it('cancel aborts running jobs and drops the waiting ones', async () => {
    const signals: AbortSignal[] = [];
    const q = createQueue(
      [1, 2, 3].map((i) => ({ id: `j${i}`, item: i })),
      {
        concurrency: 1,
        run: (_i, signal) =>
          new Promise<void>((_, reject) => {
            signals.push(signal);
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      },
    );
    q.start();
    q.cancel();
    await q.idle();
    expect(signals[0]?.aborted).toBe(true);
    expect(q.snapshot().counts).toMatchObject({ cancelled: 3, running: 0, waiting: 0 });
    q.resume();
    expect(q.snapshot().counts.cancelled).toBe(3);
  });
});

// ───────────── linkify ─────────────

describe('linkify', () => {
  it('turns http and https addresses into links and keeps the rest as text', () => {
    expect(linkify('Album: https://photos.example.com/share/abc?x=1. See it!')).toEqual([
      { kind: 'text', text: 'Album: ' },
      { kind: 'link', text: 'https://photos.example.com/share/abc?x=1', href: 'https://photos.example.com/share/abc?x=1' },
      { kind: 'text', text: '. See it!' },
    ]);
    expect(linkify('(http://example.com/a_(b))')[1]).toEqual({ kind: 'link', text: 'http://example.com/a_(b)', href: 'http://example.com/a_(b)' });
    expect(linkify('two: https://a.example/1 https://b.example/2').filter((p) => p.kind === 'link')).toHaveLength(2);
  });

  it('never links javascript:, data:, file: or other schemes', () => {
    for (const text of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'ftp://example.com/x', 'xhttps://evil.example']) {
      expect(linkify(text).every((p) => p.kind === 'text')).toBe(true);
    }
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('https://example.com/javascript:alert(1)')).toBe('https://example.com/javascript:alert(1)');
    expect(trimAddress('https://example.com/x),.')).toBe('https://example.com/x');
  });

  it('keeps quotes and angle brackets out of the address', () => {
    const p = linkify('<a href="https://evil.example/x" onclick="y">');
    const link = p.find((x) => x.kind === 'link');
    expect(link).toEqual({ kind: 'link', text: 'https://evil.example/x', href: 'https://evil.example/x' });
  });
});

// ───────────── matcher ─────────────

interface P {
  id: string;
  sex?: 'male' | 'female' | 'unknown';
  given: string;
  father?: string;
  surname?: string;
  deva?: string;
}

function family(people: P[], links: Array<[string, string]> = [], unions: Array<[string, string]> = []): TreeState {
  let s = emptyTree({ name: 'Fictional' }, OWNER, NOW, 'Owner');
  const put = (b: OpBody) => (s = applyOp(s, b, { actor: OWNER, now: NOW }).state);
  for (const p of people) {
    put({ type: 'entity.put', entity: 'person', value: { id: p.id, sex: p.sex ?? 'unknown', living: 'living', createdBy: OWNER, createdAt: NOW } });
    const parts = [{ type: 'given' as const, value: p.given }, ...(p.father ? [{ type: 'father-name' as const, value: p.father }] : []), ...(p.surname ? [{ type: 'surname' as const, value: p.surname }] : [])];
    put({ type: 'entity.put', entity: 'name', value: { id: `n-${p.id}`, personId: p.id, kind: 'birth', script: 'Latn', parts, primary: true } });
    if (p.deva) put({ type: 'entity.put', entity: 'name', value: { id: `nd-${p.id}`, personId: p.id, kind: 'birth', script: 'Deva', parts: [{ type: 'given', value: p.deva }], primary: true } });
  }
  let i = 0;
  for (const [child, parent] of links) put({ type: 'entity.put', entity: 'parentLink', value: { id: `l${i++}`, childId: child, parentId: parent, kind: 'birth' } });
  for (const [a, b] of unions) put({ type: 'entity.put', entity: 'union', value: { id: `u${i++}`, partners: [a, b], kind: 'marriage', status: 'current' } });
  return s;
}

describe('legacy photo matcher', () => {
  // The tree as imported earlier (ids t-…), and the spreadsheet read again (ids x-…).
  const treePeople: P[] = [
    { id: 't-govind', sex: 'male', given: 'Govind', father: 'Hari', surname: 'Fictionalkar', deva: 'गोविंद' },
    { id: 't-ganga', sex: 'female', given: 'Ganga', father: 'Govind', surname: 'Fictionalkar' },
    { id: 't-vinayak', sex: 'male', given: 'Vinayak', father: 'Govind', surname: 'Fictionalkar' },
    { id: 't-shobha', sex: 'female', given: 'Shobha', father: 'Govind', surname: 'Fictionalkar' },
    // Two cousins with the same name, told apart only by their fathers.
    { id: 't-ravi-1', sex: 'male', given: 'Ravi', father: 'Vinayak', surname: 'Fictionalkar' },
    { id: 't-mohan', sex: 'male', given: 'Mohan', father: 'Govind', surname: 'Fictionalkar' },
    { id: 't-ravi-2', sex: 'male', given: 'Ravi', father: 'Mohan', surname: 'Fictionalkar' },
    // Twins with the same name and parents: nothing tells them apart.
    { id: 't-asha-a', sex: 'female', given: 'Asha', father: 'Mohan', surname: 'Fictionalkar' },
    { id: 't-asha-b', sex: 'female', given: 'Asha', father: 'Mohan', surname: 'Fictionalkar' },
  ];
  const treeLinks: Array<[string, string]> = [
    ['t-vinayak', 't-govind'],
    ['t-shobha', 't-govind'],
    ['t-mohan', 't-govind'],
    ['t-ravi-1', 't-vinayak'],
    ['t-ravi-2', 't-mohan'],
    ['t-asha-a', 't-mohan'],
    ['t-asha-b', 't-mohan'],
  ];
  const current = family(treePeople, treeLinks, [['t-govind', 't-ganga']]);
  const legacy = family(
    [
      ...treePeople.map((p) => ({ ...p, id: p.id.replace('t-', 'x-') })),
      { id: 'x-stranger', sex: 'male', given: 'Keshav', father: 'Dinkar', surname: 'Kalpanik' },
      // Same given name as Shobha but recorded as male: never Shobha.
      { id: 'x-shobha-m', sex: 'male', given: 'Shobha', surname: 'Fictionalkar' },
    ],
    treeLinks.map(([c, p]) => [c.replace('t-', 'x-'), p.replace('t-', 'x-')]),
    [['x-govind', 'x-ganga']],
  );

  const ids = ['x-govind', 'x-vinayak', 'x-ravi-1', 'x-ravi-2', 'x-asha-a', 'x-asha-b', 'x-stranger', 'x-shobha-m', 'x-missing-id'];
  const results = new Map(matchPeople(legacy, current, ids).map((r) => [r.legacyId, r]));

  it('matches people with unique names confidently', () => {
    expect(results.get('x-govind')).toMatchObject({ status: 'matched', personId: 't-govind' });
    expect(results.get('x-vinayak')).toMatchObject({ status: 'matched', personId: 't-vinayak' });
  });

  it('tells namesakes apart by their parents', () => {
    expect(results.get('x-ravi-1')).toMatchObject({ status: 'matched', personId: 't-ravi-1' });
    expect(results.get('x-ravi-2')).toMatchObject({ status: 'matched', personId: 't-ravi-2' });
  });

  it('sends true look-alikes to review, with both candidates', () => {
    for (const id of ['x-asha-a', 'x-asha-b']) {
      const r = results.get(id);
      expect(r?.status).toBe('ambiguous');
      expect(r?.personId).toBeUndefined();
      expect(r?.candidates.map((c) => c.personId).sort()).toEqual(['t-asha-a', 't-asha-b']);
    }
  });

  it('reports people who are not in the tree, and never matches across sexes', () => {
    expect(results.get('x-stranger')).toMatchObject({ status: 'missing', candidates: [] });
    expect(results.get('x-missing-id')).toMatchObject({ status: 'missing' });
    const m = results.get('x-shobha-m');
    expect(m?.personId).toBeUndefined();
    expect(m?.candidates.some((c) => c.personId === 't-shobha')).toBe(false);
  });

  it('matches across scripts and survives edited spellings as candidates', () => {
    const edited = family([{ id: 'y-govind', sex: 'male', given: 'गोविंद' }]);
    const r = matchPeople(edited, current, ['y-govind'])[0];
    expect(r?.candidates[0]?.personId).toBe('t-govind');
  });

  it('normalises name words and labels spreadsheet people', () => {
    expect(nameWords('  Govind  H. (Fictionalkar) ')).toEqual(['govind', 'h', 'fictionalkar']);
    expect(legacyLabel(legacy, 'x-govind')).toBe('Govind Hari Fictionalkar');
  });
});
