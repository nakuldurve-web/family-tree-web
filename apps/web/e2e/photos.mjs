#!/usr/bin/env node
/**
 * End-to-end test of photos, run by hand against a local stack (not part of `pnpm test`),
 * like e2e/import.mjs, but the API Worker also needs the local-only switch that lets
 * "Copy photos from the old site" fetch from this script's own image server:
 *
 *   # terminal 1: the API Worker with test sign-in and the test image origin
 *   cd apps/server && pnpm dev --port 8787 --var EMAIL_MODE:screen --var REMOTE_MEDIA_TEST_ORIGINS:http://127.0.0.1:8899
 *   # terminal 2: the web app (proxies the API, so everything is same-origin on :5173)
 *   pnpm --filter @ft/web dev
 *   # terminal 3 (TESTER_KEY = SCREEN_CODE_KEY from apps/server/.dev.vars):
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:photos
 *
 * REMOTE_MEDIA_TEST_ORIGINS is honoured only for requests to a loopback host and only for
 * loopback origins (apps/server/src/remote-media.ts testOrigins), and a deploy-config test
 * keeps it out of every environment in wrangler.jsonc: it cannot widen the allowlist of a
 * deployed Worker.
 *
 * Everything is fictional and generated here: JPEGs drawn on a canvas, served from
 * http://127.0.0.1:8899, and a spreadsheet laid out like the old family website's whose
 * photo links point there. Never point it at a real family file or real photo links.
 *
 * It checks: import → "Copy N photos from the old site" (progress, a failure and retry);
 * avatars in the People list, the person panel and on tree cards; "Add photo" (a large
 * generated JPEG, and a HEIC file this browser cannot open → a friendly error); the viewer
 * (arrows, swipe, caption, profile photo, download, delete + undo, who can see it);
 * clickable links in notes and "Family notes & albums"; a second user with the Viewer role
 * sees permitted photos only; and, in another tree, the Tree-menu flow that reads the
 * spreadsheet again, matches its people and copies their photos, then skips them the
 * second time. Phone screenshots (390×844) go to SHOTS.
 *
 * Environment: BASE_URL (default http://localhost:5173), TESTER_KEY, OWNER_EMAIL (default
 * meera@example.com), VIEWER_EMAIL (default asha@example.com), SHOTS (default
 * e2e/screenshots/photos), IMAGE_PORT (default 8899).
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'meera@example.com';
const VIEWER = process.env.VIEWER_EMAIL ?? 'asha@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'photos');
const PORT = Number(process.env.IMAGE_PORT ?? 8899);
const IMG = `http://127.0.0.1:${PORT}`;
mkdirSync(SHOTS, { recursive: true });

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'en-IN', acceptDownloads: true };

const problems = [];
function watch(page, who) {
  page.on('pageerror', (e) => problems.push(`${who} page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${who} console: ${m.text()}`);
  });
  // The browser itself must never fetch the old site's photos: the server does.
  page.on('request', (r) => {
    if (r.url().startsWith(IMG)) problems.push(`${who} fetched an old-site photo directly`);
  });
  page.on('dialog', (d) => void d.accept());
}
const step = (msg) => console.log(`• ${msg}`);
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

// ── generated images and the image server ──

/** JPEG bytes drawn in the browser: a coloured canvas with a big letter. */
async function makeJpegs(browser, specs) {
  const page = await browser.newPage();
  const out = await page.evaluate(async (specs) => {
    const res = {};
    for (const s of specs) {
      const c = document.createElement('canvas');
      c.width = s.w;
      c.height = s.h;
      const g = c.getContext('2d');
      g.fillStyle = s.bg;
      g.fillRect(0, 0, s.w, s.h);
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(s.w / 2, s.h * 0.42, Math.min(s.w, s.h) * 0.22, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = s.fg;
      g.font = `bold ${Math.round(Math.min(s.w, s.h) * 0.3)}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(s.letter, s.w / 2, s.h * 0.44);
      const url = c.toDataURL('image/jpeg', 0.9);
      res[s.name] = url.slice(url.indexOf(',') + 1);
    }
    return res;
  }, specs);
  await page.close();
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
}

function startImageServer(files) {
  const hits = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    hits.push(path);
    const body = files[path];
    if (!body) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': path.endsWith('.html') ? 'text/html' : 'image/jpeg', 'content-length': body.length });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve({ server, hits })));
}

// ── fictional files ──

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
  images.addRow(['Govind', `${IMG}/old/govind-1.jpg`]);
  images.addRow(['Govind', `${IMG}/old/govind-2.jpg`]);
  images.addRow(['Vinayak', `${IMG}/old/vinayak.jpg`]);
  images.addRow(['Shobha', `${IMG}/old/shobha.jpg`]);
  images.addRow(['Suresh', `${IMG}/old/suresh-gone.jpg`]);
  const links = wb.addWorksheet('links');
  links.addRow(['person', 'link', 'tooltip']);
  links.addRow(['Vinayak', 'https://photos.example.com/vinayak-wedding', 'Wedding album']);
  const drives = wb.addWorksheet('gdrives');
  drives.addRow(['description', 'link']);
  drives.addRow(['Family reunion (fictional)', 'https://drive.example.com/reunion']);
  drives.addRow(['Not a link', 'javascript:alert(1)']);
  writeFileSync(path, new Uint8Array(await wb.xlsx.writeBuffer()));
}

/** The same family typed again into another program (other ids, fewer people). */
const GEDCOM = [
  '0 HEAD',
  '1 GEDC',
  '2 VERS 5.5.1',
  '1 CHAR UTF-8',
  '0 @I1@ INDI',
  '1 NAME Govind Hari /Joshi/',
  '1 SEX M',
  '0 @I2@ INDI',
  '1 NAME Gangubai /Joshi/',
  '1 SEX F',
  '0 @I3@ INDI',
  '1 NAME Vinayak Govind /Joshi/',
  '1 SEX M',
  '0 @I4@ INDI',
  '1 NAME Shobha Govind /Joshi/',
  '1 SEX F',
  '0 @F1@ FAM',
  '1 HUSB @I1@',
  '1 WIFE @I2@',
  '1 CHIL @I3@',
  '1 CHIL @I4@',
  '0 TRLR',
  '',
].join('\n');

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

async function importFile(page, file, people) {
  await page.getByRole('button', { name: 'Import a family file' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('input[type=file]').setInputFiles(file);
  await dialog.getByRole('button', { name: `Import ${people} people` }).click();
  await dialog.getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
  return dialog;
}

async function waitCopyFinished(dialog) {
  await dialog.getByText(/^(Finished\.|Stopped\.)/).waitFor({ timeout: 90_000 });
  return (await dialog.locator('.copy-counts li').allTextContents()).map((s) => s.trim());
}

const row = (page, given) => page.locator('.person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first();

async function openPerson(page, given) {
  await page.getByRole('button', { name: 'People', exact: true }).click();
  await row(page, given).click();
  await page.locator('.panel').waitFor();
}

async function closePanel(page) {
  const close = page.locator('.panel').getByRole('button', { name: 'Close' });
  if (await close.count()) await close.click();
}

async function imageLoaded(locator) {
  await locator.waitFor({ timeout: 20_000 });
  await locator.evaluate(
    (img) =>
      img.complete && img.naturalWidth > 0
        ? true
        : new Promise((resolve, reject) => {
            img.addEventListener('load', () => resolve(true), { once: true });
            img.addEventListener('error', () => reject(new Error('image failed')), { once: true });
          }),
  );
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-photos-e2e-'));
  const xlsx = join(dir, 'fictional-old-site.xlsx');
  await legacyWorkbook(xlsx);
  const ged = join(dir, 'fictional-again.ged');
  writeFileSync(ged, GEDCOM);

  const browser = await chromium.launch();
  const jpegs = await makeJpegs(browser, [
    { name: 'govind-1', w: 900, h: 1200, bg: '#7a3e12', fg: '#7a3e12', letter: 'G' },
    { name: 'govind-2', w: 1200, h: 800, bg: '#2a64a8', fg: '#2a64a8', letter: 'G2' },
    { name: 'vinayak', w: 1000, h: 1000, bg: '#1d7a43', fg: '#1d7a43', letter: 'V' },
    { name: 'shobha', w: 800, h: 1000, bg: '#b3365f', fg: '#b3365f', letter: 'S' },
    { name: 'upload', w: 3200, h: 2400, bg: '#6d4fb8', fg: '#6d4fb8', letter: 'U' },
  ]);
  const { server, hits } = await startImageServer({
    '/old/govind-1.jpg': jpegs['govind-1'],
    '/old/govind-2.jpg': jpegs['govind-2'],
    '/old/vinayak.jpg': jpegs.vinayak,
    '/old/shobha.jpg': jpegs.shobha,
  });
  step(`image server on ${IMG} with 4 generated JPEGs (and one missing address)`);

  try {
    const a = await browser.newContext(phone);
    const pa = await a.newPage();
    watch(pa, 'owner');
    await pa.goto(BASE + '/');
    await pa.waitForURL('**/signin**');
    await signIn(pa, OWNER, 'Meera Fictionalkar');
    step('owner signed in');

    // ── import, then copy the old site's photos ──
    await newTree(pa, 'Fictional Joshi photos');
    let dialog = await importFile(pa, xlsx, 8);
    const offer = dialog.getByRole('button', { name: 'Copy 5 photos from the old site' });
    await offer.waitFor();
    step('import done: the dialog offers "Copy 5 photos from the old site"');
    await shot(pa, '01-import-offer');
    await offer.click();
    dialog = pa.locator('dialog[open]');
    await dialog.getByRole('heading', { name: 'Copy photos from the old site' }).waitFor();
    const start = dialog.getByRole('button', { name: 'Copy 5 photos' });
    await start.waitFor();
    await pa.waitForFunction(() => !document.querySelector('dialog[open] button[aria-busy="true"]'), null, { timeout: 20_000 });
    await shot(pa, '02-copy-ready');
    await start.click();
    await dialog.locator('progress.copy-bar').waitFor();
    await shot(pa, '03-copy-progress');
    let counts = await waitCopyFinished(dialog);
    step(`copy finished: ${counts.join(', ')}`);
    if (!counts.includes('4 copied') || !counts.includes('1 failed')) throw new Error(`unexpected copy counts: ${counts.join(', ')}`);
    const failure = dialog.locator('.copy-failures li');
    if ((await failure.count()) !== 1 || !(await failure.textContent()).includes('Suresh')) throw new Error('expected one failure, for Suresh');
    if (!(await failure.textContent()).includes('no longer at its old address')) throw new Error('the failure should say the photo is gone');
    await shot(pa, '04-copy-finished');
    await dialog.getByRole('button', { name: 'Try the failed ones again' }).click();
    counts = await waitCopyFinished(dialog);
    step(`retry of the failed photo: ${counts.join(', ')} (still gone, as expected)`);
    const served = hits.filter((h) => h.startsWith('/old/'));
    step(`image server saw ${served.length} requests (all from the Worker; the browser fetched none)`);
    await dialog.locator('.copy-actions').getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });

    // ── avatars in the People list ──
    await pa.getByRole('button', { name: 'People', exact: true }).click();
    for (const given of ['Govind', 'Vinayak', 'Shobha']) await imageLoaded(row(pa, given).locator('.avatar img'));
    if (await row(pa, 'Mahesh').locator('.avatar img').count()) throw new Error('Mahesh has no photo');
    step('People list: avatars for Govind, Vinayak and Shobha; an initial for the others');
    await shot(pa, '05-people-avatars');

    // ── the photo on every card, however far out the tree is zoomed ──
    await pa.getByRole('button', { name: 'Tree', exact: true }).click();
    await pa.locator('.view-picker').getByText('Everyone', { exact: true }).click();
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      await pa.waitForTimeout(350);
      const detail = await pa.evaluate(() => [...document.querySelectorAll('svg')].map((s) => /detail-(\w+)/.exec(s.getAttribute('class') ?? s.parentElement.className)?.[1]).find(Boolean));
      if (!seen.has(detail)) {
        seen.add(detail);
        for (const given of ['Govind', 'Vinayak', 'Shobha']) await pa.locator(`.pcard[aria-label^="${given}"] .card-avatar image`).first().waitFor({ state: 'attached' });
        const covered = await pa.locator('.card-avatar-ring').evaluateAll((rings) => rings.filter((r) => getComputedStyle(r).fill !== 'none').length);
        if (covered) throw new Error(`${covered} photo(s) are covered by their ring (${detail})`);
        const plain = await pa.locator('.pcard[aria-label^="Mahesh"] .card-avatar').first().count();
        if (detail !== 'box' && !plain) throw new Error(`no initial on Mahesh's card (${detail})`);
        await shot(pa, `05-cards-${detail}`);
      }
      await pa.getByRole('button', { name: 'Zoom out' }).click();
    }
    step(`cards show the photo at: ${[...seen].join(', ')}`);
    await pa.getByRole('button', { name: 'People', exact: true }).click();

    // ── person panel: avatar, strip, notes with links ──
    await row(pa, 'Vinayak').click();
    let panel = pa.locator('.panel');
    await imageLoaded(panel.locator('.panel-avatar img'));
    const link = panel.locator('.notes a.note-link');
    await link.waitFor();
    if ((await link.getAttribute('href')) !== 'https://photos.example.com/vinayak-wedding' || (await link.getAttribute('target')) !== '_blank' || (await link.getAttribute('rel')) !== 'noopener noreferrer') {
      throw new Error('the note link is not a safe new-tab link');
    }
    step('Vinayak’s panel: avatar, one photo, the note’s address is a safe link (new tab, noopener noreferrer)');
    await shot(pa, '06-panel-notes');
    await closePanel(pa);

    await openPerson(pa, 'Govind');
    panel = pa.locator('.panel');
    await imageLoaded(panel.locator('.panel-avatar img'));
    await panel.locator('.photo-strip li').nth(1).waitFor();
    if ((await panel.locator('.photo-strip li').count()) !== 2) throw new Error('Govind should have 2 photos');

    // ── add photos: a large JPEG, and a HEIC this browser cannot open ──
    await panel.locator('input[type=file]').setInputFiles([
      { name: 'fictional-upload.jpg', mimeType: 'image/jpeg', buffer: jpegs.upload },
      { name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(64, 7)]) },
    ]);
    await panel.locator('.upload-list').waitFor();
    await shot(pa, '07-uploading');
    await panel.locator('.photo-strip li').nth(2).waitFor({ timeout: 30_000 });
    const heicError = panel.locator('.upload-failed .upload-error');
    await heicError.waitFor({ timeout: 15_000 });
    if (!(await heicError.textContent()).includes('HEIC')) throw new Error('expected the HEIC explanation');
    step(`Add photo: the 3200×2400 JPEG was added; the HEIC file says: "${(await heicError.textContent()).slice(0, 60)}…"`);
    await shot(pa, '08-upload-heic-error');
    await panel.getByRole('button', { name: 'Dismiss' }).click();
    await panel.locator('.upload-list').waitFor({ state: 'detached' });
    await pa.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 15_000 });

    // ── the viewer ──
    await panel.locator('.photo-strip li button').first().click();
    const viewer = pa.locator('.viewer');
    await viewer.waitFor();
    await imageLoaded(viewer.locator('img.viewer-img:not(.viewer-img-thumb)'));
    const counter = viewer.locator('.viewer-count');
    await counter.filter({ hasText: '1 of 3' }).waitFor();
    await shot(pa, '09-viewer');
    await pa.keyboard.press('ArrowRight');
    await counter.filter({ hasText: '2 of 3' }).waitFor();
    const stage = await viewer.locator('.viewer-stage').boundingBox();
    await pa.mouse.move(stage.x + stage.width * 0.8, stage.y + stage.height / 2);
    await pa.mouse.down();
    await pa.mouse.move(stage.x + stage.width * 0.2, stage.y + stage.height / 2, { steps: 5 });
    await pa.mouse.up();
    await counter.filter({ hasText: '3 of 3' }).waitFor();
    step('viewer: arrow key and swipe move between the 3 photos');
    // The uploaded photo was stored at 2048 px at most.
    await imageLoaded(viewer.locator('img.viewer-img:not(.viewer-img-thumb)'));
    const size = await viewer.locator('img.viewer-img:not(.viewer-img-thumb)').evaluate((img) => [img.naturalWidth, img.naturalHeight]);
    step(`the added photo is stored at ${size[0]}×${size[1]}`);
    if (Math.max(...size) !== 2048) throw new Error('the added photo should be scaled to 2048 px');

    await viewer.getByPlaceholder('Add a caption').fill('At the fictional fair');
    await viewer.getByRole('button', { name: 'Save caption' }).click();
    await viewer.getByRole('button', { name: 'Save caption' }).waitFor({ state: 'detached' });
    await viewer.getByRole('button', { name: 'Use as profile photo' }).click();
    await pa.getByText('Profile photo changed.').waitFor();
    await viewer.getByText('This is the profile photo').waitFor();
    step('viewer: caption saved; "Use as profile photo" made the added photo Govind’s profile photo');
    await shot(pa, '10-viewer-profile');

    const [download] = await Promise.all([pa.waitForEvent('download'), viewer.getByRole('button', { name: 'Download' }).click()]);
    step(`viewer: download offered as "${download.suggestedFilename()}"`);
    await download.cancel().catch(() => {});

    await pa.keyboard.press('ArrowLeft');
    await counter.filter({ hasText: '2 of 3' }).waitFor();
    await viewer.getByRole('button', { name: 'Delete' }).click();
    await pa.getByText('Photo deleted.').waitFor();
    await counter.filter({ hasText: 'of 2' }).waitFor();
    await shot(pa, '11-viewer-deleted');
    await pa.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await counter.filter({ hasText: 'of 3' }).waitFor();
    step('viewer: delete (photos 2 → back to 3 with Undo)');
    await pa.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    const profileThumb = panel.locator('.photo-thumb-profile');
    if ((await profileThumb.count()) !== 1) throw new Error('exactly one photo should be marked as the profile photo');

    // ── avatars on tree cards ──
    await closePanel(pa);
    await pa.getByRole('button', { name: 'Tree', exact: true }).click();
    const svg = pa.locator('svg.tree-svg');
    await svg.waitFor();
    for (let i = 0; i < 6 && !(await pa.locator('svg.tree-svg.detail-full').count()); i++) await pa.getByRole('button', { name: 'Zoom in' }).click();
    await pa.locator('svg.tree-svg.detail-full').waitFor();
    await pa.waitForFunction(() => document.querySelectorAll('.card-avatar image').length >= 1, null, { timeout: 15_000 });
    step(`tree cards at full detail draw ${await pa.locator('.card-avatar').count()} avatar(s) in view`);
    await shot(pa, '12-tree-avatars');

    // ── who can see it: Shobha's photo for admins only ──
    await openPerson(pa, 'Shobha');
    await pa.locator('.panel .photo-strip li button').first().click();
    await viewer.waitFor();
    await viewer.getByLabel('Who can see it').selectOption('admins');
    await pa.getByText('Who can see the photo was changed.').waitFor();
    step('Shobha’s photo: "Who can see it" set to Admins only');
    await shot(pa, '13-viewer-audience');
    await pa.keyboard.press('Escape');
    await closePanel(pa);

    // ── family notes & albums ──
    await pa.getByRole('button', { name: 'Tree menu' }).click();
    dialog = pa.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Family notes & albums' }).click();
    dialog = pa.locator('dialog[open]');
    await dialog.getByRole('heading', { name: 'Family notes & albums' }).waitFor();
    await dialog.locator('a.note-link[href="https://drive.example.com/reunion"]').waitFor();
    if (await dialog.locator('a[href^="javascript"]').count()) throw new Error('a javascript: address became a link');
    await dialog.getByText('javascript:alert(1)', { exact: false }).waitFor();
    step('Family notes & albums: the album address is a link; "javascript:alert(1)" stays plain text');
    await shot(pa, '14-family-notes');
    await dialog.getByRole('button', { name: 'Close' }).first().click();

    // ── a second user with the Viewer role ──
    await pa.getByRole('button', { name: 'Invite', exact: true }).click();
    await pa.getByText('Viewer', { exact: true }).click();
    await pa.getByRole('button', { name: 'Create invite link' }).click();
    const invite = await pa.getByTestId('invite-link').inputValue();
    const b = await browser.newContext(phone);
    const pb = await b.newPage();
    watch(pb, 'viewer');
    await pb.goto(invite);
    await pb.getByRole('link', { name: 'Open the invitation' }).click();
    await pb.getByRole('button', { name: 'Sign in to join' }).click();
    await signIn(pb, VIEWER, 'Asha Fictionalkar');
    await pb.waitForURL('**/join/**');
    await pb.getByRole('button', { name: 'Join the tree' }).click();
    await pb.waitForURL('**/t/**');
    await pb.getByRole('button', { name: 'People', exact: true }).click();
    for (const given of ['Govind', 'Vinayak']) await imageLoaded(row(pb, given).locator('.avatar img'));
    await pb.waitForTimeout(1500);
    if (await row(pb, 'Shobha').locator('.avatar img').count()) throw new Error('the viewer must not see Shobha’s admins-only photo');
    step('viewer: avatars for Govind and Vinayak; none for Shobha (admins only)');
    await shot(pb, '15-viewer-people');
    await row(pb, 'Shobha').click();
    await pb.locator('.panel').waitFor();
    if (await pb.locator('.panel .photos').count()) throw new Error('the viewer sees a photo section for Shobha');
    await pb.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await pb.getByRole('button', { name: 'People', exact: true }).click();
    await row(pb, 'Govind').click();
    await pb.locator('.panel .photo-strip li').nth(2).waitFor();
    if (await pb.locator('.panel').getByText('Add photo').count()) throw new Error('a viewer cannot add photos of others');
    await pb.locator('.panel .photo-strip li button').first().click();
    await imageLoaded(pb.locator('.viewer img.viewer-img:not(.viewer-img-thumb)'));
    if (await pb.locator('.viewer').getByRole('button', { name: 'Delete' }).count()) throw new Error('a viewer cannot delete');
    if (await pb.locator('.viewer').getByLabel('Who can see it').count()) throw new Error('a viewer cannot change who sees it');
    step('viewer: Govind’s 3 photos open in the viewer, without delete, profile or audience controls');
    await shot(pb, '16-viewer-viewer');
    await b.close();

    // ── another tree: Tree menu → copy, with matching ──
    await newTree(pa, 'Fictional Joshi again');
    dialog = await importFile(pa, ged, 4);
    await dialog.getByRole('button', { name: 'Show the tree' }).click();
    await dialog.waitFor({ state: 'detached' });
    await pa.getByRole('button', { name: 'Tree menu' }).click();
    await pa.locator('dialog[open]').getByRole('button', { name: 'Add photos from the old site or a backup' }).click();
    dialog = pa.locator('dialog[open]');
    await dialog.locator('input[type=file]').setInputFiles(xlsx);
    await dialog.getByText('5 photos of 4 people were found in the file.').waitFor({ timeout: 20_000 });
    const matched = (await dialog.locator('.match-matched summary').textContent().catch(() => '')) ?? '';
    const reviewRows = await dialog.locator('.copy-review > ul.match-list > li').count();
    step(`existing tree: ${matched.trim() || 'no confident matches'}; ${reviewRows} to review`);
    await shot(pa, '17-match-review');
    const go = dialog.getByRole('button', { name: /^Copy \d+ photos$/ });
    const label = await go.textContent();
    if (label === 'Copy 0 photos') throw new Error('nobody was matched');
    await go.click();
    const start2 = dialog.getByRole('button', { name: /^Copy \d+ photos$/ });
    await start2.click();
    counts = await waitCopyFinished(dialog);
    step(`existing tree: ${label} → ${counts.join(', ')}`);
    await shot(pa, '18-match-copied');
    await dialog.locator('.copy-actions').getByRole('button', { name: 'Close' }).click();

    // Again: everything already copied is skipped.
    await pa.getByRole('button', { name: 'Tree menu' }).click();
    await pa.locator('dialog[open]').getByRole('button', { name: 'Add photos from the old site or a backup' }).click();
    dialog = pa.locator('dialog[open]');
    await dialog.locator('input[type=file]').setInputFiles(xlsx);
    await dialog.getByRole('button', { name: /^Copy \d+ photos$/ }).click();
    await dialog.getByText(/photos are already in the tree and are skipped|nothing new to copy/).first().waitFor({ timeout: 15_000 });
    step(`second run: ${(await dialog.locator('.muted, .lead').allTextContents()).find((s) => /already|nothing new/.test(s))}`);
    await shot(pa, '19-copy-skips');
    await a.close();
  } catch (err) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of (401|404|410)/.test(p));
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
