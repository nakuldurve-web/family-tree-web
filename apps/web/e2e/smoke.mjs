#!/usr/bin/env node
/**
 * End-to-end smoke test, run by hand against a local stack (not part of `pnpm test`):
 *
 *   # terminal 1: the API Worker with test sign-in (codes shown on the page)
 *   cd apps/server && npx wrangler dev --port 8787 --var EMAIL_MODE:screen \
 *     --var SCREEN_CODE_EMAILS:asha@example.com,ravi@example.com --var SCREEN_CODE_KEY:local-tester-key-123
 *   # terminal 2: the web app (proxies the API, so everything is same-origin on :5173)
 *   pnpm --filter @ft/web dev
 *   # terminal 3:
 *   pnpm --filter @ft/web e2e
 *
 * Environment: BASE_URL (default http://localhost:5173), TESTER_KEY (default as above),
 * OWNER_EMAIL / GUEST_EMAIL (allowlisted addresses), SHOTS (screenshot directory, default
 * e2e/screenshots). Sign-in starts are rate limited (5 an hour per address): use other
 * addresses or reset the local state (rm -rf apps/server/.wrangler/state, then migrate).
 *
 * Fictional people only. Uses Playwright's Chromium (require('playwright')).
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'asha@example.com';
const GUEST = process.env.GUEST_EMAIL ?? 'ravi@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'en-IN' };

const problems = [];
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${who} console: ${m.text()}`);
  });
}

function step(msg) {
  console.log(`• ${msg}`);
}

async function signIn(page, email, displayName) {
  await page.getByLabel('Email address').fill(email);
  const key = page.getByLabel('Tester key');
  if (await key.count()) await key.fill(KEY);
  await page.getByRole('button', { name: 'Send me a code' }).click();
  const code = page.getByTestId('test-code');
  await code.waitFor({ timeout: 10_000 });
  step(`${email}: test code shown on the page (${(await code.textContent())?.trim()})`);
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

/** The tree card whose name starts with `given` (Marathi names also contain the father's name). */
function card(svg, given) {
  return svg.locator('[data-pid]').filter({ has: svg.page().locator('text.card-name', { hasText: new RegExp(`^${given}\\b`) }) }).first();
}

