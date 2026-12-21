/**
 * Appearance settings (colour seed, light/dark, text size), kept on the device and applied
 * as data attributes on <html>: data-seed, data-theme and data-text. The colours for every
 * seed are already in the stylesheet (palettes.css), so switching is instant.
 *
 * public/appearance-boot.js applies the same stored value before the first paint (a plain
 * external script in <head>: the CSP allows no inline script); this module applies it again
 * when the app starts, keeps it in step when it changes and updates <meta name=theme-color>.
 */
import { useSyncExternalStore } from 'react';
import { safeLocalStorage } from '../sync/storage';
import { DEFAULT_SEED, SEEDS, type SeedId } from './seeds';

export type ThemeMode = 'system' | 'light' | 'dark';
export type TextSize = 'normal' | 'large';
export interface Appearance {
  seed: SeedId;
  theme: ThemeMode;
  text: TextSize;
}

/** Also read by public/appearance-boot.js: keep the two in step. */
export const APPEARANCE_KEY = 'ft.appearance';
export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];
export const TEXT_SIZES: readonly TextSize[] = ['normal', 'large'];

export function parseAppearance(raw: string | null | undefined): Appearance {
  let v: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object') v = parsed as Record<string, unknown>;
  } catch {
    // Defaults.
  }
  const seed = SEEDS.find((s) => s.id === v['seed'])?.id ?? DEFAULT_SEED;
  const theme = THEME_MODES.find((m) => m === v['theme']) ?? 'system';
  const text = TEXT_SIZES.find((m) => m === v['text']) ?? 'normal';
  return { seed, theme, text };
}

export function serializeAppearance(a: Appearance): string {
  return JSON.stringify(a);
}

function read(): Appearance {
  try {
    return parseAppearance(safeLocalStorage()?.getItem(APPEARANCE_KEY));
  } catch {
    return parseAppearance(null);
  }
}

let current: Appearance = read();
const listeners = new Set<() => void>();

/** Sets the attributes on <html> and the browser's theme colour (the app bar's colour). */
export function applyAppearance(a: Appearance = current): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset['seed'] = a.seed;
  root.dataset['theme'] = a.theme;
  root.dataset['text'] = a.text;
  const surface = getComputedStyle(root).getPropertyValue('--md-sys-color-surface-container').trim();
  if (surface) {
    for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
      m.content = surface;
      m.removeAttribute('media');
    }
  }
}

export function setAppearance(change: Partial<Appearance>): void {
  current = { ...current, ...change };
  try {
    safeLocalStorage()?.setItem(APPEARANCE_KEY, serializeAppearance(current));
  } catch {
    // Applies until the page is reloaded.
  }
  applyAppearance(current);
  for (const l of listeners) l();
}

/** Applies the stored settings and follows the device's light/dark switch for theme-color. */
export function startAppearance(): void {
  applyAppearance(current);
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyAppearance(current));
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => current,
  );
}
