import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // material-color-utilities (used by the theme generator test) has an import without a
    // file extension that Node's ESM loader rejects; let Vite resolve it instead.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
