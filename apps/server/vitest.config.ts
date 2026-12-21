import path from 'node:path';
import process from 'node:process';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const TEST_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
// wrangler.jsonc lists SESSION_SECRET in secrets.required, and wrangler warns when it finds it
// neither in .dev.vars nor in the environment. The binding below is what the tests use.
process.env.SESSION_SECRET ??= TEST_SESSION_SECRET;

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, SESSION_SECRET: TEST_SESSION_SECRET, EMAIL_MODE: 'test' },
        },
      }),
    ],
    // scripts/*.test.mjs are Node tests (node --test), not Worker tests.
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'] },
  };
});
