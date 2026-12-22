#!/usr/bin/env node
/**
 * End-to-end test of "Tidy up", run by hand against a local stack (not part of `pnpm test`),
 * the same way as e2e/import.mjs:
 *
 *   # terminal 1: the API Worker with test sign-in (testers and key from .dev.vars)
 *   cd apps/server && pnpm dev --port 8787 --var EMAIL_MODE:screen
 *   # terminal 2: the web app (proxies the API, so everything is same-origin on :5173)
 *   pnpm --filter @ft/web dev
 *   # terminal 3 (TESTER_KEY = SCREEN_CODE_KEY from apps/server/.dev.vars):
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:tidy
 *
 * It writes a fictional workbook laid out like the old family website's spreadsheet, with the
 * gaps such an import leaves (sex unknown, a bracketed surname, a nickname, a long name split
 * by guesswork, marriages all "current", nobody deceased, notes that are just a town), imports
 * it into a fresh tree, takes "Tidy up" from the import's success screen and walks every
 * section: one at a time and as a list, skip, undo, "move all", then checks the Tree menu
 * count and the person panel. Never point it at a real family file.
 *
 * Environment: BASE_URL (default http://localhost:5173), TESTER_KEY, OWNER_EMAIL (an
 * allowlisted address, default meera@example.com), SHOTS (screenshot directory, default
 * e2e/screenshots/tidy). Uses Playwright's Chromium and exceljs (dev dependencies).
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'meera@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'tidy');
mkdirSync(SHOTS, { recursive: true });

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'en-IN' };

const problems = [];
function watch(page) {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
}
const step = (msg) => console.log(`• ${msg}`);
let shot = 0;
const snap = (page, name) => page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, '0')}-${name}.png`) });
function check(cond, msg) {
  if (!cond) throw new Error(`check failed: ${msg}`);
}

// ── a fictional spreadsheet with the gaps ──

async function legacyWorkbook(path) {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet('Main');
  main.addRow(['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full']);
  main.addRow(['Generation_1', 'Generation_1', '', 'Generation_1', '', '']);
  // A nickname in brackets; his wife's maiden surname in brackets (one word: stored as a nickname).
  main.addRow(['Keshav', 'Keshav Hari Deshpande (Dada)', 'Generation_1', 'Wai', 'Yamuna', 'Yamuna Deshpande (Gokhale)']);
  main.addRow(['Madhav', 'Madhav Keshav Deshpande', 'Keshav', 'Pune', 'Leela', 'Leela Gokhale']);
  main.addRow(['Arvind', 'Arvind Madhav Deshpande', 'Madhav', 'Satara', '', '']);
  main.addRow(['Shobha', 'Shobha Keshav Deshpande', 'Keshav', 'She taught at the school near the river.', '', '']);
  // Four words: split by guesswork.
  main.addRow(['Kusum', 'Kusum Keshav Bhave Kale', 'Keshav', '+91 98200 12345', '', '']);
  // A couple with no naming evidence: both sexes unknown.
  main.addRow(['Sunil', 'Sunil Deshpande', 'Generation_1', '', 'Asha', 'Asha Deshpande']);
  wb.addWorksheet('images').addRow(['person', 'image']);
  wb.addWorksheet('links').addRow(['person', 'link', 'tooltip']);
  wb.addWorksheet('gdrives').addRow(['description', 'link']);
  writeFileSync(path, new Uint8Array(await wb.xlsx.writeBuffer()));
}

// ── UI steps ──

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

async function newTree(page, name) {
  await page.goto(BASE + '/');
  await page.getByRole('heading', { name: 'Your family trees' }).waitFor();
  if (!(await page.getByLabel('Tree name').count())) await page.getByRole('button', { name: 'Create a family tree' }).click();
  await page.getByLabel('Tree name').fill(name);
  await page.getByLabel('Kinship terms in').selectOption('india/mr');
  await page.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
  await page.waitForURL('**/t/**');
  await page.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
  await page.locator('.status-open').waitFor({ timeout: 15_000 });
}

const dialog = (page) => page.locator('dialog[open]');
/** The card whose title (the person, or the couple) contains `text`. */
const card = (page, text) => dialog(page).locator('.tidy-item', { has: page.locator('.tidy-item-title', { hasText: text }) }).first();

