#!/usr/bin/env node
/**
 * End-to-end test of what people bring from their Google account: the account picture, "Use my
 * Google photo", the name in the "add yourself" form, and "Add my email to my card". Run by hand
 * against a local stack like e2e/photos.mjs (same two servers, same switches):
 *
 *   cd apps/server && pnpm dev --port 8787 --persist-to DIR --var EMAIL_MODE:screen --var REMOTE_MEDIA_TEST_ORIGINS:http://127.0.0.1:8899
 *   pnpm --filter @ft/web dev
 *   TESTER_KEY=... PERSIST_TO=DIR pnpm --filter @ft/web e2e:profile
 *
 * Google itself cannot be used here, so after a test-code sign-in the script gives the fictional
 * account a Google identity in the LOCAL database (`wrangler d1 execute --local`) whose picture is
 * on this script's own image server. PERSIST_TO is the Worker's --persist-to folder (default: the
 * server package's own .wrangler/state).
 *
 * It checks: the initial, then the picture on the account button and in the account window; the
 * browser never fetches it from its real address; the name is filled in; the picture becomes the
 * profile photo and is not offered again, and undo removes it and offers it again; the email is
 * off by default, can be added, removed and undone; an editor sees neither the offers nor the
 * address, on someone else's card. Phone screenshots go to SHOTS.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'meera@example.com';
const EDITOR = process.env.EDITOR_EMAIL ?? 'asha@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'profile');
const PORT = Number(process.env.IMAGE_PORT ?? 8899);
const IMG = `http://127.0.0.1:${PORT}`;
mkdirSync(SHOTS, { recursive: true });

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-IN' };
const problems = [];
const step = (msg) => console.log(`• ${msg}`);
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
function check(ok, what) {
  if (!ok) throw new Error(`check failed: ${what}`);
  step(what);
}
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`${who} console: ${m.text()}`));
  page.on('request', (r) => r.url().startsWith(IMG) && problems.push(`${who} fetched the picture from its real address`));
}

async function portrait(browser) {
  const page = await browser.newPage();
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = '#2a64a8';
    g.fillRect(0, 0, 512, 512);
    g.fillStyle = '#f2c9a1';
    g.beginPath();
    g.arc(256, 210, 110, 0, 7);
    g.fill();
    g.beginPath();
    g.arc(256, 520, 200, 0, 7);
    g.fill();
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  await page.close();
  return Buffer.from(b64, 'base64');
}

async function signIn(page, email, displayName) {
  await page.getByLabel('Email address').fill(email);
  const key = page.getByLabel('Tester key');
  if (await key.count()) await key.fill(KEY);
  await page.getByRole('button', { name: 'Send me a code' }).click();
  await page.getByTestId('test-code').waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Use this code' }).click();
  const nameField = page.getByLabel('Your name');
  const first = await Promise.race([
    nameField.waitFor({ timeout: 10_000 }).then(() => 'name'),
    page.waitForURL((u) => !u.pathname.startsWith('/signin'), { timeout: 10_000 }).then(() => 'done'),
  ]);
  if (first === 'name' && (await nameField.isVisible())) {
    await nameField.fill(displayName);
    await page.getByRole('button', { name: 'Continue' }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/signin'), { timeout: 10_000 });
}

/** Gives the account a Google identity with a picture, or one without. */
function linkGoogle(email, picture) {
  if (!/^[a-z0-9.+-]+@example\.com$/.test(email)) throw new Error('fictional example.com addresses only');
  const sql = `INSERT INTO user_identities (provider, subject, user_id, email, picture_url, created_at) SELECT 'google', 'e2e-' || id, id, email, ${picture ? `'${picture}'` : 'NULL'}, 1 FROM users WHERE email = '${email}' ON CONFLICT DO UPDATE SET picture_url = excluded.picture_url`;
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', ...(process.env.PERSIST_TO ? ['--persist-to', process.env.PERSIST_TO] : []), '--command', sql], {
    cwd: join(import.meta.dirname, '../../server'),
    stdio: 'pipe',
  });
}

const loaded = (img) => img.evaluate((i) => i.decode().then(() => i.naturalWidth > 0));

