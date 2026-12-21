#!/usr/bin/env node
/**
 * End-to-end test of the tree explorer, run by hand against a local stack (not part of
 * `pnpm test`), the same way as e2e/import.mjs:
 *
 *   # terminal 1: the API Worker with test sign-in (testers and key from .dev.vars)
 *   cd apps/server && pnpm dev --port 8787 --var EMAIL_MODE:screen
 *   # terminal 2: the web app (proxies the API, so everything is same-origin on :5173)
 *   pnpm --filter @ft/web dev
 *   # terminal 3 (TESTER_KEY = SCREEN_CODE_KEY from apps/server/.dev.vars):
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:explorer
 *
 * It writes a generated, fictional GEDCOM file (about 200 people over 7 generations, two
 * unrelated founder families, people who married in, some with their own parents and
 * siblings), imports it into a fresh tree and exercises the explorer on a phone-sized
 * screen: Everyone + fit, zoom buttons, Ctrl+wheel and a two-finger pinch, find-in-tree,
 * "This is me", My family / My branch / Father's side / Mother's side, collapse and
 * expand chips, Expand all, an in-law's family, the "not shown" list, re-rooting, the
 * Ancestors and Descendants views, and that the choice survives a reload. Screenshots
 * (390×844 and one 1280×800) go to SHOTS. Never point it at a real family file.
 *
 * Environment: BASE_URL (default http://localhost:5173), TESTER_KEY, OWNER_EMAIL (an
 * allowlisted address, default meera@example.com), SHOTS (default e2e/screenshots/explorer),
 * SESSION (optional file to keep the signed-in session in, so reruns need no new sign-in).
 * Sign-in starts are rate limited (5 an hour per address): reset the local state
 * (rm -rf apps/server/.wrangler/state && pnpm db:migrate:local) if needed.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'meera@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'explorer');
const SESSION = process.env.SESSION;
mkdirSync(SHOTS, { recursive: true });

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'en-IN' };
const desktop = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'en-IN' };

const problems = [];
function watch(page) {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
}
const step = (msg) => console.log(`• ${msg}`);
function check(cond, msg) {
  if (!cond) throw new Error(`check failed: ${msg}`);
}

// ── a fictional family ──

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const MALE = ['Govind', 'Vinayak', 'Raghu', 'Sadashiv', 'Anil', 'Kiran', 'Rohan', 'Madhav', 'Keshav', 'Hari', 'Vishnu', 'Narayan', 'Dinkar', 'Prakash', 'Sunil', 'Ajay', 'Vijay', 'Sanjay', 'Mohan', 'Gopal', 'Shankar', 'Ramesh', 'Suresh', 'Mahesh', 'Ganesh', 'Uday', 'Nikhil', 'Amit', 'Rahul', 'Tushar', 'Sameer', 'Parag', 'Ninad', 'Omkar', 'Chinmay', 'Yash', 'Aditya', 'Varun', 'Neel', 'Arjun'];
const FEMALE = ['Ganga', 'Kamala', 'Yamuna', 'Sarita', 'Meena', 'Leela', 'Isha', 'Asha', 'Usha', 'Sudha', 'Shobha', 'Kusum', 'Malati', 'Vimal', 'Sunanda', 'Lata', 'Neha', 'Priya', 'Pooja', 'Swati', 'Rupali', 'Manisha', 'Anjali', 'Smita', 'Vaishali', 'Rekha', 'Sangita', 'Madhuri', 'Kavita', 'Sneha', 'Gauri', 'Mrunal', 'Ketaki', 'Sayali', 'Tanvi', 'Riya', 'Aarya', 'Mira', 'Diya', 'Anika'];
const IN_LAW_SURNAMES = ['Kathekar', 'Kalpanik', 'Swapnil', 'Kalpitkar', 'Mayavi', 'Chitrakar', 'Kavyekar', 'Gostikar'];

/**
 * About 200 fictional people. Family 1 (Fictionalkar) has 7 generations and holds the
 * test's own line: Govind → Vinayak → Raghu → Sadashiv → Anil + Meena (whose
 * parents and brother Sunil are recorded) → Kiran ("me") + Asha → Rohan, Isha. Family 2
 * (Imaginary) is not related to family 1 at all.
 */
