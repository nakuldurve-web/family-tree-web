/** The family's photo albums (Google Drive links) in a row below the tree, as on the old site. */
import { useMemo } from 'react';
import type { TreeState } from '@ft/core';
import { albumsOf } from '../domain/albums';
import { t } from '../i18n';
import { Icon } from '../ui/Icon';

export function AlbumStrip({ state, onAll }: { state: TreeState; onAll(): void }) {
  const albums = useMemo(() => albumsOf(state), [state]);
  if (albums.length === 0) return null;
  return (
    <section className="album-strip" aria-label={t('albums.title')}>
      <button type="button" className="album-strip-all" aria-label={t('albums.open', { n: albums.length })} onClick={onAll}>
        <Icon name="photos" />
        {t('albums.title')} ({albums.length})
      </button>
      <ul className="album-list">
        {albums.map((a) => (
          <li key={a.key}>
            <a className="album-link" href={a.href} target="_blank" rel="noopener noreferrer" title={a.title || a.href}>
              {a.title || t('albums.unnamed')}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