async function openSection(page, title) {
  await dialog(page).locator('.tidy-section-button', { hasText: title }).click();
  await dialog(page).getByRole('heading', { name: title, level: 2 }).waitFor();
}
async function backToSections(page) {
  await dialog(page).getByRole('button', { name: '‹ All sections' }).click();
  await dialog(page).locator('.tidy-sections').waitFor();
}
async function listMode(page) {
  await dialog(page).getByRole('radio', { name: 'As a list' }).check();
}
const left = async (page) => Number(/(\d+) left/.exec((await dialog(page).locator('.tidy-section-head [role=status]').textContent()) ?? '')?.[1] ?? NaN);
/** Undo of the last change, offered inside the dialog. */
async function undoLast(page) {
  await dialog(page).locator('.tidy-undo').getByRole('button', { name: 'Undo' }).click();
  await dialog(page).locator('.tidy-undo').getByText('Undone').waitFor({ timeout: 5_000 });
}
async function sectionCounts(page) {
  const out = {};
  for (const b of await dialog(page).locator('.tidy-section-button').all()) {
    const title = (await b.locator('strong').textContent())?.trim();
    const count = (await b.locator('.tidy-count').textContent())?.trim();
    out[title] = count === '✓' ? 0 : Number(count);
  }
  return out;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-tidy-e2e-'));
  const xlsx = join(dir, 'fictional-old-site.xlsx');
  await legacyWorkbook(xlsx);
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    watch(page);
    await page.goto(BASE + '/');
    await page.waitForURL('**/signin**');
    await signIn(page, OWNER, 'Meera Fictionalkar');
    step('owner signed in');

    // ── import, then "Tidy up" from the success screen ──
    await newTree(page, 'Fictional Deshpande family');
    await page.getByRole('button', { name: 'Import a family file' }).click();
    await dialog(page).locator('input[type=file]').setInputFiles(xlsx);
    await dialog(page).getByRole('button', { name: 'Import 9 people' }).click();
    await dialog(page).getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
    await dialog(page).locator('.tidy-offer').waitFor();
    await snap(page, 'import-done-offer');
    step('import finished; the success screen offers Tidy up');
    await dialog(page).locator('.tidy-offer').getByRole('button', { name: 'Tidy up' }).click();
    await dialog(page).getByRole('heading', { name: 'Tidy up', level: 2 }).waitFor();
    await dialog(page).locator('.tidy-sections').waitFor({ timeout: 20_000 });
    // Wait until the imported people have arrived and been counted.
    await page.waitForFunction(() => [...document.querySelectorAll('dialog[open] .tidy-count')].some((x) => /\d/.test(x.textContent ?? '')), null, { timeout: 20_000 });
    const before = await sectionCounts(page);
    step(`overview: ${JSON.stringify(before)}`);
    check(before['Male or female'] >= 5, 'several people with sex unknown');
    check(before['Names'] >= 3, 'bracket, nickname and long-name items');
    check(before['Marriages'] === 3, 'three current marriages');
    check(before['Living or deceased'] === 9, 'everyone living-or-deceased unknown');
    check(before['Birth dates'] === 9, 'nobody has a birth date');
    check(before['Lives in'] === 3, 'three town notes (the sentence and the phone are not offered)');
    await snap(page, 'overview');

    // ── sex ──
    await openSection(page, 'Male or female');
    await snap(page, 'sex-one');
    const sexLeft = await left(page);
    await listMode(page);
    await card(page, 'Sunil Deshpande').getByRole('button', { name: 'Male', exact: true }).click();
    await card(page, 'Sunil Deshpande').waitFor({ state: 'detached' });
    await card(page, 'Asha Deshpande').getByText('Spouse is male').waitFor();
    step('sex: Sunil → male; Asha now shows the hint "Spouse is male" (not applied)');
    await snap(page, 'sex-list-hint');
    await card(page, 'Asha Deshpande').getByRole('button', { name: 'Female', exact: true }).click();
    await card(page, 'Asha Deshpande').waitFor({ state: 'detached' });
    await card(page, 'Shobha').getByRole('button', { name: 'Female', exact: true }).click();
    await card(page, 'Shobha').waitFor({ state: 'detached' });
    await undoLast(page);
    await card(page, 'Shobha').waitFor();
    step('sex: Shobha → female, then Undo brings her back');
    check((await left(page)) === sexLeft - 2, 'two people done');
    await dialog(page).getByRole('radio', { name: 'One at a time' }).check();
    const firstName = (await dialog(page).locator('.tidy-item-title').textContent())?.trim();
    await dialog(page).locator('.tidy-item').getByRole('button', { name: 'Skip', exact: true }).click();
    await page.waitForFunction((n) => document.querySelector('dialog[open] .tidy-item-title')?.textContent?.trim() !== n, firstName);
    check((await left(page)) === sexLeft - 3, 'skip hides the item');
    await dialog(page).getByText('1 skipped.').waitFor();
    step(`sex: skipped ${firstName}; the next person is shown`);
    await backToSections(page);

    // ── names ──
    await openSection(page, 'Names');
    await listMode(page);
    await snap(page, 'names-list');
    const yamuna = card(page, 'Yamuna');
    await yamuna.locator('.tidy-names').getByText('Married name', { exact: true }).waitFor();
    await yamuna.locator('.tidy-names').getByText('Birth name', { exact: true }).waitFor();
    await yamuna.locator('.tidy-names').getByText('Yamuna Gokhale', { exact: true }).waitFor();
    await yamuna.getByRole('button', { name: 'Accept', exact: true }).click();
    await yamuna.waitFor({ state: 'detached' });
    step('names: Yamuna "(Gokhale)" → married name Yamuna Deshpande + birth name Yamuna Gokhale');
    const kusum = card(page, 'Kusum');
    await kusum.getByRole('button', { name: 'Edit', exact: true }).click();
    await kusum.locator('.tidy-name-edit').first().waitFor();
    await snap(page, 'names-edit');
    const fs2 = kusum.locator('.tidy-name-edit').nth(1);
    await fs2.getByLabel('Surname').fill('Bhave');
    await kusum.locator('.tidy-name-edit').first().getByLabel('Surname').fill('Kale');
    await kusum.getByRole('button', { name: 'Done editing' }).click();
    await kusum.locator('.tidy-names').getByText('Kusum Bhave', { exact: true }).waitFor();
    await kusum.getByRole('button', { name: 'Accept', exact: true }).click();
    await kusum.waitFor({ state: 'detached' });
    step('names: Kusum (four words) split and edited, then accepted');
    const keshav = card(page, 'Keshav');
    await keshav.getByText('Keep as nickname').waitFor();
    await keshav.getByRole('button', { name: 'Accept', exact: true }).click();
    await keshav.waitFor({ state: 'detached' });
    step('names: Keshav keeps "Dada" as a nickname (no change; settled on this device)');
    await backToSections(page);

    // ── marriages ──
    await openSection(page, 'Marriages');
    await snap(page, 'marriages-one');
    await listMode(page);
    await card(page, 'Keshav Hari').getByRole('button', { name: 'Ended by death' }).click();
    await card(page, 'Keshav Hari').waitFor({ state: 'detached' });
    await card(page, 'Madhav Keshav').getByRole('button', { name: 'Current', exact: true }).click();
    await card(page, 'Madhav Keshav').waitFor({ state: 'detached' });
    await card(page, 'Sunil').getByRole('button', { name: 'Divorced' }).click();
    await dialog(page).getByText('All done here.').waitFor();
    step('marriages: ended by death, current, divorced');
    await backToSections(page);

    // ── living or deceased (oldest generation first) ──
    await openSection(page, 'Living or deceased');
    const firstLiving = (await dialog(page).locator('.tidy-item-title').textContent())?.trim() ?? '';
    check(/Keshav|Yamuna|Sunil|Asha/.test(firstLiving), `oldest generation first (got ${firstLiving})`);
    await snap(page, 'living-one');
    await dialog(page).getByLabel('Year of death (optional)').fill('1984');
    await dialog(page).getByRole('button', { name: 'Mark deceased' }).click();
    await page.waitForFunction((n) => document.querySelector('dialog[open] .tidy-item-title')?.textContent?.trim() !== n, firstLiving);
    step(`living: ${firstLiving} marked deceased (1984)`);
    const second = (await dialog(page).locator('.tidy-item-title').textContent())?.trim() ?? '';
    await dialog(page).getByRole('button', { name: 'Mark deceased' }).click();
    await page.waitForFunction((n) => document.querySelector('dialog[open] .tidy-item-title')?.textContent?.trim() !== n, second);
    const third = (await dialog(page).locator('.tidy-item-title').textContent())?.trim() ?? '';
    await dialog(page).getByRole('button', { name: 'Living', exact: true }).click();
    await page.waitForFunction((n) => document.querySelector('dialog[open] .tidy-item-title')?.textContent?.trim() !== n, third);
    step(`living: ${second} deceased without a year; ${third} living`);
    await dialog(page).getByLabel('Year of death (optional)').fill('3000');
    await dialog(page).getByRole('button', { name: 'Mark deceased' }).click();
    await dialog(page).getByText('Enter a year between 1 and').waitFor();
    await snap(page, 'living-bad-year');
    step('living: an impossible year is refused with a message');
    await backToSections(page);

    // ── birth dates ──
    await openSection(page, 'Birth dates');
    const birthLeft = await left(page);
    check(birthLeft === 9, 'nobody has a birth date yet');
    const bornFirst = (await dialog(page).locator('.tidy-item-title').textContent())?.trim() ?? '';
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await dialog(page).getByText('Enter a year or a date.').waitFor();
    await dialog(page).getByLabel('Year', { exact: true }).fill('2199');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await dialog(page).getByText('This date is in the future.').waitFor();
    await snap(page, 'birth-one');
    await dialog(page).getByLabel('Year', { exact: true }).fill('1968');
    await dialog(page).getByLabel('Year', { exact: true }).press('Enter');
    await page.waitForFunction((n) => document.querySelector('dialog[open] .tidy-item-title')?.textContent?.trim() !== n, bornFirst);
    check((await left(page)) === birthLeft - 1, 'one birth date saved');
    await undoLast(page);
    check((await left(page)) === birthLeft, 'undo brings the person back');
    await listMode(page);
    const madhavBirth = card(page, 'Madhav Keshav');
    await madhavBirth.getByLabel('I know the exact date').check();
    await madhavBirth.getByLabel('Date', { exact: true }).fill('1941-03-12');
    await madhavBirth.getByRole('button', { name: 'Save', exact: true }).click();
    await madhavBirth.waitFor({ state: 'detached' });
    await snap(page, 'birth-list');
    step(`birth dates: ${bornFirst} saved and undone; Madhav gets a full date`);
    await backToSections(page);

    // ── lives in ──
    await openSection(page, 'Lives in');
    await snap(page, 'places-one');
    await listMode(page);
    await dialog(page).getByRole('button', { name: 'Move all 3 to Lives in' }).click();
    await dialog(page).getByText('All done here.').waitFor();
    step('lives in: moved all 3 in one go');
    await undoLast(page);
    await card(page, 'Madhav Keshav').waitFor({ timeout: 10_000 });
    check((await left(page)) === 3, 'undo brings all three notes back');
    step('lives in: Undo brought the three notes back');
    await snap(page, 'places-list');
    await card(page, 'Madhav Keshav').getByRole('button', { name: 'Move to Lives in' }).click();
    await card(page, 'Madhav Keshav').waitFor({ state: 'detached' });
    step('lives in: Madhav’s "Pune" moved on its own');
    await backToSections(page);
    const after = await sectionCounts(page);
    step(`overview after: ${JSON.stringify(after)}`);
    await snap(page, 'overview-after');
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await dialog(page).waitFor({ state: 'detached' });

    // ── the Tree menu count and the person panel ──
    await page.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 15_000 });
    await page.getByRole('button', { name: 'Tree menu' }).click();
    const total = Object.values(after).reduce((n, x) => n + x, 0);
    await dialog(page).getByRole('button', { name: `Tidy up (${total})` }).waitFor({ timeout: 10_000 });
    step(`tree menu: "Tidy up (${total})"`);
    await snap(page, 'tree-menu');
    await dialog(page).getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'People', exact: true }).click();
    await page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: /^Madhav\b/ }) }).first().click();
    const panel = page.locator('.panel');
    await panel.getByText('Lives in').waitFor();
    await panel.getByText('Pune', { exact: true }).waitFor();
    await panel.getByText('12 March 1941').waitFor();
    step('person panel: Madhav "Lives in Pune" (the note is gone)');
    await snap(page, 'panel-lives-in');
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'People', exact: true }).click();
    await page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: /^Yamuna\b/ }) }).first().click();
    await panel.getByText('Birth name').waitFor();
    await panel.getByText('Yamuna Gokhale').waitFor();
    step('person panel: Yamuna shows her birth name');
    await snap(page, 'panel-birth-name');

    // ── the Review tab lists what is left, and opens a section directly ──
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await page.getByRole('heading', { name: `Details to check (${total})` }).waitFor({ timeout: 10_000 });
    await page.getByText('Nothing is waiting for review.').waitFor({ state: 'detached' });
    await snap(page, 'review-tab');
    const row = page.locator('.review-tidy .tidy-section-button').first();
    const rowTitle = (await row.locator('strong').textContent())?.trim() ?? '';
    const rowCount = Number(await row.locator('.tidy-count').textContent());
    await row.click();
    await dialog(page).getByRole('heading', { name: rowTitle, level: 2 }).waitFor();
    if ((await left(page)) !== rowCount) throw new Error(`review tab says ${rowCount} for ${rowTitle}, the section says ${await left(page)}`);
    await snap(page, 'review-tab-section');
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    step(`review tab: "Details to check (${total})" opens "${rowTitle}" with ${rowCount} left`);

    // Reload: everything stuck (server state and the device's skip marks).
    await page.reload();
    await page.getByRole('button', { name: 'Tree menu' }).click();
    await dialog(page).getByRole('button', { name: `Tidy up (${total})` }).waitFor({ timeout: 15_000 });
    step('reload: the count is the same');
    await ctx.close();
  } catch (err) {
    for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of 401/.test(p));
  if (real.length) {
    console.log('\nBrowser errors:');
    for (const p of real) console.log(`  ${p}`);
    process.exitCode = 1;
  }
  console.log(`\nOK. Screenshots in ${SHOTS}`);
}

main().catch((err) => {
  console.error(err);
  if (problems.length) console.error(problems.join('\n'));
  process.exit(1);
});