function fictionalGedcom() {
  const rand = rng(23);
  const people = [];
  const fams = [];
  const used = new Map();
  const unique = (name) => {
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return n === 1 ? name : `${name}${'abcdefghijklmnopqrstuvwxyz'[n - 2] ?? n}`;
  };
  // Names of the test's own line are never given to anyone else.
  const RESERVED = new Set(['Govind', 'Ganga', 'Vinayak', 'Madhav', 'Kamala', 'Raghu', 'Keshav', 'Sarita', 'Sadashiv', 'Hari', 'Shobha', 'Anil', 'Prakash', 'Meena', 'Sunil', 'Kiran', 'Leela', 'Asha', 'Rohan', 'Isha', 'Dinkar', 'Usha', 'Gopal', 'Sudha', 'Mohan']);
  const pick = (list) => {
    const free = list.filter((x) => !RESERVED.has(x));
    return free[Math.floor(rand() * free.length)];
  };
  const person = (given, surname, sex, year) => {
    const id = `I${people.length + 1}`;
    people.push({ id, given: unique(given), surname, sex, year });
    return id;
  };
  const fam = (husb, wife, kids) => {
    const id = `F${fams.length + 1}`;
    fams.push({ id, husb, wife, kids });
    return id;
  };
  const sexOf = (id) => people.find((p) => p.id === id).sex;
  const yearOf = (id) => people.find((p) => p.id === id).year;
  /** Someone marrying into the family; sometimes with their own parents and a sibling. */
  const marryIn = (lineId, forceParents = false, name) => {
    const sex = sexOf(lineId) === 'M' ? 'F' : 'M';
    const surname = pick(IN_LAW_SURNAMES);
    const year = yearOf(lineId) + Math.floor(rand() * 6) - 2;
    const spouse = person(name ?? pick(sex === 'M' ? MALE : FEMALE), surname, sex, year);
    if (forceParents || rand() < 0.25) {
      const f = person(pick(MALE), surname, 'M', year - 28);
      const m = person(pick(FEMALE), surname, 'F', year - 25);
      const sib = person(forceParents ? 'Sunil' : pick(MALE), surname, 'M', year + 3);
      fam(f, m, [spouse, sib]);
    }
    return spouse;
  };
  const grow = (lineId, gen, surname, maxGen) => {
    if (gen >= maxGen) return;
    if (rand() < 0.12) return;
    const spouse = marryIn(lineId);
    const n = gen < 2 ? 2 + Math.floor(rand() * 2) : Math.floor(rand() * 3.6);
    const kids = [];
    for (let i = 0; i < n; i++) {
      const sex = rand() < 0.5 ? 'M' : 'F';
      kids.push(person(pick(sex === 'M' ? MALE : FEMALE), surname, sex, yearOf(lineId) + 24 + i * 2));
    }
    const [h, w] = sexOf(lineId) === 'M' ? [lineId, spouse] : [spouse, lineId];
    fam(h, w, kids);
    // Sons carry the family on in this fictional data; daughters' children are drawn too.
    for (const k of kids) grow(k, gen + 1, surname, sexOf(k) === 'M' ? maxGen : Math.min(maxGen, gen + 2));
  };

  // Family 1, with the test's own line.
  const govind = person('Govind', 'Fictionalkar', 'M', 1850);
  const ganga = person('Ganga', 'Fictionalkar', 'F', 1855);
  const vinayak = person('Vinayak', 'Fictionalkar', 'M', 1876);
  const g1Others = [person('Madhav', 'Fictionalkar', 'M', 1879), person('Kamala', 'Fictionalkar', 'F', 1882)];
  fam(govind, ganga, [vinayak, ...g1Others]);
  for (const k of g1Others) grow(k, 1, 'Fictionalkar', 6);
  const yamuna = marryIn(vinayak);
  const raghu = person('Raghu', 'Fictionalkar', 'M', 1902);
  const g2Others = [person('Keshav', 'Fictionalkar', 'M', 1905), person('Sarita', 'Fictionalkar', 'F', 1908)];
  fam(vinayak, yamuna, [raghu, ...g2Others]);
  for (const k of g2Others) grow(k, 2, 'Fictionalkar', 6);
  const kusum = marryIn(raghu);
  const sadashiv = person('Sadashiv', 'Fictionalkar', 'M', 1928);
  const g3Others = [person('Hari', 'Fictionalkar', 'M', 1931), person('Shobha', 'Fictionalkar', 'F', 1934)];
  fam(raghu, kusum, [sadashiv, ...g3Others]);
  for (const k of g3Others) grow(k, 3, 'Fictionalkar', 7);
  const malati = marryIn(sadashiv);
  const anil = person('Anil', 'Fictionalkar', 'M', 1952);
  const g4Others = [person('Prakash', 'Fictionalkar', 'M', 1955)];
  fam(sadashiv, malati, [anil, ...g4Others]);
  for (const k of g4Others) grow(k, 4, 'Fictionalkar', 7);
  const meena = marryIn(anil, true, 'Meena');
  const kiran = person('Kiran', 'Fictionalkar', 'M', 1980);
  const leela = person('Leela', 'Fictionalkar', 'F', 1977);
  fam(anil, meena, [leela, kiran]);
  grow(leela, 5, 'Fictionalkar', 7);
  const asha = marryIn(kiran, false, 'Asha');
  fam(kiran, asha, [person('Rohan', 'Fictionalkar', 'M', 2008), person('Isha', 'Fictionalkar', 'F', 2011)]);

  // Family 2: unrelated.
  const dinkar = person('Dinkar', 'Imaginary', 'M', 1880);
  const usha = person('Usha', 'Imaginary', 'F', 1884);
  const kids2 = [person('Gopal', 'Imaginary', 'M', 1905), person('Sudha', 'Imaginary', 'F', 1907), person('Mohan', 'Imaginary', 'M', 1910)];
  fam(dinkar, usha, kids2);
  for (const k of kids2) grow(k, 1, 'Imaginary', 6);

  const lines = ['0 HEAD', '1 SOUR FictionalTreeMaker', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8'];
  for (const p of people) {
    lines.push(`0 @${p.id}@ INDI`, `1 NAME ${p.given} /${p.surname}/`, `1 SEX ${p.sex}`, '1 BIRT', `2 DATE ${p.year}`);
  }
  for (const f of fams) {
    lines.push(`0 @${f.id}@ FAM`);
    if (f.husb) lines.push(`1 HUSB @${f.husb}@`);
    if (f.wife) lines.push(`1 WIFE @${f.wife}@`);
    for (const k of f.kids) lines.push(`1 CHIL @${k}@`);
  }
  lines.push('0 TRLR', '');
  const gens = new Map();
  const parentsOf = new Map();
  for (const f of fams) for (const k of f.kids) parentsOf.set(k, [f.husb, f.wife].filter(Boolean));
  const depth = (id) => {
    if (gens.has(id)) return gens.get(id);
    const ps = parentsOf.get(id) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map(depth)) : 1;
    gens.set(id, d);
    return d;
  };
  const maxGen = Math.max(...people.map((p) => depth(p.id)));
  return { text: lines.join('\n'), count: people.length, generations: maxGen, names: Object.fromEntries(people.map((p) => [p.id, `${p.given} ${p.surname}`])) };
}