async function main() {
  const browser = await chromium.launch();
  const jpeg = await portrait(browser);
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': jpeg.length });
    res.end(jpeg);
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  try {
    const a = await browser.newContext(phone);
    const page = await a.newPage();
    watch(page, 'owner');
    await page.goto(BASE + '/');
    await signIn(page, OWNER, 'Meera Fictionalkar');
    linkGoogle(OWNER, null); // also when an earlier run gave it one
    await page.reload();
    const account = page.getByRole('button', { name: 'Account' });
    await account.waitFor();
    check((await account.locator('img').count()) === 0 && (await account.innerText()).trim() === 'M', 'without a Google picture the account button shows the initial');

    linkGoogle(OWNER, `${IMG}/me=s96-c`);
    await page.reload();
    await account.locator('img').waitFor({ timeout: 15_000 });
    check(await loaded(account.locator('img')), 'the account button shows the Google picture');
    check(hits.includes('/me=s512-c'), 'the server asked for the larger picture');
    await account.click();
    await page.locator('dialog[open] .account-who img').waitFor();
    await shot(page, '01-account');
    await page.keyboard.press('Escape');

    if (!(await page.getByLabel('Tree name').count())) await page.getByRole('button', { name: 'Create a family tree' }).click();
    await page.getByLabel('Tree name').fill('Fictionalkar family');
    await page.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await page.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
    await page.locator('.status-open').waitFor({ timeout: 15_000 });
    const names = await page.locator('form input[type=text], form input:not([type])').evaluateAll((xs) => xs.map((x) => x.value).filter(Boolean));
    check(names.includes('Meera') && names.includes('Fictionalkar'), 'the name is filled in from the account');
    await shot(page, '02-name');
    await page.locator('form').getByRole('button', { name: 'Save' }).click();

    const panel = page.locator('.panel');
    await panel.waitFor();
    const useGoogle = panel.getByRole('button', { name: 'Use my Google photo' });
    await useGoogle.waitFor();
    check((await panel.locator('.photo-thumb').count()) === 0 && (await panel.getByText(OWNER, { exact: true }).count()) === 0, 'nothing is added on its own: no photo, no email');
    await useGoogle.scrollIntoViewIfNeeded();
    await shot(page, '03-offers');
    await useGoogle.click();
    await panel.locator('.photo-thumb-profile img').waitFor({ timeout: 20_000 });
    check(await loaded(panel.locator('.panel-avatar img')), 'the Google photo is the profile photo');
    check((await useGoogle.count()) === 0, 'it is not offered again while in use');
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await useGoogle.waitFor();
    check((await panel.locator('.photo-thumb').count()) === 0, 'undo removes it and offers it again');
    await useGoogle.click();
    await panel.locator('.photo-thumb-profile img').waitFor({ timeout: 20_000 });

    const addEmail = panel.getByRole('button', { name: 'Add my email to my card' });
    check((await panel.getByText('Only you and the tree’s admins can see your email').count()) === 1, 'it says who will see the email');
    await addEmail.click();
    const mail = panel.locator('.facts').getByRole('link', { name: OWNER });
    await mail.waitFor();
    check((await mail.getAttribute('href')) === `mailto:${OWNER}` && (await addEmail.count()) === 0, 'the email is on the card');
    await panel.getByRole('button', { name: 'Remove my email from my card' }).click();
    await addEmail.waitFor();
    await addEmail.click();
    await mail.waitFor();
    step('the email can be removed and added again');
    await panel.locator('.panel-body').evaluate((el) => el.scrollTo(0, 0));
    await shot(page, '04-card');
    await page.waitForTimeout(500);
    await page.reload();
    const tree = page.url().replace(/\/p\/.*$/, '');
    await mail.waitFor({ timeout: 15_000 }).catch(async () => {
      await page.goto(tree);
      await page.getByRole('button', { name: 'People', exact: true }).click();
      await page.locator('.person-row').first().click();
      await mail.waitFor({ timeout: 15_000 });
    });
    step('both are saved: still there after a reload');

    // An editor joins and opens the same card.
    const treeId = /\/t\/([^/?#]+)/.exec(page.url())[1];
    const invite = await page.evaluate(async (id) => {
      const r = await fetch(`/trees/${id}/invites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'editor', expiresInDays: 7, maxUses: 1 }) });
      return r.json();
    }, treeId);
    const b = await browser.newContext(phone);
    const other = await b.newPage();
    watch(other, 'editor');
    await other.goto(BASE + '/');
    await signIn(other, EDITOR, 'Asha Fictionalkar');
    const joined = await other.evaluate(async (code) => (await fetch(`/invites/${code}/accept`, { method: 'POST' })).status, invite.code);
    check(joined === 200, 'an editor joined');
    await other.goto(`${BASE}/t/${treeId}`);
    await other.getByRole('button', { name: 'People', exact: true }).click();
    await other.locator('.person-row').first().click();
    const theirs = other.locator('.panel');
    await theirs.locator('.panel-avatar img').waitFor({ timeout: 15_000 });
    check((await theirs.getByText(OWNER).count()) === 0, 'an editor does not see the email');
    check((await theirs.getByRole('button', { name: /my Google photo|my email/ }).count()) === 0, 'and is offered nothing on someone else’s card');
    await shot(other, '05-editor');
  } catch (err) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
    server.close();
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of 401/.test(p));
  if (real.length) {
    console.log('\nBrowser errors:');
    for (const p of real) console.log(`  ${p}`);
    process.exitCode = 1;
  } else console.log(`\nOK. Screenshots in ${SHOTS}`);
}

main().catch((err) => {
  console.error(err);
  if (problems.length) console.error(problems.join('\n'));
  process.exit(1);
});
