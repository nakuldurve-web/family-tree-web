#!/usr/bin/env node
/**
 * The family spreadsheet, run by hand against a local stack (see e2e/smoke.mjs for how): the
 * template is downloaded, filled in with a mistake, corrected and imported; the tree is saved as
 * a spreadsheet and imported into another tree. Fictional people only.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'meera@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'spreadsheet');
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

const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const TREE = `Kulkarni family ${Date.now().toString(36)}`;
const dialogOf = (page) => page.locator('dialog[open]');

const menu = async (page, item) => {
  await page.getByRole('button', { name: 'Tree menu' }).click();
  await dialogOf(page).getByRole('button', { name: item, exact: true }).click();
};
const row = (page, given) => page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first();

async function newTree(page, name) {
  await page.goto(BASE + '/');
  await page.getByRole('heading', { name: 'Your family trees' }).waitFor();
  if (!(await page.getByLabel('Tree name').count())) await page.getByRole('button', { name: 'Create a family tree' }).click();
  await page.getByLabel('Tree name').fill(name);
  await page.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
  await page.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
  await page.locator('.status-open').waitFor({ timeout: 15_000 });
}


async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-sheet-e2e-'));
  const browser = await chromium.launch();
  try {
    const a = await browser.newContext({ ...phone, acceptDownloads: true });
    const pa = await a.newPage();
    watch(pa, 'owner');
    // ── from the help page, without an account ──
    await pa.goto(BASE + '/help#spreadsheet');
    const [help] = await Promise.all([pa.waitForEvent('download'), pa.locator('#spreadsheet').getByRole('link', { name: 'Download the template' }).click()]);
    if (help.suggestedFilename() !== 'family-tree-template.xlsx') throw new Error(`unexpected name: ${help.suggestedFilename()}`);
    await shot(pa, '01-help');
    step('the template downloads from the help page, signed out');

    await pa.goto(BASE + '/signin');
    await signIn(pa, OWNER, 'Meera Joshi');
    await newTree(pa, TREE);
    await shot(pa, '02-start');
    await pa.getByRole('button', { name: 'Import a family file' }).click();
    const [file] = await Promise.all([pa.waitForEvent('download'), dialogOf(pa).getByRole('link', { name: 'Download the template' }).click()]);
    await shot(pa, '03-import');
    const template = join(dir, 'template.xlsx');
    await file.saveAs(template);

    // ── filled in, with one wrong number ──
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(template);
    const people = wb.getWorksheet('People');
    const at = Object.fromEntries(people.getRow(1).values.slice(1).map((h, i) => [h, i + 1]));
    const fill = (no, cells) => {
      for (const [h, v] of Object.entries(cells)) {
        if (!at[h]) throw new Error(`no column ${h}`);
        people.getRow(no + 1).getCell(at[h]).value = v;
      }
    };
    fill(1, { 'First name': 'Govind', Surname: 'Joshi', 'Male or female': 'Male', 'Living? (Yes or No)': 'No', Born: 'about 1930' });
    fill(2, { 'First name': 'Suresh', Surname: 'Joshi', 'Male or female': 'Male', Father: 1, Mother: 'Kamala', 'Husband or wife': '3', Born: 1958 });
    fill(3, { 'First name': 'Meera', Surname: 'Joshi', 'Male or female': 'Female', 'Surname before marriage': 'Patil', 'Lives in': 'Pune' });
    fill(4, { 'First name': 'Rahul', Surname: 'Joshi', 'Male or female': 'Male', Father: '2', Mother: '33' });
    const ours = join(dir, 'our family.xlsx');
    await wb.xlsx.writeFile(ours);
    await dialogOf(pa).locator('input[type=file]').setInputFiles(ours);
    await dialogOf(pa).getByText('Row 5: Mother is No. 33, but row 34 with that number has no name.').waitFor({ timeout: 20_000 });
    await shot(pa, '04-correct-this');
    step('a wrong number is explained by its row, and nothing is imported');
    fill(4, { Mother: '3' });
    await wb.xlsx.writeFile(ours);
    await dialogOf(pa).locator('input[type=file]').setInputFiles(ours);
    await dialogOf(pa).getByRole('button', { name: 'Import 5 people' }).waitFor({ timeout: 20_000 });
    await dialogOf(pa).getByText(/^“Kamala” \(Mother, row 3\) has no row/).waitFor();
    await shot(pa, '05-preview');
    await dialogOf(pa).getByRole('button', { name: 'Import 5 people' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Show the tree' }).click({ timeout: 20_000 });
    for (const n of ['Govind', 'Kamala', 'Suresh', 'Meera', 'Rahul']) await pa.locator('svg.tree-svg').getByText(n, { exact: false }).first().waitFor();
    await shot(pa, '06-tree');
    step('corrected and imported: five people, the mother without a row among them');

    // ── saved as a spreadsheet ──
    await menu(pa, 'Save a backup');
    await dialogOf(pa).getByRole('button', { name: 'Prepare the spreadsheet' }).click();
    await dialogOf(pa).getByText('The spreadsheet is ready: 5 people.').waitFor({ timeout: 20_000 });
    await dialogOf(pa).getByRole('heading', { name: 'As a spreadsheet' }).scrollIntoViewIfNeeded();
    await shot(pa, '07-save');
    const [saved] = await Promise.all([pa.waitForEvent('download'), dialogOf(pa).getByRole('link', { name: 'Save the spreadsheet' }).click()]);
    const copy = join(dir, 'copy.xlsx');
    await saved.saveAs(copy);
    if (process.env.KEEP) await saved.saveAs(process.env.KEEP);
    if (!/ backup \d{4}-\d\d-\d\d\.xlsx$/.test(saved.suggestedFilename())) throw new Error(`unexpected name: ${saved.suggestedFilename()}`);
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    await newTree(pa, `${TREE} again`);
    await pa.getByRole('button', { name: 'Import a family file' }).click();
    await dialogOf(pa).locator('input[type=file]').setInputFiles(copy);
    await dialogOf(pa).getByRole('button', { name: 'Import 5 people' }).waitFor({ timeout: 20_000 });
    if (await dialogOf(pa).locator('.import-warnings').count()) throw new Error('the saved copy should import without remarks');
    await dialogOf(pa).getByRole('button', { name: 'Import 5 people' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Find myself in the list' }).click({ timeout: 20_000 });
    await row(pa, 'Meera').click();
    await pa.locator('.panel').getByText('Name before marriage').waitFor();
    await pa.locator('.panel').getByText('Pune').first().waitFor();
    step('saved as a spreadsheet and imported into another tree, name before marriage and town included');
  } catch (err) {
    for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of 40[14]/.test(p));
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