if (process.argv.includes('--print')) {
  const g = fictionalGedcom();
  console.log(`${g.count} people, ${g.generations} generations`);
  process.exit(0);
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
  await page.getByLabel('Kinship terms in').selectOption('india/en-IN');
  await page.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
  await page.waitForURL('**/t/**');
  await page.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
  await page.locator('.status-open').waitFor({ timeout: 15_000 });
}

const shot = async (page, name) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const explorer = (page) => page.locator('.explorer');
const drawn = async (page) => Number(await explorer(page).getAttribute('data-drawn'));
const zoomOf = async (page) => Number(await page.locator('svg.tree-svg').getAttribute('data-zoom'));
const settle = (page) => page.waitForTimeout(500);

async function pickView(page, label) {
  await page.getByRole('radiogroup', { name: 'What to show' }).getByText(label, { exact: true }).click();
  await settle(page);
}

async function find(page, text, given) {
  const box = page.getByPlaceholder('Find someone in the tree');
  await box.fill(text);
  const option = page.locator('.find-list .person-row', { has: page.locator('.person-row-name', { hasText: new RegExp(`^${given}\\b`) }) }).first();
  await option.waitFor({ timeout: 5_000 });
  await option.click();
  await page.locator('.card-flash').first().waitFor({ timeout: 5_000 });
  await settle(page);
}

