/** Writes src/theme/palettes.css from src/theme/seeds.ts: `pnpm --filter @ft/web theme`. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildThemeCss } from './theme';

const out = join(import.meta.dirname, '..', 'src', 'theme', 'palettes.css');
writeFileSync(out, buildThemeCss());
console.log(`wrote ${out}`);
