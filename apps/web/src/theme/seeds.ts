/**
 * Theme seeds: the colours a family can pick under Appearance. Each seed becomes a whole
 * Material 3 colour scheme (light and dark) at build time: `pnpm --filter @ft/web theme`
 * runs scripts/gen-theme.ts, which writes src/theme/palettes.css. Nothing here runs the
 * colour maths in the browser; the app only needs the ids and the swatch colours.
 *
 * To add a seed: add it here, add its name to i18n.ts (`appearance.seed.<id>`), run the
 * theme script, and run the tests (test/theme.test.ts checks contrast for every seed).
 */
/**
 * `scheme` is the Material 3 scheme variant: "vibrant" keeps warm seeds lively (marigold's
 * tertiary comes out as a marigold yellow), "tonal-spot" (the Android default) keeps the
 * cooler ones calm; vibrant greens and blues come out neon.
 */
export const SEEDS = [
  /** Saffron and marigold garlands: warm and festive. The default. */
  { id: 'marigold', hex: '#f28c28', scheme: 'vibrant' },
  /** Peacock blue-green. */
  { id: 'peacock', hex: '#00838f', scheme: 'tonal-spot' },
  /** Banana-leaf green. */
  { id: 'leaf', hex: '#4a8c3a', scheme: 'tonal-spot' },
  /** Rose (gulab) pink. */
  { id: 'rose', hex: '#d6457a', scheme: 'vibrant' },
  /** Indigo (neel). */
  { id: 'indigo', hex: '#4355b9', scheme: 'tonal-spot' },
] as const;

export type SeedId = (typeof SEEDS)[number]['id'];
export const DEFAULT_SEED: SeedId = 'marigold';

/**
 * Fixed colours that keep their meaning in every seed (sex on cards and lists, success,
 * warning). Each is harmonised towards the seed (its hue nudged a little) and given
 * colour / on-colour / container / on-container roles like the scheme's own colours.
 */
export const CUSTOM_COLOURS = [
  { id: 'female', hex: '#b3365f' },
  { id: 'male', hex: '#2a64a8' },
  { id: 'other', hex: '#6d4fb8' },
  { id: 'unknown', hex: '#7c7469' },
  { id: 'success', hex: '#1d7a43' },
  { id: 'warning', hex: '#9a6200' },
] as const;
