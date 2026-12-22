#!/usr/bin/env node
/**
 * End-to-end test of a marriage within the family, the order of brothers and sisters, names in
 * handwriting and the photo albums below the tree, run by hand like e2e/import.mjs (same local
 * stack and environment variables). It imports a fictional old-site workbook in which two
 * cousins married, and a fictional GEDCOM file whose children have no dates.
 *
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:branches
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

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-IN' };
const problems = [];
function watch(page) {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
}
/** Google's preview pages, which the test machine cannot reach: a grid of coloured pictures. */
const previews = [];
async function fakeDrive(page) {
  await page.context().route('https://drive.google.com/**', (route) => {
    previews.push({ url: route.request().url(), referer: route.request().headers().referer ?? null });
    const cells = ['#8ecae6', '#ffb703', '#90be6d', '#f28482', '#cdb4db', '#84a59d'].map((c) => `<div style="background:${c};height:110px;border-radius:8px"></div>`).join('');
    return route.fulfill({ contentType: 'text/html', body: `<body style="margin:12px;display:grid;grid-template-columns:repeat(3,1fr);gap:10px">${cells}</body>` });
  });
}
const step = (msg) => console.log(`• ${msg}`);
const same = (what, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  step(`${what}: ${Array.isArray(got) ? got.join(', ') : got}`);
};

/** Two brothers' lines (Vinayak's and Arun's) joined by a marriage: Suresh + Deepa → Nikhil. */
async function workbook(path) {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet('Main');
  main.addRow(['person', 'person_full', 'parent', 'tooltip', 'spouse', 'spouse_full']);
  main.addRow(['Govind', 'Govind Hari Joshi', '', '', 'Gangubai', 'Gangubai Govind Joshi']);
  main.addRow(['Vinayak', 'Vinayak Govind Joshi', 'Govind', '', '', '']);
  main.addRow(['Kusum', 'Kusum Govind Joshi', 'Govind', '', '', '']);
  main.addRow(['Arun', 'Arun Govind Joshi', 'Govind', '', '', '']);
  main.addRow(['Suresh', 'Suresh Vinayak Joshi', 'Vinayak', '', 'Deepa', 'Deepa Suresh Joshi']);
  main.addRow(['Mahesh', 'Mahesh Vinayak Joshi', 'Vinayak', '', '', '']);
  main.addRow(['Omkar', 'Omkar Arun Joshi', 'Arun', '', '', '']);
  main.addRow(['Deepa', 'Deepa Arun Joshi', 'Arun', '', 'Suresh', 'Suresh Vinayak Joshi']);
  main.addRow(['Nikhil', 'Nikhil Suresh Joshi', 'Suresh', '', '', '']);
  main.addRow(['Nikhil2', 'Nikhil Suresh Joshi', 'Deepa', '', '', '']);
  main.addRow(['Tejas', 'Tejas Omkar Joshi', 'Omkar', '', '', '']);
  wb.addWorksheet('images').addRow(['person', 'image']);
  wb.addWorksheet('links').addRow(['person', 'link', 'tooltip']);
  const drives = wb.addWorksheet('gdrives');
  drives.addRow(['description', 'link']);
  drives.addRow(['Wedding 1975', 'https://drive.google.com/drive/folders/fictional-1']);
  drives.addRow(['Family trip to Mahabaleshwar', 'https://drive.google.com/drive/folders/fictional-2']);
  drives.addRow(['Old house', 'https://drive.google.com/drive/folders/fictional-3']);
  writeFileSync(path, new Uint8Array(await wb.xlsx.writeBuffer()));
}

/** Children without dates or ranks: only the order of the file tells who is eldest. */
const KIDS = ['Zarina', 'Mohan', 'Usha', 'Bharat', 'Tara', 'Eknath'];
const GEDCOM = [
  '0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8',
  '0 @P@ INDI', '1 NAME Papa /Fictionalkar/', '1 SEX M',
  ...KIDS.flatMap((k, i) => [`0 @K${i}@ INDI`, `1 NAME ${k} /Fictionalkar/`]),
  '0 @F@ FAM', '1 HUSB @P@', ...KIDS.map((_, i) => `1 CHIL @K${i}@`),
  '0 TRLR', '',
].join('\n');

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

