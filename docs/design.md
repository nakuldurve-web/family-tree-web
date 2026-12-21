# Design

The look of the web app: warm, friendly and easy to read for every age, on phones first.
It follows Material 3 (Material You), adapted for Indian families who read Marathi, Hindi
and English.

## Principles

- **Warm, not formal.** Rounded type, rounded shapes, soft tonal colour instead of
  borders and hard lines. Marigold is the default colour.
- **Legible first.** Body text is at least 16px, names are bold, contrast meets WCAG AA in
  every theme and colour (a unit test checks it). People can pick large text.
- **Two scripts, one voice.** One typeface (Baloo 2) covers Latin and Devanagari, so a
  name in English and its kinship term in Marathi look like they belong together.
- **Easy to tap.** Every target is at least 44px (`--tap`); the main sections sit in a
  bottom navigation bar on phones and a navigation rail on wide screens.
- **Calm motion.** Short, standard easing; all motion is switched off when the device asks
  for reduced motion.
- **Small and self-hosted.** No icon font and no runtime colour maths: icons are inline
  SVG paths, palettes are generated at build time, fonts are local woff2 files.

## Tokens

All tokens are CSS custom properties, named as in Material 3.

| Group | Properties | Where |
| --- | --- | --- |
| Colour roles | `--md-sys-color-*` (primary, on-primary, primary-container, secondary…, tertiary…, error…, surface, surface-container-lowest…highest, on-surface, on-surface-variant, outline, outline-variant, inverse-*, scrim, shadow) | generated `src/theme/palettes.css` |
| Family colours | `--md-sys-color-{female,male,other,unknown}` with `-container` / `on-*` variants; `success`, `warning` | generated, harmonised towards each seed |
| Shape | `--md-sys-shape-corner-{extra-small,small,medium,large,extra-large,full}` | `src/styles.css` |
| Type | `--md-sys-typescale-{display,headline,title,body,label}-{large,medium,small}` (font shorthand) | `src/styles.css` |
| Elevation | `--md-sys-elevation-0` … `-4` (shadows; surfaces also use tonal containers) | `src/styles.css` |
| State layers | `--md-sys-state-{hover,focus,pressed}` opacities, drawn with `::after` in `currentColor` | `src/styles.css` |
| Motion | `--md-sys-motion-duration-*`, `--md-sys-motion-easing-*` (zero under `prefers-reduced-motion`) | `src/styles.css` |

How the roles are used: `primary` for the one main action and the selected state;
`*-container` colours for chips, cards and the "me" card; `surface-container-*` steps for
layered surfaces (top bar, sheets, menus, fields); `on-surface-variant` for secondary text;
`outline-variant` for dividers. The sex colours appear only as the avatar ring and fill.

### Themes and appearance

`<html>` carries three attributes: `data-seed` (colour), `data-theme` (`light`, `dark` or
absent for "as device") and `data-text` (`large` or absent). `public/appearance-boot.js`
sets them from `localStorage['ft.appearance']` before the first paint (a same-origin
script, so the CSP needs no inline script). `src/theme/appearance.ts` changes them at run
time; the settings live in the account menu.

## Adding a seed colour

1. Add an entry to `SEEDS` in `apps/web/src/theme/seeds.ts` (`id`, `hex`, and `scheme`:
   `tonal-spot` for calm colours, `vibrant` when tonal-spot looks muddy, as for orange and
   pink).
2. Add its name to `src/i18n.ts` as `appearance.seed.<id>`.
3. Run `pnpm --filter @ft/web theme` to regenerate `src/theme/palettes.css`.
4. Run `pnpm --filter @ft/web test`: `test/theme.test.ts` fails if the CSS is stale or any
   text or icon pair falls below WCAG AA in light or dark.

## Type

**Baloo 2** (Ek Type, SIL OFL), self-hosted from `@fontsource-variable/baloo-2`: one
variable woff2 per script (weights 400–800), latin about 33 KB and devanagari about
115 KB. The browser downloads the devanagari file only when Devanagari text is on screen;
the latin file is preloaded.

Why Baloo 2: it is rounded and friendly without being childish, it was designed for
Devanagari and Latin together (matching weights and heights), and a single variable file
covers every weight we use. Alternatives we compared:

- **Mukta** (also Ek Type): very legible and neutral, but more formal, and three static
  weights cost about twice the bytes. A good choice if Baloo ever feels too playful.
- **Hind**: clean but close to the old system look.
- **Anek Devanagari**: modern, but heavier files and narrow Latin.
- **Poppins**: geometric and wide; long names wrap early and it feels like a startup.

Baloo 2 has a smaller x-height than Roboto, so the type scale is about 1px larger than the
Material defaults.

## Icons

Material Symbols Rounded, as inline SVG paths in `src/ui/icons.ts`, drawn by
`<Icon name="…" />` (`src/ui/Icon.tsx`). To add one, add its name to `ICONS` in
`scripts/gen-icons.mjs` and run it against a local copy of `@material-symbols/svg-400`
(not a dependency; it is large): `node scripts/gen-icons.mjs <path to svg-400>`.
