/**
 * A round profile picture: the person's profile photo (its thumbnail, from the
 * in-memory cache in media/cache.ts) or, while it loads, when it fails or when
 * there is none, their initial on a tinted circle. With `lazy`, nothing is
 * fetched until the avatar scrolls into view (long lists).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Id } from '@ft/core';
import { useThumb } from '../media/cache';
import { letters } from './letters';

export function initialOf(name: string): string {
  // In Devanagari the first syllable (सु, श्री): its signs mean nothing without their letter.
  const first = letters(name.trim())[0];
  return first ? first.toLocaleUpperCase() : '?';
}

function useSeen(lazy: boolean): [RefObject<HTMLSpanElement | null>, boolean] {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(!lazy || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

export function Avatar({
  treeId,
  mediaId,
  name,
  size = 40,
  className,
  sex,
  lazy = false,
}: {
  treeId: string;
  mediaId: Id | null;
  name: string;
  size?: number;
  className?: string;
  /** Tints the circle and adds a ring in the sex colour. */
  sex?: string;
  lazy?: boolean;
}) {
  const [ref, seen] = useSeen(lazy && mediaId !== null);
  const { src } = useThumb(treeId, seen ? mediaId : null);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  return (
    <span ref={ref} className={`avatar${sex ? ` sex-${sex}` : ''}${className ? ` ${className}` : ''}`} style={style} aria-hidden="true">
      {src ? <img src={src} alt="" width={size} height={size} draggable={false} /> : <span className="avatar-initial">{initialOf(name)}</span>}
    </span>
  );
}
