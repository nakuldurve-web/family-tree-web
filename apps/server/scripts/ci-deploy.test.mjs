// node --test scripts/ci-deploy.test.mjs (runs with `pnpm test`): the pure parts of ci-deploy.mjs.
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { environmentNames, fillConfig, isPlaceholderOrigin, normaliseOrigin, readConfig, secretsFromEnv, stripJsonc } from './ci-deploy.mjs';

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'wrangler.jsonc');

test('stripJsonc keeps strings with // and /* and drops comments and trailing commas', () => {
  const text = '{\n  // a comment\n  "url": "https://x.example//y", /* block */\n  "glob": "/a/*", \n  "list": [1, 2,],\n}\n';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { url: 'https://x.example//y', glob: '/a/*', list: [1, 2] });
  assert.deepEqual(JSON.parse(stripJsonc('{"q": "say \\"hi\\" // not a comment"}')), { q: 'say "hi" // not a comment' });
});

test('reads the real wrangler.jsonc and finds the staging names', () => {
  const names = environmentNames(readConfig(CONFIG), 'staging');
  assert.equal(names.workerName, 'family-tree-staging');
  assert.equal(names.databaseName, 'family-tree-accounts-staging');
  assert.equal(names.bucketName, 'family-tree-media-staging');
  assert.ok(isPlaceholderOrigin(names.appOrigin), 'the committed staging APP_ORIGIN is a placeholder');
  assert.throws(() => environmentNames(readConfig(CONFIG), 'nope'), /no environment/);
});

test('fillConfig sets only the database id and APP_ORIGIN of that environment', () => {
  const config = readConfig(CONFIG);
  const filled = fillConfig(config, 'staging', { databaseId: 'abc', appOrigin: 'https://family-tree-staging.demo.workers.dev' });
  assert.equal(filled.env.staging.d1_databases[0].database_id, 'abc');
  assert.equal(filled.env.staging.vars.APP_ORIGIN, 'https://family-tree-staging.demo.workers.dev');
  assert.equal(filled.env.staging.vars.EMAIL_MODE, config.env.staging.vars.EMAIL_MODE);
  assert.deepEqual(filled.env.production, config.env.production);
  assert.notEqual(config.env.staging.d1_databases[0].database_id, 'abc', 'the input is not changed');
});

test('placeholder origins and origin normalisation', () => {
  assert.ok(isPlaceholderOrigin('https://family-tree-staging.your-subdomain.workers.dev'));
  assert.ok(isPlaceholderOrigin('https://family-tree.invalid'));
  assert.ok(isPlaceholderOrigin(undefined));
  assert.ok(!isPlaceholderOrigin('https://family-tree-staging.demo.workers.dev'));
  assert.equal(normaliseOrigin(' https://a.demo.workers.dev/some/path '), 'https://a.demo.workers.dev');
  assert.throws(() => normaliseOrigin('http://a.demo.workers.dev'), /https/);
});

test('secretsFromEnv needs a long SESSION_SECRET and keeps only the optional secrets that are set', () => {
  assert.throws(() => secretsFromEnv({}), /SESSION_SECRET/);
  assert.throws(() => secretsFromEnv({ SESSION_SECRET: 'short' }), /SESSION_SECRET/);
  const s = 'x'.repeat(40);
  assert.deepEqual(secretsFromEnv({ SESSION_SECRET: s, SCREEN_CODE_KEY: 'k'.repeat(16), GOOGLE_CLIENT_ID: '  ', OTHER: 'no' }), { SESSION_SECRET: s, SCREEN_CODE_KEY: 'k'.repeat(16) });
});
