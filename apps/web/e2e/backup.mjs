#!/usr/bin/env node
/**
 * Backup and restore with photos, editing the family's links, a name before marriage and seeing
 * the tree as someone else, run by hand against a local stack (see e2e/smoke.mjs for how).
 * Fictional people only.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const TREE = `Kulkarni family ${Date.now().toString(36)}`;
const dialogOf = (page) => page.locator('dialog[open]');

const menu = async (page, item) => {
  await page.getByRole('button', { name: 'Tree menu' }).click();
  await dialogOf(page).getByRole('button', { name: item, exact: true }).click();
};
const row = (page, given) => page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first();
const LINK = 'https://drive.google.com/drive/folders/fictional-album-1';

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
  const dir = mkdtempSync(join(tmpdir(), 'ft-backup-e2e-'));
  const browser = await chromium.launch();
  try {
    const a = await browser.newContext({ ...phone, acceptDownloads: true });
    const pa = await a.newPage();
    // Google's preview is not reachable from a test: an empty page in its place.
    await a.route('https://drive.google.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>fictional</p>' }));
    watch(pa, 'owner');
    await pa.goto(BASE + '/signin');
    await signIn(pa, OWNER, 'Suresh Kulkarni');
    await newTree(pa, TREE);
    await pa.getByLabel('First name', { exact: true }).fill('Suresh');
    await pa.getByLabel('Surname', { exact: true }).fill('Kulkarni');
    await pa.getByText('Male', { exact: true }).click();
    await pa.getByRole('button', { name: 'Save' }).click();
    const panel = pa.locator('.panel');

    // ── a wife with her name before marriage ──
    await panel.getByRole('button', { name: /^\+ (Wife|Husband|Spouse)/ }).click();
    await dialogOf(pa).getByLabel('First name', { exact: true }).fill('Meera');
    await dialogOf(pa).getByLabel('Surname before marriage').fill('Joshi');
    await dialogOf(pa).getByLabel('Surname before marriage').scrollIntoViewIfNeeded();
    await shot(pa, '01-maiden');
    await dialogOf(pa).getByRole('button', { name: 'Save' }).click();
    await panel.getByRole('button', { name: 'Close' }).click();
    await pa.getByRole('button', { name: 'People', exact: true }).click();
    await pa.getByLabel(/Search|Find/).first().fill('Joshi');
    await row(pa, 'Meera').click();
    await panel.getByText('Name before marriage').waitFor();
    if (!(await panel.locator('h2').textContent()).includes('Kulkarni')) throw new Error('the tree should show her married name');
    step('name before marriage: on her page, found by it, and the tree shows her present name');

    // ── her photo ──
    const jpeg = await pa.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 800;
      const g = c.getContext('2d');
      g.fillStyle = '#7a3e12';
      g.fillRect(0, 0, 640, 800);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    });
    await panel.locator('input[type=file]').setInputFiles({ name: 'fictional.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
    await panel.locator('.photo-strip li button').click({ timeout: 20_000 });
    await pa.locator('.viewer').getByPlaceholder('Add a caption').fill('At the fictional fair');
    await pa.locator('.viewer').getByRole('button', { name: 'Save caption' }).click();
    await pa.locator('.viewer').getByRole('button', { name: 'Save caption' }).waitFor({ state: 'detached' });
    await pa.locator('.viewer').getByRole('button', { name: 'Close' }).click();
    await panel.getByRole('button', { name: 'Close' }).click();

    // ── links ──
    await menu(pa, 'Family notes & albums');
    await dialogOf(pa).getByRole('button', { name: 'Add a link or note' }).click();
    await dialogOf(pa).getByLabel('Name or note').fill('Wedding');
    await dialogOf(pa).getByLabel('Link (optional)').fill('not a link');
    await dialogOf(pa).getByRole('button', { name: 'Save' }).click();
    await dialogOf(pa).getByText('This does not look like a link').waitFor();
    await dialogOf(pa).getByLabel('Link (optional)').fill(LINK);
    await shot(pa, '02-add-link');
    await dialogOf(pa).getByRole('button', { name: 'Save' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Edit', exact: true }).click();
    await dialogOf(pa).getByLabel('Name or note').fill('Wedding 1998');
    await dialogOf(pa).getByRole('button', { name: 'Save' }).click();
    await dialogOf(pa).getByText('Wedding 1998').waitFor();
    await dialogOf(pa).getByRole('button', { name: 'Remove' }).click();
    await dialogOf(pa).getByText('No family notes yet.').waitFor();
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    await pa.locator('.toast', { hasText: 'Removed' }).getByRole('button', { name: 'Undo' }).click();
    await pa.locator('.album-link', { hasText: 'Wedding 1998' }).waitFor();
    await pa.getByRole('button', { name: 'Edit links' }).click();
    await dialogOf(pa).getByText('Wedding 1998').waitFor();
    await shot(pa, '03-links');
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    step('links: added, a wrong one explained, edited, removed and undone; “Edit links” below the tree');

    // ── as she sees it ──
    await menu(pa, 'See the tree as someone else');
    await shot(pa, '04-view-as-pick');
    await dialogOf(pa).locator('.person-row', { hasText: 'Meera' }).click();
    await pa.getByText(/^You are seeing the tree as Meera/).waitFor();
    await pa.locator('svg.tree-svg').getByText('Suresh', { exact: false }).first().waitFor();
    await shot(pa, '05-view-as');
    await card(pa.locator('svg.tree-svg'), 'Suresh').tap();
    await panel.locator('.kin-term').waitFor();
    const word = await panel.locator('.kin-term').textContent();
    if (!/husband|पती/i.test(word)) throw new Error(`Meera should call Suresh her husband, not “${word}”`);
    await shot(pa, '06-view-as-panel');
    const buttons = (await panel.getByRole('button').allTextContents()).join(' | ');
    if (/Edit|Delete|Correct|Add|Save|\+/.test(buttons) || (await panel.locator('input').count())) throw new Error(`something can be changed: ${buttons}`);
    await panel.getByRole('button', { name: 'Close' }).click();
    await pa.getByRole('button', { name: 'Back to my view' }).click();
    await pa.getByRole('button', { name: 'Tree menu' }).waitFor();
    step(`seen as Meera: Suresh is “${word}”, and nothing can be changed`);

    // ── backup ──
    await menu(pa, 'Save a backup');
    await dialogOf(pa).getByRole('button', { name: 'Prepare the backup' }).click();
    await dialogOf(pa).getByText(/^The backup is ready: 2 people, 1 photos/).waitFor({ timeout: 20_000 });
    await shot(pa, '07-backup');
    const [file] = await Promise.all([pa.waitForEvent('download'), dialogOf(pa).getByRole('link', { name: 'Save the file' }).click()]);
    const zip = join(dir, 'backup.zip');
    await file.saveAs(zip);
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    // Another program must be able to open it.
    const names = execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))', zip], { encoding: 'utf8' });
    if (!/^README\.txt\ntree\.json\nphotos\/Meera[^\n]* [\w-]+\.jpg\n$/.test(names)) throw new Error(`unexpected files: ${names}`);
    step(`backup saved as “${file.suggestedFilename()}”; another program reads it`);

    // ── restore into a new tree ──
    await newTree(pa, `${TREE} again`);
    await pa.getByRole('button', { name: 'Import a family file' }).click();
    await dialogOf(pa).locator('input[type=file]').setInputFiles(zip);
    await dialogOf(pa).getByText('1 photos are in this backup.').waitFor();
    await shot(pa, '08-import');
    await dialogOf(pa).getByRole('button', { name: 'Import 2 people' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Add 1 photos' }).click({ timeout: 20_000 });
    await dialogOf(pa).getByRole('heading', { name: 'Add the photos from the backup' }).waitFor();
    await dialogOf(pa).getByRole('button', { name: 'Add 1 photos' }).click({ timeout: 20_000 });
    await dialogOf(pa).getByText('Finished.').waitFor({ timeout: 30_000 });
    await dialogOf(pa).getByText('1 copied').waitFor();
    await shot(pa, '09-photos-added');
    await dialogOf(pa).locator('.copy-actions').getByRole('button', { name: 'Close' }).click();
    await pa.locator('.album-link', { hasText: 'Wedding 1998' }).waitFor();
    await pa.getByRole('button', { name: 'People', exact: true }).click();
    await row(pa, 'Meera').click();
    await panel.getByText('Name before marriage').waitFor();
    await panel.locator('.photo-strip li button').click();
    await pa.locator('.viewer img.viewer-img:not(.viewer-img-thumb)').waitFor({ timeout: 20_000 });
    if ((await pa.locator('.viewer').getByPlaceholder('Add a caption').inputValue()) !== 'At the fictional fair') throw new Error('the caption is lost');
    await pa.locator('.viewer').getByRole('button', { name: 'Close' }).click();
    await panel.getByRole('button', { name: 'Close' }).click();
    step('restored into a new tree: people, both names, the link, the photo and its caption');

    await menu(pa, 'Add photos from the old site or a backup');
    await dialogOf(pa).locator('input[type=file]').setInputFiles(zip);
    await dialogOf(pa).getByText(/nothing new to copy/).waitFor();
    step('the same backup again: no photo is added twice');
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
