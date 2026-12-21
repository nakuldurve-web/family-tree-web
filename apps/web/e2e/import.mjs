#!/usr/bin/env node
/**
 * End-to-end test of "Import a family file", run by hand against a local stack (not part
 * of `pnpm test`), the same way as e2e/smoke.mjs:
 *
 *   # terminal 1: the API Worker with test sign-in (testers and key from .dev.vars)
 *   cd apps/server && pnpm dev --port 8787 --var EMAIL_MODE:screen
 *   # terminal 2: the web app (proxies the API, so everything is same-origin on :5173)
 *   pnpm --filter @ft/web dev
 *   # terminal 3 (TESTER_KEY = SCREEN_CODE_KEY from apps/server/.dev.vars):
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:import
 *
 * It writes a fictional GEDCOM file and a fictional workbook laid out like the old family
 * website's spreadsheet into a temporary directory, imports each into a fresh tree through
 * the UI, checks that the people appear, claims one ("This is me") and checks the kinship
 * terms on the tree cards. Never point it at a real family file.
 *
 * Environment: BASE_URL (default http://localhost:5173), TESTER_KEY, OWNER_EMAIL (an
 * allowlisted address, default meera@example.com), SHOTS (screenshot directory, default
 * e2e/screenshots). Uses Playwright's Chromium and exceljs (dev dependencies).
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
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots');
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

// ── fictional files ──

const GEDCOM = [
  '0 HEAD',
  '1 SOUR FictionalTreeMaker',
  '1 GEDC',
  '2 VERS 5.5.1',
  '1 CHAR UTF-8',
  '0 @I1@ INDI',
  '1 NAME Anil /Fictionalkar/',
  '1 SEX M',
  '1 BIRT',
  '2 DATE 12 MAR 1950',
  '2 PLAC Pune, Maharashtra, India',
  '1 OBJE',
  '2 FILE photos/anil.jpg',
  '0 @I2@ INDI',
  '1 NAME Meena /Fictionalkar/',
  '1 SEX F',
  '1 BIRT',
  '2 DATE 1954',
  '0 @I3@ INDI',
  '1 NAME Kiran /Fictionalkar/',
  '1 SEX M',
  '1 BIRT',
  '2 DATE 4 JUN 1980',
  '0 @I4@ INDI',
  '1 NAME Leela /Fictionalkar/',
  '1 SEX F',
  '1 BIRT',
  '2 DATE 1977',
  '1 SOUR @S1@',
  '0 @I5@ INDI',
  '1 NAME Prakash /Fictionalkar/',
  '1 SEX M',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I4@',
  '1 CHIL @I3@',
  '1 MARR',
  '2 DATE 1975',
  '0 @F2@ FAM',
  '1 HUSB @I5@',
  '1 CHIL @I1@',
  '0 @S1@ SOUR',
  '1 TITL A fictional register',
  '0 TRLR',
  '',
].join('\n');

async function legacyWorkbook(path) {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet('Main');
  main.addRow(['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full']);
  main.addRow(['Generation_1', 'Generation_1', '', 'Generation_1', '', '']);
  main.addRow(['Govind', 'Govind Hari Joshi', 'Generation_1', '', 'Gangubai', 'Gangubai Govind Joshi']);
  main.addRow(['Vinayak', 'Vinayak Govind Joshi', 'Govind', 'Pune', 'Kamala', 'Kamala Vinayak Joshi']);
  main.addRow(['Shobha', 'Shobha Govind Joshi', 'Govind', 'Mumbai', '', '']);
  main.addRow(['Suresh', 'Suresh Vinayak Joshi', 'Vinayak', '', 'Asha', 'Asha Suresh Joshi']);
  main.addRow(['Mahesh', 'Mahesh Vinayak Joshi', 'Vinayak', '', '', '']);
  const images = wb.addWorksheet('images');
  images.addRow(['person', 'image']);
  images.addRow(['Govind', 'https://images.example.com/govind.jpg']);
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

async function importFile(page, file, people, prefix) {
  await page.getByRole('button', { name: 'Import a family file' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByText('Old family website spreadsheet (.xlsx)').waitFor();
  if (prefix === 'gedcom') await page.screenshot({ path: join(SHOTS, `${prefix}-1-choose.png`) });
  await dialog.locator('input[type=file]').setInputFiles(file);
  const confirm = dialog.getByRole('button', { name: `Import ${people} people` });
  await confirm.waitFor({ timeout: 20_000 });
  const counts = (await dialog.locator('.import-counts li').allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim());
  step(`${prefix}: preview shows ${counts.join(', ')}`);
  const facts = await dialog.locator('.summary-list li').allTextContents();
  if (facts.length) step(`${prefix}: preview notes: ${facts.length} (${facts.map((f) => f.split(' ').slice(0, 6).join(' ')).join(' | ')} …)`);
  await page.screenshot({ path: join(SHOTS, `${prefix}-2-preview.png`) });
  await confirm.click();
  await dialog.getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
  step(`${prefix}: success screen: "${(await dialog.locator('.lead').textContent())?.trim()}"`);
  await page.screenshot({ path: join(SHOTS, `${prefix}-3-done.png`) });
  await dialog.getByRole('button', { name: 'Find myself in the list' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.getByText(`${people} people`, { exact: true }).waitFor({ timeout: 15_000 });
  step(`${prefix}: the people list shows ${people} people`);
}

async function claim(page, given) {
  await page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first().click();
  const panel = page.locator('.panel');
  await panel.getByRole('button', { name: 'This is me' }).click();
  await page.getByText('Done. This is you now.').waitFor({ timeout: 10_000 });
  await panel.getByRole('button', { name: 'This is me' }).waitFor({ state: 'detached', timeout: 10_000 });
  step(`claimed ${given} ("This is me")`);
}

async function expectTerms(page, terms, prefix) {
  const svg = page.locator('svg.tree-svg');
  for (const term of terms) await svg.getByText(term, { exact: true }).first().waitFor({ timeout: 10_000 });
  step(`${prefix}: kinship terms on the cards: ${terms.join(', ')}`);
  await page.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 10_000 });
  await page.screenshot({ path: join(SHOTS, `${prefix}-4-tree.png`) });
}

async function menuSaysNotEmpty(page) {
  await page.getByRole('button', { name: 'Tree menu' }).click();
  const dialog = page.locator('dialog[open]');
  const button = dialog.getByRole('button', { name: 'Import a family file' });
  if (!(await button.isDisabled())) throw new Error('import should be disabled in a tree with people');
  await dialog.getByText('Importing works only in a new, empty tree', { exact: false }).waitFor();
  step('tree menu: import disabled, with the explanation');
  await dialog.getByRole('button', { name: 'Close' }).click();
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-import-e2e-'));
  const ged = join(dir, 'fictional-family.ged');
  const xlsx = join(dir, 'fictional-old-site.xlsx');
  writeFileSync(ged, GEDCOM);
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

    // GEDCOM into a fresh tree; claim Kiran; father बाबा, mother आई, elder sister ताई, grandfather आजोबा.
    await newTree(page, 'Fictionalkar family');
    await importFile(page, ged, 5, 'gedcom');
    await claim(page, 'Kiran');
    await page.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await expectTerms(page, ['बाबा', 'आई', 'ताई', 'आजोबा'], 'gedcom');
    await menuSaysNotEmpty(page);

    // The old family website's spreadsheet into another fresh tree; claim Suresh.
    await newTree(page, 'Fictional Joshi family');
    await importFile(page, xlsx, 8, 'xlsx');
    await claim(page, 'Suresh');
    await page.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await expectTerms(page, ['बाबा', 'आई', 'आजोबा'], 'xlsx');

    // Reload: the imported tree opens again from the device copy.
    await page.reload();
    await page.locator('svg.tree-svg').getByText('आजोबा', { exact: true }).first().waitFor({ timeout: 15_000 });
    step('reload: the imported tree is shown again');
    await ctx.close();
  } catch (err) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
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
