#!/usr/bin/env node
/**
 * Members: roles, removing, leaving, handing over, deleting an account and a tree, by hand against a local
 * stack (set up as for e2e/smoke.mjs; same environment variables). Fictional people only.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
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
async function openMembers(page) {
  await page.getByRole('button', { name: 'Tree menu' }).click();
  await dialogOf(page).getByRole('button', { name: 'Members', exact: true }).click();
  await dialogOf(page).getByRole('heading', { name: 'Members' }).waitFor();
}
/** The saved copies of trees on this device (IndexedDB keys "<userId>/<treeId>"). */
const copies = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('ft-sync');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const name = db.objectStoreNames[0];
          const q = db.transaction(name).objectStore(name).getAllKeys();
          q.onsuccess = () => resolve(q.result.length);
        };
      }),
  );
async function until(what, fn) {
  for (let i = 0; i < 50; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`not in 10 s: ${what}`);
}

async function main() {
  const browser = await chromium.launch();
  try {
    const a = await browser.newContext(phone);
    const pa = await a.newPage();
    watch(pa, 'owner');
    await pa.goto(BASE + '/signin');
    await signIn(pa, OWNER, 'Asha Kulkarni');
    // An address used before has trees already: the form is then behind a button.
    await pa.getByRole('heading', { name: 'Your family trees' }).waitFor();
    if (!(await pa.getByLabel('Tree name').count())) await pa.getByRole('button', { name: 'Create a family tree' }).click();
    await pa.getByLabel('Tree name').fill(TREE);
    await pa.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await pa.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
    await pa.locator('.status-open').waitFor({ timeout: 15_000 });
    await pa.getByLabel('First name', { exact: true }).fill('Asha');
    await pa.getByLabel('Surname', { exact: true }).fill('Kulkarni');
    await pa.getByRole('button', { name: 'Save' }).click();
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();

    const invite = async () => {
      await pa.getByRole('button', { name: 'Invite', exact: true }).click();
      const again = pa.getByRole('button', { name: '+ Create invite link' });
      if (await again.count()) await again.click();
      await pa.getByRole('group', { name: 'They can' }).getByText('Viewer', { exact: true }).click();
      await pa.getByRole('button', { name: 'Create invite link' }).click();
      const link = await pa.getByTestId('invite-link').inputValue();
      return `${BASE}/join/${link.split('/').pop()}`;
    };
    const b = await browser.newContext(phone);
    const pb = await b.newPage();
    watch(pb, 'guest');
    await pb.goto(await invite());
    await pb.getByRole('button', { name: 'Sign in to join' }).click();
    await signIn(pb, GUEST, 'Ravi Joshi');
    await pb.getByRole('button', { name: 'Join the tree' }).click();
    const theirs = pb.locator('svg.tree-svg');
    await card(theirs, 'Asha').waitFor({ timeout: 15_000 });
    await openMembers(pb);
    await dialogOf(pb).getByText('Ravi Joshi').waitFor();
    if (await dialogOf(pb).getByRole('button', { name: /^Change/ }).count()) throw new Error('a viewer can manage members');
    await dialogOf(pb).getByRole('button', { name: 'Close' }).click();
    step('a viewer sees who has joined, without buttons to change anything');

    // ── role ──
    await pa.getByRole('button', { name: 'Members (2)' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Change Ravi Joshi' }).waitFor();
    await shot(pa, '01-members');
    await pa.getByRole('button', { name: 'Change Ravi Joshi' }).click();
    await dialogOf(pa).getByText('Editor', { exact: true }).click();
    await shot(pa, '02-change');
    await dialogOf(pa).getByRole('button', { name: 'Save' }).click();
    await pa.getByText('Ravi Joshi is now: Editor').waitFor();
    await dialogOf(pa).getByText(/^Editor ·/).waitFor();
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    await card(theirs, 'Asha').tap();
    await pb.locator('.panel').getByRole('button', { name: 'Edit', exact: true }).waitFor({ timeout: 10_000 });
    await pb.locator('.panel').getByRole('button', { name: 'Close' }).click();
    step('viewer → editor: their app offers Edit at once');

    // ── remove, undo, remove ──
    const remove = async () => {
      await openMembers(pa);
      await pa.getByRole('button', { name: 'Change Ravi Joshi' }).click();
      await dialogOf(pa).getByRole('button', { name: 'Remove from this tree' }).click();
      await dialogOf(pa).getByRole('heading', { name: 'Remove Ravi Joshi?' }).waitFor();
      await shot(pa, '03-remove');
      await dialogOf(pa).getByRole('button', { name: 'Remove from this tree' }).click();
      await dialogOf(pa).getByText('Ravi Joshi').waitFor({ state: 'detached' });
      await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    };
    if ((await copies(pb)) !== 1) throw new Error('expected a saved copy');
    await remove();
    await pb.getByText('you are not a member of it').waitFor({ timeout: 10_000 });
    await until('the saved copy is deleted', async () => (await copies(pb)) === 0);
    await shot(pb, '04-removed');
    await pa.locator('.toast', { hasText: 'was removed' }).getByRole('button', { name: 'Undo' }).click();
    await pa.getByText('Undone').waitFor();
    await until('the guest is back after Undo', async () => {
      await pb.reload();
      return card(theirs, 'Asha').waitFor({ timeout: 2500 }).then(() => true, () => false);
    });
    step('removed: their app closes the tree and deletes its copy; Undo lets them back in');

    // Removed while their app is closed: the copy goes at the next visit.
    const url = pb.url();
    await until('a saved copy again', async () => (await copies(pb)) === 1);
    await pb.goto(BASE + '/help');
    await remove();
    await pb.goto(url);
    await pb.getByText('you are not a member of it').waitFor({ timeout: 30_000 });
    await until('the saved copy is deleted at the next visit', async () => (await copies(pb)) === 0);
    await pb.goto(BASE + '/');
    await pb.getByRole('heading', { name: 'Create a family tree' }).waitFor();
    step('removed while away: refused, and the copy deleted, at the next visit');

    // ── back by a new invitation; leaves by themselves ──
    const rejoin = async () => {
      await pb.goto(await invite());
      await pb.getByRole('button', { name: 'Join the tree' }).click();
      await card(theirs, 'Asha').waitFor({ timeout: 15_000 });
    };
    await rejoin();
    await pb.getByRole('button', { name: 'Tree menu' }).click();
    await dialogOf(pb).getByRole('button', { name: 'Leave this tree' }).click();
    await dialogOf(pb).getByRole('heading', { name: `Leave “${TREE}”?` }).waitFor();
    await shot(pb, '08-leave');
    await dialogOf(pb).getByRole('button', { name: 'Leave this tree' }).click();
    await pb.getByText(`You left “${TREE}”`).waitFor();
    await pb.getByRole('heading', { name: 'Your family trees' }).waitFor();
    if (await pb.locator('.tree-card').count()) throw new Error('the tree is still listed after leaving');
    if ((await copies(pb)) !== 0) throw new Error('a copy is left after leaving');
    step('left: back on the home screen, the tree not listed, its copy deleted');
    await rejoin();

    // ── the owner ──
    await pa.getByRole('button', { name: 'Account', exact: true }).click();
    await dialogOf(pa).getByRole('button', { name: 'Delete my account' }).click();
    await dialogOf(pa).getByText(new RegExp(`You are the owner of .*“${TREE}”`)).waitFor();
    if (await dialogOf(pa).getByRole('button', { name: 'Delete my account for ever' }).count()) throw new Error('an owner can delete their account');
    await shot(pa, '05-owner-delete');
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    await openMembers(pa);
    await pa.getByRole('button', { name: 'Change Ravi Joshi' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Make them the owner' }).click();
    await shot(pa, '06-hand-over');
    await dialogOf(pa).getByRole('button', { name: 'Make them the owner' }).click();
    await pa.getByText('Ravi Joshi is now the owner').waitFor();
    if (await dialogOf(pa).getByRole('button', { name: 'Change Ravi Joshi' }).count()) throw new Error('the new owner can still be changed');
    await dialogOf(pa).getByRole('button', { name: 'Close' }).click();
    await openMembers(pb);
    await dialogOf(pb).getByRole('button', { name: 'Change Asha Kulkarni' }).waitFor({ timeout: 10_000 });
    await dialogOf(pb).getByRole('button', { name: 'Close' }).click();
    step('handed over: the new owner manages the old one, not the other way round');

    // ── delete account ──
    await pa.getByRole('button', { name: 'Account', exact: true }).click();
    await dialogOf(pa).getByRole('button', { name: 'Delete my account' }).click();
    await dialogOf(pa).getByRole('button', { name: 'Delete my account for ever' }).waitFor({ timeout: 10_000 });
    await shot(pa, '07-delete');
    await dialogOf(pa).getByRole('button', { name: 'Delete my account for ever' }).click();
    await pa.waitForURL('**/signin**');
    if ((await copies(pa)) !== 0) throw new Error('a copy is left after deleting the account');
    await openMembers(pb);
    await dialogOf(pb).getByText('Asha Kulkarni').waitFor({ state: 'detached', timeout: 10_000 });
    await dialogOf(pb).getByRole('button', { name: 'Close' }).click();
    await card(theirs, 'Asha').waitFor();
    step('account deleted: signed out, no longer a member, still in the family tree');

    // ── delete the tree ──
    await pb.getByRole('button', { name: 'Tree menu' }).click();
    await shot(pb, '09-menu');
    await dialogOf(pb).getByRole('button', { name: 'Delete this tree' }).click();
    const [file] = await Promise.all([pb.waitForEvent('download'), dialogOf(pb).getByRole('link', { name: 'Download the family details first' }).click()]);
    const saved = JSON.parse(readFileSync(await file.path(), 'utf8'));
    if (!JSON.stringify(saved).includes('Asha')) throw new Error('the download holds no family');
    const forEver = dialogOf(pb).getByRole('button', { name: 'Delete for ever' });
    if (await forEver.isEnabled()) throw new Error('deletable without typing the name');
    await dialogOf(pb).getByLabel(/^To delete it, type/).fill('Kulkarni');
    if (await forEver.isEnabled()) throw new Error('deletable with another name');
    await dialogOf(pb).getByLabel(/^To delete it, type/).fill(TREE.toLowerCase());
    await shot(pb, '10-delete-tree');
    await forEver.click();
    await pb.getByText(`“${TREE}” was deleted`).waitFor();
    if (await pb.locator('.tree-card').count()) throw new Error('the tree is still listed after deleting it');
    if ((await copies(pb)) !== 0) throw new Error('a copy is left after deleting the tree');
    step('tree deleted: only after typing its name, with a download offered first');
  } finally {
    await browser.close();
  }
  // 404: a removed member asking for the tree, as it should be.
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
