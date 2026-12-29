/**
 * The family's photo albums (Google Drive links) in a row below the tree. A Drive folder or
 * file is shown as a picture of itself: Google's own preview page in a frame, loaded when it
 * scrolls into view, which a tap opens large. Google decides what the frame shows (nothing,
 * unless the folder is open to anyone with the link), and this page cannot tell, so the
 * album's title always stays a plain link. The pictures can be hidden, leaving the links.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TreeState } from '@ft/core';
import { albumsOf, embedUrlOf, type Album } from '../domain/albums';
import { num, t } from '../i18n';
import { safeLocalStorage } from '../sync/storage';
import { Modal } from '../ui/common';
import { Icon } from '../ui/Icon';

const HIDE_KEY = 'ft.albums.hidden';

export function AlbumStrip({ state, onAll, canEdit }: { state: TreeState; onAll?(): void; canEdit?: boolean }) {
  const albums = useMemo(() => albumsOf(state), [state]);
  const [hidden, setHidden] = useState(() => safeLocalStorage()?.getItem(HIDE_KEY) === '1');
  const [open, setOpen] = useState<Album | null>(null);
  if (albums.length === 0) return null;
  const toggle = () => {
    setHidden(!hidden);
    try {
      safeLocalStorage()?.setItem(HIDE_KEY, hidden ? '0' : '1');
    } catch {
      // Not remembered.
    }
  };
  return (
    <section className={hidden ? 'album-strip' : 'album-strip album-strip-pictures'} aria-label={t('albums.title')}>
      <div className="album-strip-head">
        <button type="button" className="album-strip-all" aria-label={t('albums.open', { n: albums.length })} disabled={!onAll} onClick={onAll}>
          <Icon name="photos" />
          {t('albums.title')} ({num(albums.length)})
        </button>
        {canEdit && (
          <button type="button" className="album-strip-all" onClick={onAll}>
            <Icon name="edit" />
            {t('notes.editLinks')}
          </button>
        )}
        <button type="button" className="album-strip-all" aria-expanded={!hidden} onClick={toggle}>
          <Icon name="chevron" className={hidden ? 'icon-up' : 'icon-down'} />
          {t(hidden ? 'albums.show' : 'albums.hide')}
        </button>
      </div>
      <ul className="album-list">
        {albums.map((a) => (
          <li key={a.key} className={hidden ? undefined : 'album-tile'}>
            {!hidden && <AlbumPicture album={a} onOpen={() => setOpen(a)} />}
            <a className="album-link" href={a.href} target="_blank" rel="noopener noreferrer" title={a.title || a.href}>
              {a.title || t('albums.unnamed')}
            </a>
          </li>
        ))}
      </ul>
      {open && (
        <Modal title={open.title || t('albums.unnamed')} onClose={() => setOpen(null)} wide tall>
          <AlbumFrame src={embedUrlOf(open.href) ?? ''} title={open.title || t('albums.unnamed')} className="album-frame" />
          <p className="muted small">{t('albums.notShared')}</p>
          <a className="button" href={open.href} target="_blank" rel="noopener noreferrer">
            {t('albums.openDrive')}
          </a>
        </Modal>
      )}
    </section>
  );
}

function AlbumPicture({ album, onOpen }: { album: Album; onOpen(): void }) {
  const src = embedUrlOf(album.href);
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '0px 200px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  const title = album.title || t('albums.unnamed');
  return (
    <div className="album-picture" ref={ref}>
      <Icon name="photos" />
      {src && seen && <AlbumFrame src={src} title="" className="album-preview" />}
      {/* Over the frame, so a tap opens the album here and a swipe scrolls the row. */}
      {src ? (
        <button type="button" className="album-open" aria-label={t('albums.look', { name: title })} onClick={onOpen} />
      ) : (
        <a className="album-open" href={album.href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true" />
      )}
    </div>
  );
}

/** Google gets the site's address (its video previews ask for one), never the tree's. An untitled frame is only a picture. */
function AlbumFrame({ src, title, className }: { src: string; title: string; className: string }) {
  return (
    <iframe
      className={className}
      src={src}
      referrerPolicy="strict-origin"
      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      allow="fullscreen"
      {...(title ? { title } : { 'aria-hidden': true, tabIndex: -1 })}
    />
  );
}
