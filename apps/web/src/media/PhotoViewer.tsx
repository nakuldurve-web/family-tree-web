/**
 * Full-screen photo viewer (loaded on first use): one person's photos, with
 * swipe, arrow keys and buttons to move between them; caption editing; "Use
 * as profile photo"; who can see it (uploader and admins); download; delete
 * with undo. The photo comes from a short-lived signed URL; when it stops
 * working (expired, 403) a fresh one is asked for once, and the thumbnail is
 * shown while the full photo loads.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Id, MediaItem } from '@ft/core';
import { audienceOf, audienceOp, captionOp, photosOf, profilePhotoOf, setProfilePhotoOp, type PhotoAudience } from '../domain/photos';
import { canPropose, isAdmin } from '../domain/roles';
import { t, type MessageKey } from '../i18n';
import type { PhotoProps } from '../tree/PhotoStrip';
import { errorText } from '../ui/errors';
import { useToast } from '../ui/toast';
import { fetchMedia, signedUrl, useThumb } from './cache';
import { Icon } from '../ui/Icon';

const AUDIENCES: PhotoAudience[] = ['default', 'members', 'editors', 'admins', 'self'];
const SWIPE_PX = 50;

export function PhotoViewer(props: PhotoProps & { startId: Id; onClose(): void }) {
  const { treeId, state, personId, name, userId, role, viewerPersonId, submit, undo, onClose } = props;
  const toast = useToast();
  const id = useId();
  const photos = photosOf(state, personId);
  const [currentId, setCurrentId] = useState<Id>(props.startId);
  const lastIndex = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  let index = photos.findIndex((m) => m.id === currentId);
  if (index < 0) index = Math.min(lastIndex.current, photos.length - 1);
  lastIndex.current = Math.max(0, index);
  const media: MediaItem | undefined = photos[index];

  // The photo went away (deleted here or elsewhere): show its neighbour, or close.
  useEffect(() => {
    if (!media) onClose();
    else if (media.id !== currentId) setCurrentId(media.id);
  }, [media, currentId, onClose]);

  const go = useCallback(
    (delta: number) => {
      const next = photos[index + delta];
      if (next) setCurrentId(next.id);
    },
    [photos, index],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (!typing && e.key === 'ArrowLeft') go(-1);
      else if (!typing && e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    root.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, []);

  // Swipe on the photo.
  const swipe = useRef<{ x: number; y: number; pid: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    swipe.current = { x: e.clientX, y: e.clientY, pid: e.pointerId };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.pid !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  };

  if (!media) return null;

  const mine = media.personIds.every((p) => p === viewerPersonId);
  const canEdit = canPropose(role) || mine;
  const canAudience = media.uploadedBy === userId || isAdmin(role);
  const isProfile = profilePhotoOf(state, personId)?.id === media.id;

  function setProfile() {
    if (!media) return;
    const body = setProfilePhotoOp(state, media.id, personId);
    if (body && submit(body)) toast.show(t('photos.viewer.profileSet'));
  }

  function remove() {
    if (!media || !window.confirm(t('photos.viewer.deleteConfirm'))) return;
    const op = submit({ type: 'entity.delete', entity: 'media', id: media.id });
    if (!op) return;
    toast.show(t('photos.viewer.deleted'), { action: { label: t('common.undo'), run: () => undo(op.opId) && toast.show(t('tree.undone')) } });
  }

  async function download() {
    if (!media) return;
    try {
      const blob = await fetchMedia(treeId, media.id, 'full');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(name || 'photo').replace(/[\\/:*?"<>|]+/g, '').trim() || 'photo'}-${index + 1}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (err) {
      toast.show(errorText(err), { kind: 'error' });
    }
  }

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={t('photos.viewer.label', { name })} ref={root} tabIndex={-1}>
      <header className="viewer-bar">
        <span className="viewer-count">{t('photos.viewer.counter', { n: index + 1, total: photos.length })}</span>
        <span className="viewer-name">{name}</span>
        <button type="button" className="icon-button viewer-close" aria-label={t('photos.viewer.close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="viewer-stage" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => (swipe.current = null)}>
        <FullPhoto key={media.id} treeId={treeId} media={media} />
        {index > 0 && (
          <button type="button" className="viewer-nav viewer-prev" aria-label={t('photos.viewer.prev')} onClick={() => go(-1)}>
            ‹
          </button>
        )}
        {index < photos.length - 1 && (
          <button type="button" className="viewer-nav viewer-next" aria-label={t('photos.viewer.next')} onClick={() => go(1)}>
            ›
          </button>
        )}
      </div>
      <div className="viewer-panel">
        {canEdit ? <CaptionEditor key={media.id} media={media} onSave={(c) => submit(captionOp(media.id, c))} /> : media.caption ? <p className="viewer-caption">{media.caption}</p> : null}
        <div className="viewer-actions">
          {isProfile ? (
            <span className="viewer-profile small">★ {t('photos.viewer.isProfile')}</span>
          ) : (
            canEdit && (
              <button type="button" className="button button-secondary" onClick={setProfile}>
                {t('photos.viewer.profile')}
              </button>
            )
          )}
          <button type="button" className="button button-secondary" onClick={() => void download()}>
            {t('photos.viewer.download')}
          </button>
          {canEdit && (
            <button type="button" className="button button-danger" onClick={remove}>
              {t('photos.viewer.delete')}
            </button>
          )}
        </div>
        {canAudience && (
          <div className="viewer-audience">
            <label htmlFor={`${id}-aud`} className="small">
              {t('photos.viewer.audience')}
            </label>
            <select
              id={`${id}-aud`}
              value={audienceOf(media)}
              onChange={(e) => {
                const v = e.target.value as PhotoAudience;
                if (submit(audienceOp(media.id, v))) toast.show(t('photos.audience.changed'));
              }}
            >
              {AUDIENCES.map((a) => (
                <option key={a} value={a}>
                  {t(`photos.audience.${a}` as MessageKey)}
                </option>
              ))}
              {audienceOf(media) === 'custom' && (
                <option value="custom" disabled>
                  {t('photos.audience.custom')}
                </option>
              )}
            </select>
          </div>
        )}
      </div>
    </div>
  );
}

/** The full photo from a signed URL (refreshed once when it fails), over its thumbnail while it loads. */
function FullPhoto({ treeId, media }: { treeId: string; media: MediaItem }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const retried = useRef(false);
  const thumb = useThumb(treeId, media.thumb ? media.id : null);

  useEffect(() => {
    let live = true;
    signedUrl(treeId, media.id, 'full').then(
      (u) => live && setSrc(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [treeId, media.id]);

  const onError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    signedUrl(treeId, media.id, 'full', { force: true }).then(setSrc, () => setFailed(true));
  };

  if (failed) return <p className="viewer-failed">{t('photos.viewer.loadFailed')}</p>;
  return (
    <>
      {!loaded && thumb.src && <img className="viewer-img viewer-img-thumb" src={thumb.src} alt="" draggable={false} />}
      {src && (
        <img
          className={`viewer-img${loaded ? '' : ' viewer-img-loading'}`}
          src={src}
          alt={media.caption ?? ''}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={onError}
        />
      )}
    </>
  );
}

function CaptionEditor({ media, onSave }: { media: MediaItem; onSave(caption: string): unknown }) {
  const id = useId();
  const [value, setValue] = useState(media.caption ?? '');
  const changed = value.trim() !== (media.caption ?? '');
  return (
    <form
      className="viewer-caption-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) onSave(value);
      }}
    >
      <label htmlFor={`${id}-c`} className="sr-only">
        {t('photos.viewer.caption')}
      </label>
      <input id={`${id}-c`} type="text" value={value} maxLength={2000} placeholder={t('photos.viewer.captionPlaceholder')} onChange={(e) => setValue(e.target.value)} />
      {changed && (
        <button type="submit" className="button">
          {t('photos.viewer.saveCaption')}
        </button>
      )}
    </form>
  );
}
