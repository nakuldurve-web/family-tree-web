import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildThemeCss } from '../scripts/theme';
import { CUSTOM_COLOURS, DEFAULT_SEED, SEEDS } from '../src/theme/seeds';
import { parseAppearance, serializeAppearance } from '../src/theme/appearance';

const css = readFileSync(join(import.meta.dirname, '..', 'src', 'theme', 'palettes.css'), 'utf8');

/** `--l-*` / `--d-*` values of one seed's block in the generated CSS. */
function rolesOf(seed: string, mode: 'l' | 'd'): Record<string, string> {
  const start = css.indexOf(`:root[data-seed='${seed}'] {`);
  if (start < 0) throw new Error(`no block for ${seed}`);
  const body = css.slice(start, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(new RegExp(`--${mode}-([a-z-]+): (#[0-9a-f]{6});`, 'g'))) out[m[1]!] = m[2]!;
  return out;
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Text on a background: WCAG AA for normal text (4.5:1). */
const TEXT: Array<[string, string]> = [
  ['on-primary', 'primary'],
  ['on-primary-container', 'primary-container'],
  ['on-secondary', 'secondary'],
  ['on-secondary-container', 'secondary-container'],
  ['on-tertiary', 'tertiary'],
  ['on-tertiary-container', 'tertiary-container'],
  ['on-error', 'error'],
  ['on-error-container', 'error-container'],
  ['on-surface', 'surface'],
  ['on-surface', 'surface-container-lowest'],
  ['on-surface', 'surface-container-low'],
  ['on-surface', 'surface-container'],
  ['on-surface', 'surface-container-high'],
  ['on-surface', 'surface-container-highest'],
  ['on-surface-variant', 'surface'],
  ['on-surface-variant', 'surface-container-low'],
  ['on-surface-variant', 'surface-container'],
  ['on-surface-variant', 'surface-container-high'],
  ['on-surface-variant', 'surface-container-highest'],
  ['inverse-on-surface', 'inverse-surface'],
  // Text buttons, links and kinship terms in the primary colour.
  ['primary', 'surface'],
  ['primary', 'surface-container-low'],
  ['primary', 'surface-container'],
  // The snackbar action.
  ['inverse-primary', 'inverse-surface'],
  ['error', 'surface'],
  ['error', 'surface-container-low'],
  ...CUSTOM_COLOURS.flatMap(({ id }): Array<[string, string]> => [
    [`on-${id}`, id],
    [`on-${id}-container`, `${id}-container`],
    [id, 'surface'],
  ]),
];
/** Non-text parts (field outlines, the sex ring round avatars, focus rings): 3:1 (WCAG 1.4.11). */
const GRAPHICS: Array<[string, string]> = [
  ['outline', 'surface'],
  ['outline', 'surface-container-low'],
  ['outline', 'surface-container-high'],
  ['primary', 'surface-container-highest'],
  ...CUSTOM_COLOURS.map(({ id }): [string, string] => [id, 'surface-container-low']),
];

describe('generated theme', () => {
  it('is up to date with src/theme/seeds.ts (run `pnpm --filter @ft/web theme`)', () => {
    expect(css).toBe(buildThemeCss());
  });

  it('has a block for every seed, the default also on :root', () => {
    expect(css).toContain(`:root,\n:root[data-seed='${DEFAULT_SEED}'] {`);
    for (const s of SEEDS) expect(Object.keys(rolesOf(s.id, 'l')).length).toBeGreaterThan(40);
  });

  for (const seed of SEEDS) {
    for (const mode of ['l', 'd'] as const) {
      const name = `${seed.id} ${mode === 'l' ? 'light' : 'dark'}`;
      it(`${name}: text roles meet WCAG AA (4.5:1)`, () => {
        const r = rolesOf(seed.id, mode);
        const failures = TEXT.filter(([fg, bg]) => contrast(r[fg]!, r[bg]!) < 4.5).map(([fg, bg]) => `${fg} on ${bg}: ${contrast(r[fg]!, r[bg]!).toFixed(2)}`);
        expect(failures).toEqual([]);
      });
      it(`${name}: outlines and rings meet 3:1`, () => {
        const r = rolesOf(seed.id, mode);
        const failures = GRAPHICS.filter(([fg, bg]) => contrast(r[fg]!, r[bg]!) < 3).map(([fg, bg]) => `${fg} on ${bg}: ${contrast(r[fg]!, r[bg]!).toFixed(2)}`);
        expect(failures).toEqual([]);
      });
    }
  }
});

describe('appearance settings', () => {
  it('reads what it writes, and falls back to defaults on anything else', () => {
    const a = { seed: 'leaf', theme: 'dark', text: 'large' } as const;
    expect(parseAppearance(serializeAppearance(a))).toEqual(a);
    expect(parseAppearance(null)).toEqual({ seed: DEFAULT_SEED, theme: 'system', text: 'normal' });
    expect(parseAppearance('not json')).toEqual({ seed: DEFAULT_SEED, theme: 'system', text: 'normal' });
    expect(parseAppearance('{"seed":"plaid","theme":"sepia","text":9}')).toEqual({ seed: DEFAULT_SEED, theme: 'system', text: 'normal' });
    expect(parseAppearance('{"theme":"light"}')).toEqual({ seed: DEFAULT_SEED, theme: 'light', text: 'normal' });
  });
});