/** The card of a drawn person, by first name (cards must show names: zoom in first). */
const card = (page, given) => page.locator('svg.tree-svg [data-pid]').filter({ has: page.locator('text', { hasText: new RegExp(`^${given}\\b`) }) }).first();

async function inViewport(page, locator) {
  const b = await locator.boundingBox();
  const vp = page.viewportSize();
  return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width && b.y + b.height <= vp.height;
}

async function options(page, button) {
  await page.getByRole('button', { name: 'Options' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('heading', { name: 'Tree options' }).waitFor();
  if (button === 'shot') return dialog;
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await settle(page);
}

async function pinch(page, cdp, cx, cy, from, to) {
  const pts = (d) => [
    { x: cx - d, y: cy, id: 1 },
    { x: cx + d, y: cy, id: 2 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + ((to - from) * i) / 8) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function drag(page, cdp, x0, y0, dx, dy) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (dx * i) / 8, y: y0 + (dy * i) / 8, id: 1 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const transformOf = (page) => page.locator('svg.tree-svg > g').getAttribute('transform');

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ft-explorer-e2e-'));
  const ged = fictionalGedcom();
  const file = join(dir, 'fictional-big-family.ged');
  writeFileSync(file, ged.text);
  step(`fictional GEDCOM: ${ged.count} people over ${ged.generations} generations`);
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ ...phone, ...(SESSION && existsSync(SESSION) ? { storageState: SESSION } : {}) });
    const page = await ctx.newPage();
    watch(page);
    const cdp = await ctx.newCDPSession(page);
    await page.goto(BASE + '/');
    const where = await Promise.race([
      page.waitForURL('**/signin**', { timeout: 15_000 }).then(() => 'signin'),
      page.getByRole('heading', { name: 'Your family trees' }).waitFor({ timeout: 15_000 }).then(() => 'home'),
    ]);
    if (where === 'signin') {
      await signIn(page, OWNER, 'Meera Fictionalkar');
      if (SESSION) await ctx.storageState({ path: SESSION });
      step('signed in');
    } else step('signed in (kept session)');

    await newTree(page, 'Fictionalkar explorer test');
    await page.getByRole('button', { name: 'Import a family file' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('input[type=file]').setInputFiles(file);
    await dialog.getByRole('button', { name: `Import ${ged.count} people` }).click();
    await dialog.getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Show the tree' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('svg.tree-svg').waitFor({ timeout: 15_000 });
    await settle(page);
    step(`imported ${ged.count} people`);

    // ── Everyone, fitted ──
    check((await explorer(page).getAttribute('data-view')) === 'everyone', 'a big imported tree opens on Everyone');
    const summary = (await page.locator('.view-bar').textContent())?.trim();
    step(`Everyone: "${summary}", ${await drawn(page)} drawn, zoom ${(await zoomOf(page)).toFixed(3)}`);
    check(/in 2 family trees/.test(summary ?? ''), 'two founder trees');
    await shot(page, '01-everyone-fit');
    await page.getByRole('button', { name: 'Got it' }).click();

    // ── zoom buttons, Ctrl+wheel, pinch, drag ──
    const z0 = await zoomOf(page);
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await settle(page);
    const z1 = await zoomOf(page);
    check(z1 > z0 * 3, `zoom in buttons (${z0} → ${z1})`);
    await shot(page, '02-everyone-zoomed-names');
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await settle(page);
    check((await zoomOf(page)) < z1, 'zoom out button');
    const box = await page.locator('svg.tree-svg').boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const zBeforePinch = await zoomOf(page);
    await pinch(page, cdp, cx, cy, 40, 120);
    await settle(page);
    const zAfterPinch = await zoomOf(page);
    check(zAfterPinch > zBeforePinch * 2, `pinch zooms in (${zBeforePinch} → ${zAfterPinch})`);
    step(`zoom: buttons ${z0.toFixed(3)} → ${z1.toFixed(3)}, pinch ${zBeforePinch.toFixed(3)} → ${zAfterPinch.toFixed(3)}`);
    await page.mouse.move(cx, cy);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 300);
    await page.keyboard.up('Control');
    await settle(page);
    const zWheel = await zoomOf(page);
    check(zWheel < zAfterPinch, `ctrl+wheel zooms out (${zAfterPinch} → ${zWheel})`);
    const t0 = await transformOf(page);
    await drag(page, cdp, cx, cy, -120, 60);
    await settle(page);
    check((await transformOf(page)) !== t0, 'one-finger drag pans');
    step(`ctrl+wheel → ${zWheel.toFixed(3)}; drag pans`);
    await page.getByRole('button', { name: 'Fit whole tree' }).click();
    await settle(page);

    // ── find in tree, then "This is me" ──
    await find(page, 'kiran fictionalkar', 'Kiran');
    const kiranCard = card(page, 'Kiran');
    check(await inViewport(page, kiranCard), 'find centres Kiran on screen');
    await shot(page, '03-find-kiran');
    step('find in tree: Kiran centred and highlighted');
    await kiranCard.click();
    const panel = page.locator('.panel');
    await panel.getByRole('button', { name: 'This is me' }).click();
    await page.getByText('Done. This is you now.').waitFor({ timeout: 10_000 });
    await panel.getByRole('button', { name: 'Close' }).click();
    step('claimed Kiran ("This is me")');

    // ── my part of the tree ──
    await pickView(page, 'My family');
    await page.waitForFunction(() => document.querySelectorAll('.card-line').length > 3);
    check((await page.locator('text.card-you').count()) >= 1, 'my card says You');
    step(`My family: ${await drawn(page)} drawn, ${await page.locator('.card-line').count()} cards on my line`);
    await shot(page, '04-my-family');
    await page.locator('.view-bar').getByText('My line only').click();
    await settle(page);
    const lineOnly = await drawn(page);
    step(`My line only: ${lineOnly} drawn`);
    await shot(page, '05-my-line-only');
    await page.locator('.view-bar').getByText('Whole family').click();

    await pickView(page, 'My branch');
    const branchAll = await drawn(page);
    step(`My branch (grandparents, both sides): ${branchAll} drawn`);
    await shot(page, '06-my-branch');
    await page.locator('.view-bar').getByText('Father’s side').click();
    await settle(page);
    const fatherSide = await drawn(page);
    await page.getByPlaceholder('Find someone in the tree').fill('sunil');
    await page.locator('.find-list').waitFor();
    await page.getByPlaceholder('Find someone in the tree').fill('');
    step(`Father’s side: ${fatherSide} drawn`);
    await shot(page, '07-fathers-side');
    await page.locator('.view-bar').getByText('Mother’s side').click();
    await settle(page);
    const motherSide = await drawn(page);
    step(`Mother’s side: ${motherSide} drawn`);
    check(motherSide < fatherSide && fatherSide <= branchAll, 'sides are parts of the branch');
    await shot(page, '08-mothers-side');
    await page.locator('.view-bar').getByLabel('Start from').selectOption('3');
    await settle(page);
    step(`Mother's side from great-grandparents: ${await drawn(page)} drawn`);
    await page.locator('.view-bar').getByText('Both sides').click();

    // ── collapse, a chip, expand all ──
    await pickView(page, 'Everyone');
    const all = await drawn(page);
    await options(page, 'Collapse');
    const compact = await drawn(page);
    check(compact < all, `collapse (${all} → ${compact})`);
    await shot(page, '09a-collapsed-fit');
    // Raghu is two generations below the founder: his branch is closed.
    await find(page, 'raghu', 'Raghu');
    const chip = page.locator('.chip-expand.chip-down[aria-label*="Raghu"]');
    await chip.waitFor();
    await shot(page, '09-collapsed-with-chips');
    const chipLabel = await chip.getAttribute('aria-label');
    await chip.click();
    await settle(page);
    const opened = await drawn(page);
    check(opened > compact, `a chip opens a branch (${compact} → ${opened})`);
    step(`collapse: ${all} → ${compact}; chip "${chipLabel}" → ${opened}`);
    await shot(page, '10-branch-opened');
    await options(page, 'Expand all');
    const expanded = await drawn(page);
    check(expanded >= all, `expand all (${expanded})`);
    step(`expand all: ${expanded} drawn`);

    // ── an in-law's family, and the "not shown" list ──
    const notShown = page.locator('.not-shown');
    const before = await notShown.textContent();
    await find(page, 'meena', 'Meena');
    const up = page.locator('.chip-expand.chip-up[aria-label*="Meena"]');
    await up.waitFor();
    await shot(page, '11-in-law-chip');
    await up.click();
    await settle(page);
    await find(page, 'sunil', 'Sunil');
    check(await inViewport(page, card(page, 'Sunil')), 'Meena’s brother is drawn after opening her parents’ family');
    await shot(page, '12-in-law-family');
    const after = await notShown.textContent();
    step(`in-law family opened; note "${before?.trim()}" → "${after?.trim()}"`);
    await notShown.click();
    const list = page.locator('dialog[open]');
    await list.getByRole('heading', { name: 'Not in this view' }).waitFor();
    await shot(page, '13-not-shown-list');
    const firstName = (await list.locator('.person-row-name').first().textContent())?.trim();
    await list.locator('.person-row').first().click();
    await page.locator('.card-flash').first().waitFor({ timeout: 5_000 });
    step(`not-shown list: added the family of ${firstName}`);
    await settle(page);

    // ── re-root ──
    await find(page, 'raghu', 'Raghu');
    await card(page, 'Raghu').click();
    await page.locator('.panel').getByRole('button', { name: /^Start the tree from Raghu/ }).click();
    await page.locator('.root-chip').waitFor();
    const rooted = await drawn(page);
    check(rooted < expanded, 're-rooted Everyone is smaller');
    step(`re-rooted on Raghu: "${(await page.locator('.root-chip').textContent())?.trim()}", ${rooted} drawn`);
    await shot(page, '14-rooted-raghu');
    await page.getByRole('button', { name: 'Back to the usual start' }).click();
    await settle(page);

    await pickView(page, 'Ancestors');
    await shot(page, '15-ancestors');
    await pickView(page, 'Descendants');
    await shot(page, '16-descendants');
    const dlg = await options(page, 'shot');
    await shot(page, '17-options-sheet');
    await dlg.getByRole('button', { name: 'Close' }).click();

    // ── remembered after a reload ──
    await pickView(page, 'My branch');
    await page.reload();
    await page.locator('.explorer').waitFor({ timeout: 15_000 });
    check((await explorer(page).getAttribute('data-view')) === 'branch', 'the chosen view is remembered');
    step('reload: My branch is still chosen');

    // ── desktop ──
    const state = await ctx.storageState();
    const dctx = await browser.newContext({ ...desktop, storageState: state });
    const dpage = await dctx.newPage();
    watch(dpage);
    await dpage.goto(page.url().replace(/\/p\/[^/]+$/, ''));
    await dpage.locator('.explorer').waitFor({ timeout: 15_000 });
    await pickView(dpage, 'Everyone');
    await dpage.getByRole('button', { name: 'Fit whole tree' }).click();
    await shot(dpage, '18-desktop-everyone');
    await dpage.mouse.move(640, 500);
    await dpage.mouse.wheel(0, 200);
    await settle(dpage);
    step('desktop: Everyone fitted; plain wheel pans');
    await dctx.close();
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