async function addRelative(page, button, given, extra = async () => {}) {
  await page.locator('.panel').getByRole('button', { name: `+ ${button}`, exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('First name', { exact: true }).fill(given);
  await extra(dialog);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
}

async function main() {
  const browser = await chromium.launch();
  try {
    // ── the owner ──
    const a = await browser.newContext(phone);
    const pa = await a.newPage();
    watch(pa, 'owner');
    await pa.goto(BASE + '/');
    await pa.waitForURL('**/signin**');
    step('signed-out visit redirected to /signin');
    await pa.screenshot({ path: join(SHOTS, '01-signin.png') });
    await signIn(pa, OWNER, 'Asha Kulkarni');
    step('owner signed in');

    await pa.getByRole('heading', { name: 'Your family trees' }).waitFor();
    const create = pa.getByRole('button', { name: 'Create a family tree' });
    if (!(await pa.getByLabel('Tree name').count())) await create.click();
    await pa.getByLabel('Tree name').fill('Kulkarni family');
    await pa.getByLabel('Kinship terms in').selectOption('india/mr');
    await pa.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await pa.waitForURL('**/t/**');
    step(`tree created: ${new URL(pa.url()).pathname}`);

    await pa.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
    await pa.locator('.status-open').waitFor({ timeout: 15_000 });
    step('sync socket online; onboarding shown');
    await pa.getByLabel('First name', { exact: true }).fill('Asha');
    await pa.getByLabel('Surname', { exact: true }).fill('Kulkarni');
    await pa.getByText('Female', { exact: true }).click();
    await pa.getByLabel('Year').fill('1990');
    await pa.getByRole('button', { name: 'Save' }).click();
    await pa.locator('.panel').getByText('Now add your family').waitFor();
    step('added myself (claimed node); panel suggests adding family');

    await addRelative(pa, 'Father', 'Ravi', async (d) => d.getByLabel('Year').fill('1960'));
    await addRelative(pa, 'Mother', 'Sunita');
    await addRelative(pa, 'Brother', 'Ajay', async (d) => d.getByText('Elder', { exact: true }).click());
    await addRelative(pa, 'Sister', 'Anita', async (d) => d.getByText('Younger', { exact: true }).click());
    step('added father, mother, elder brother and younger sister');

    // Kinship terms on the cards (Marathi): father बाबा, mother आई, elder brother दादा.
    const svg = pa.locator('svg.tree-svg');
    for (const term of ['बाबा', 'आई', 'दादा', 'धाकटी बहीण']) await svg.getByText(term, { exact: true }).first().waitFor({ timeout: 5000 });
    step('kinship terms shown on cards: बाबा, आई, दादा, धाकटी बहीण');
    await pa.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 10_000 });
    step('all edits acknowledged by the server (no pending count)');
    await pa.screenshot({ path: join(SHOTS, '02-tree-with-panel.png') });

    // Close the panel, tap the father card: "What do I call them?"
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await pa.screenshot({ path: join(SHOTS, '03-tree.png') });
    await card(svg, 'Ravi').tap();
    await pa.locator('.kin-term', { hasText: 'बाबा' }).waitFor();
    await pa.locator('.kin-variant select').selectOption('india/en-IN');
    await pa.locator('.kin-term', { hasText: 'father' }).waitFor();
    step('person panel: "What do I call them?" = बाबा (Marathi), father (English)');
    await pa.screenshot({ path: join(SHOTS, '04-person-panel.png') });
    await pa.locator('.kin-variant select').selectOption('india/mr');

    // People list with cross-script search.
    await pa.getByRole('button', { name: 'People' }).click();
    await pa.getByLabel('Search people').fill('ajay');
    await pa.locator('.person-row', { hasText: 'Ajay' }).waitFor();
    await pa.getByLabel('Search people').fill('');
    await pa.screenshot({ path: join(SHOTS, '05-people.png') });
    step('people list and search work');

    // Invite link.
    await pa.getByRole('button', { name: 'Invite', exact: true }).click();
    await pa.getByText('Editor', { exact: true }).click();
    await pa.getByRole('button', { name: 'Create invite link' }).click();
    const link = await pa.getByTestId('invite-link').inputValue();
    step(`invite link created: ${link.replace(/[^/]+$/, '…')}`);
    await pa.screenshot({ path: join(SHOTS, '06-invite.png') });

    // ── the guest, in a second browser context ──
    const b = await browser.newContext(phone);
    const pb = await b.newPage();
    watch(pb, 'guest');
    await pb.goto(link);
    await pb.getByRole('link', { name: 'Open the invitation' }).click();
    await pb.waitForURL('**/?invite=**');
    await pb.getByText('invited you to join “Kulkarni family”').waitFor();
    step('guest: invite landing page → app join screen with the preview');
    await pb.screenshot({ path: join(SHOTS, '07-join-signed-out.png') });
    await pb.getByRole('button', { name: 'Sign in to join' }).click();
    await signIn(pb, GUEST, 'Ravi Kulkarni');
    await pb.waitForURL('**/join/**');
    await pb.getByRole('button', { name: 'Join the tree' }).click();
    await pb.waitForURL('**/t/**');
    await card(pb.locator('svg.tree-svg'), 'Asha').waitFor({ timeout: 15_000 });
    step('guest joined and sees the tree');
    await pb.screenshot({ path: join(SHOTS, '08-guest-tree.png') });

    // Live sync: the owner adds a spouse; the guest sees it without reloading.
    await pa.getByRole('button', { name: 'Tree', exact: true }).click();
    const open = pa.locator('.panel').getByRole('button', { name: 'Close' });
    if (await open.count()) await open.click();
    await card(svg, 'Asha').tap();
    await addRelative(pa, 'Spouse', 'Vikram');
    await card(pb.locator('svg.tree-svg'), 'Vikram').waitFor({ timeout: 15_000 });
    step('live sync: the guest sees the spouse the owner just added');

    // Reload: the tree opens from the device copy.
    await pb.reload();
    await card(pb.locator('svg.tree-svg'), 'Vikram').waitFor({ timeout: 15_000 });
    step('guest reload: tree shown again');

    await a.close();
    await b.close();
  } finally {
    await browser.close();
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of 401/.test(p));
  if (real.length) {
    console.log('\nBrowser errors:');
    for (const p of real) console.log(`  ${p}`);
  }
  console.log(`\nOK. Screenshots in ${SHOTS}`);
}

main().catch((err) => {
  console.error(err);
  if (problems.length) console.error(problems.join('\n'));
  process.exit(1);
});
