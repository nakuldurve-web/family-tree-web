/**
 * A person's photos in the person panel: a strip of thumbnails that opens the
 * full-screen viewer, and "Add photo" (several files at once; the camera on
 * phones). Each picked file is prepared on this device (turned upright,
 * scaled to 2048 px, re-encoded as JPEG, plus a 320 px thumbnail), uploaded
 * with progress, then recorded as a MediaItem. Files are processed one at a
 * time; a failed one stays listed with its reason and "Try again".
 *
 * The pipeline (media/addPhoto) and the viewer are loaded on first use.
 */
import { lazy, Suspense, useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Id, MediaItem, Op, OpBody, Role, TreeState, UserId } from '@ft/core';
import { newPhotoRecord, photosOf, profilePhotoOf } from '../domain/photos';
import { canPropose } from '../domain/roles';
import { t } from '../i18n';
import { useThumb } from '../media/cache';
import { errorText } from '../ui/errors';

const PhotoViewer = lazy(() => import('../media/PhotoViewer').then((m) => ({ default: m.PhotoViewer })));

interface Upload {
  id: string;
  file: File;
  status: 'waiting' | 'preparing' | 'uploading' | 'saving' | 'failed';
  progress: number;
  error?: string;
}

export interface PhotoProps {
  treeId: string;
  state: TreeState;
  personId: Id;
  name: string;
  userId: UserId;
  role: Role | null;
  viewerPersonId: Id | null;
  submit(body: OpBody): Op | null;
  undo(opId: string): Op | null;
}

let uploadSeq = 0;

export function PhotoStrip(props: PhotoProps) {
  const { treeId, state, personId, userId, submit } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [viewing, setViewing] = useState<Id | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const photos = photosOf(state, personId);
  const profile = profilePhotoOf(state, personId);
  const canAdd = canPropose(props.role) || personId === props.viewerPersonId;

  const update = useCallback((uid: string, patch: Partial<Upload>) => {
    setUploads((xs) => xs.map((u) => (u.id === uid ? { ...u, ...patch } : u)));
  }, []);

  const process = useCallback(
    async (u: Upload) => {
      update(u.id, { status: 'preparing', progress: 0, error: undefined });
      let mod: typeof import('../media/addPhoto') | null = null;
      try {
        mod = await import('../media/addPhoto');
        const prepared = await mod.preparePhoto(u.file);
        update(u.id, { status: 'uploading' });
        const up = await mod.uploadPhoto(treeId, prepared, [personId], { onProgress: (f) => update(u.id, { progress: f }) });
        update(u.id, { status: 'saving', progress: 1 });
        const op = submit({ type: 'entity.put', entity: 'media', value: newPhotoRecord(up, { personIds: [personId], uploadedBy: userId, now: Date.now() }) });
        if (!op) throw new Error(t('photos.error.rejected'));
        setUploads((xs) => xs.filter((x) => x.id !== u.id));
      } catch (err) {
        update(u.id, { status: 'failed', error: mod ? mod.photoErrorText(err) : errorText(err) });
      }
    },
    [treeId, personId, userId, submit, update],
  );

  const enqueue = useCallback(
    (u: Upload) => {
      chain.current = chain.current.then(() => process(u));
    },
    [process],
  );

  function pick(files: FileList | null) {
    const list = [...(files ?? [])];
    if (input.current) input.current.value = '';
    const added = list.map((file): Upload => ({ id: `u${++uploadSeq}`, file, status: 'waiting', progress: 0 }));
    setUploads((xs) => [...xs, ...added]);
    for (const u of added) enqueue(u);
  }

  if (photos.length === 0 && !canAdd) return null;

  return (
    <section className="photos" aria-labelledby={`${id}-h`}>
      <div className="photos-head">
        <h3 id={`${id}-h`}>{t('photos.title')}</h3>
        {canAdd && (
          <>
            <label htmlFor={`${id}-file`} className="chip photo-add">
              + {t('photos.add')}
            </label>
            <input
              ref={input}
              id={`${id}-file`}
              className="offscreen"
              type="file"
              accept="image/*"
              multiple
              aria-label={t('photos.add')}
              onChange={(e) => pick(e.target.files)}
            />
          </>
        )}
      </div>
      {photos.length === 0 && uploads.length === 0 && <p className="muted small">{t('photos.none')}</p>}
      {photos.length > 0 && (
        <ul className="photo-strip">
          {photos.map((m, i) => (
            <li key={m.id}>
              <PhotoThumb treeId={treeId} media={m} label={t('photos.open', { n: i + 1, total: photos.length })} isProfile={m.id === profile?.id} onOpen={() => setViewing(m.id)} />
            </li>
          ))}
        </ul>
      )}
      {uploads.length > 0 && (
        <ul className="upload-list" aria-live="polite">
          {uploads.map((u) => (
            <li key={u.id} className={`upload upload-${u.status}`}>
              <span className="upload-name">{u.file.name || t('photos.title')}</span>
              {u.status === 'failed' ? (
                <>
                  <span className="upload-error" role="alert">
                    {u.error}
                  </span>
                  <span className="upload-actions">
                    <button type="button" className="chip" onClick={() => enqueue(u)}>
                      {t('common.retry')}
                    </button>
                    <button type="button" className="chip" onClick={() => setUploads((xs) => xs.filter((x) => x.id !== u.id))}>
                      {t('photos.dismiss')}
                    </button>
                  </span>
                </>
              ) : (
                <>
                  <span className="upload-status small muted">
                    {u.status === 'uploading' ? t('photos.uploading', { pct: Math.round(u.progress * 100) }) : u.status === 'saving' ? t('photos.saving') : t('photos.preparing')}
                  </span>
                  <progress max={1} value={u.status === 'waiting' || u.status === 'preparing' ? undefined : u.progress} aria-label={t('photos.uploadOf', { name: u.file.name })} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {viewing &&
        createPortal(
          <Suspense fallback={null}>
            <PhotoViewer {...props} startId={viewing} onClose={() => setViewing(null)} />
          </Suspense>,
          document.body,
        )}
    </section>
  );
}

function PhotoThumb({ treeId, media, label, isProfile, onOpen }: { treeId: string; media: MediaItem; label: string; isProfile: boolean; onOpen(): void }) {
  const { src, failed } = useThumb(treeId, media.id, media.thumb ? 'thumb' : 'full');
  return (
    <button type="button" className={`photo-thumb${isProfile ? ' photo-thumb-profile' : ''}`} aria-label={label} onClick={onOpen} data-media-id={media.id}>
      {src ? <img src={src} alt="" draggable={false} /> : <span className={failed ? 'photo-thumb-failed' : 'photo-thumb-loading'} aria-hidden="true" />}
    </button>
  );
}