async function importFile(page, file, people) {
  await page.getByRole('button', { name: 'Import a family file' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('input[type=file]').setInputFiles(file);
  await dialog.getByRole('button', { name: `Import ${people} people` }).click({ timeout: 20_000 });
  await dialog.getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Find myself in the list' }).click();
  await dialog.waitFor({ state: 'detached' });
}

async function claim(page, given) {
  await page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first().click();
  const panel = page.locator('.panel');
  await panel.getByRole('button', { name: 'This is me' }).click();
  await page.getByText('Done. This is you now.').waitFor({ timeout: 10_000 });
  await panel.getByRole('button', { name: 'This is me' }).waitFor({ state: 'detached', timeout: 10_000 });
  step(`claimed ${given} ("This is me")`);
}

const tab = (page, name) => page.locator('.tabs').getByRole('button', { name }).click();
const closePanel = (page) => page.locator('.panel').getByRole('button', { name: 'Close' }).click();

/** First names drawn, left to right, with their row and whether the card is a greyed repeat. */
const cards = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.pcard[data-pid]')]
      .map((g) => {
        const [, x, y] = /translate\(([-\d.]+),([-\d.]+)\)/.exec(g.getAttribute('transform'));
        return { name: g.getAttribute('aria-label').split(/[ ,]/)[0], x: +x, y: +y, grey: g.classList.contains('card-duplicate') };
      })
      .sort((a, b) => a.y - b.y || a.x - b.x),
  );
const order = async (page, names) => (await cards(page)).filter((c) => names.includes(c.name)).map((c) => c.name);

async function everyone(page) {
  await tab(page, 'Tree');
  await page.locator('.view-picker').getByText('Everyone', { exact: true }).click();
  await page.getByRole('button', { name: 'Fit' }).first().click().catch(() => {});
  await page.waitForTimeout(600);
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-branches-e2e-'));
  const xlsx = join(dir, 'fictional-old-site.xlsx');
  const ged = join(dir, 'fictional.ged');
  await workbook(xlsx);
  writeFileSync(ged, GEDCOM);
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    watch(page);
    await fakeDrive(page);
    await page.goto(BASE + '/');
    await page.waitForURL('**/signin**');
    await signIn(page, OWNER, 'Meera Fictionalkar');

    await newTree(page, 'Fictional Joshi family');
    await importFile(page, xlsx, 11);
    await claim(page, 'Mahesh');
    await closePanel(page);
    await page.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 10_000 });
    await everyone(page);
    await page.getByText('Done. This is you now.').waitFor({ state: 'detached', timeout: 10_000 });
    await page.getByRole('button', { name: 'Got it' }).click();
    await page.screenshot({ path: join(SHOTS, 'branches-1-phone.png') });

    await page.setViewportSize({ width: 1280, height: 800 });
    await everyone(page);
    same('eldest first', await order(page, ['Vinayak', 'Kusum', 'Arun']), ['Vinayak', 'Kusum', 'Arun']);
    const all = await cards(page);
    for (const n of ['Suresh', 'Deepa', 'Nikhil']) same(`${n} drawn in full and greyed`, all.filter((c) => c.name === n).map((c) => c.grey).sort(), [false, true]);
    await page.screenshot({ path: join(SHOTS, 'branches-2-desktop.png') });

    const font = await page.evaluate(async () => {
      await document.fonts.ready;
      return [getComputedStyle(document.querySelector('.card-name, .card-name-big')).fontFamily.split(',')[0], [...document.fonts].some((f) => /Patrick Hand/.test(f.family) && f.status === 'loaded')];
    });
    same('names in handwriting (font, loaded)', font, ['"Patrick Hand"', true]);

    const albums = page.locator('.album-strip a');
    same('albums below the tree', await albums.allTextContents(), ['Family trip to Mahabaleshwar', 'Old house', 'Wedding 1975']);
    same('album link', [await albums.nth(1).getAttribute('href'), await albums.nth(1).getAttribute('target'), await albums.nth(1).getAttribute('rel')], ['https://drive.google.com/drive/folders/fictional-3', '_blank', 'noopener noreferrer']);

    // Pictures of the albums, their large view, and hiding them.
    await page.locator('.album-preview').nth(2).waitFor();
    same('previews', [...new Set(previews.map((p) => p.url.replace(/.*id=/, '')))].sort(), ['fictional-1', 'fictional-2', 'fictional-3']);
    if (previews.some((p) => p.referer !== new URL(BASE).origin + '/')) throw new Error(`the tree's address went to Google: ${JSON.stringify(previews)}`);
    await page.getByRole('button', { name: 'Look inside Old house' }).click();
    const viewer = page.locator('dialog[open]');
    await viewer.locator('iframe').waitFor();
    same('large view opens the album in Drive too', await viewer.getByRole('link', { name: 'Open in Google Drive' }).getAttribute('href'), 'https://drive.google.com/drive/folders/fictional-3');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, 'branches-4-album.png') });
    await viewer.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Hide pictures' }).click();
    same('hidden pictures leave the links', [await page.locator('.album-strip iframe').count(), await albums.count()], [0, 3]);
    await page.getByRole('button', { name: 'Show pictures' }).click();

    // Change siblings order, from a person: everywhere the family is drawn; undo takes it back.
    await page.locator('.pcard[aria-label^="Kusum"]').first().click();
    await page.locator('.panel').getByRole('button', { name: 'Change siblings order' }).click();
    const sort = page.locator('dialog[open]');
    await sort.getByRole('button', { name: /^Move Kusum.* earlier/ }).click();
    same('the button keeps the focus at the top', await page.evaluate(() => document.activeElement.getAttribute('aria-label').replace(/ .* /, ' … ')), 'Move … later');
    await page.screenshot({ path: join(SHOTS, 'branches-5-order.png') });
    await sort.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Order of brothers and sisters saved').waitFor();
    await closePanel(page);
    await page.waitForTimeout(300);
    same('moved', await order(page, ['Vinayak', 'Kusum', 'Arun']), ['Kusum', 'Vinayak', 'Arun']);
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText('Undone').first().waitFor();
    await page.waitForTimeout(300);
    same('order undone', await order(page, ['Vinayak', 'Kusum', 'Arun']), ['Vinayak', 'Kusum', 'Arun']);
    // From the tree menu: families of every generation.
    await page.getByRole('button', { name: 'Tree menu' }).click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Change siblings order' }).click();
    same('generations', await page.locator('dialog[open] .sibling-generation h3').allTextContents(), ['Generation 1', 'Generation 2']);
    await page.screenshot({ path: join(SHOTS, 'branches-6-families.png') });
    await page.locator('dialog[open]').getByRole('button', { name: 'Close' }).click();

    // Editing from the greyed card changes both.
    await page.locator('.pcard.card-duplicate[aria-label^="Deepa"]').click();
    const panel = page.locator('.panel');
    await panel.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await panel.getByLabel('First name').first().fill('Dipali');
    await panel.getByRole('button', { name: 'Save' }).first().click();
    await panel.getByRole('heading', { name: /Dipali/, level: 2 }).waitFor();
    await closePanel(page);
    same('both cards renamed', (await cards(page)).filter((c) => /^(Deepa|Dipali)$/.test(c.name)).map((c) => c.name), ['Dipali', 'Dipali']);

    await page.locator('.pcard[aria-label^="Tejas"]').first().click();
    await page.screenshot({ path: join(SHOTS, 'branches-3-cousins-child.png') });
    const text = await panel.innerText();
    if (!/चुलत भावाचे अपत्य/.test(text)) throw new Error(`cousin's child is not described through the cousin: ${text.slice(0, 400)}`);

    step('a cousin’s child (no sex recorded) is described from the cousin: चुलत भावाचे अपत्य');

    // An import without ranks: the menu puts the children in the file's order; undo takes it back.
    await newTree(page, 'Fictionalkar family');
    await importFile(page, ged, 7);
    await everyone(page);
    const before = await order(page, KIDS);
    const useOrder = async () => {
      await page.getByRole('button', { name: 'Tree menu' }).click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Brothers and sisters in the imported order' }).click();
    };
    await useOrder();
    await page.getByText('now follow the order of the imported file').waitFor();
    same('imported order', await order(page, KIDS), KIDS);
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText('Undone').first().waitFor();
    await page.waitForTimeout(300);
    same('undone', await order(page, KIDS), before);
    await useOrder();
    await page.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 10_000 });
    await useOrder();
    await page.getByText('already in the imported order').waitFor();
    if (await page.locator('.album-strip').count()) throw new Error('a tree without albums shows the album strip');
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
