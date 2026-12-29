#!/usr/bin/env node
/**
 * Joining, help, messages to the admin and name editing, by hand against a local stack
 * (set up as for e2e/smoke.mjs; same environment variables). Fictional people only.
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
    const a = await browser.newContext(phone);
    const pa = await a.newPage();
    watch(pa, 'owner');
    await pa.goto(BASE + '/signin');
    await signIn(pa, OWNER, 'Asha Kulkarni');
    await pa.getByLabel('Tree name').fill('Kulkarni family');
    await pa.getByLabel('Kinship terms in').selectOption('india/mr');
    await pa.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await pa.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
    await pa.locator('.status-open').waitFor({ timeout: 15_000 });
    await pa.getByLabel('First name', { exact: true }).fill('Asha');
    await pa.getByLabel('Surname', { exact: true }).fill('Kulkarni');
    await pa.getByText('Female', { exact: true }).click();
    await pa.getByRole('button', { name: 'Save' }).click();
    await addRelative(pa, 'Father', 'Ravi');

    // ── names: the wrong surname, a nickname and another name, all from Edit ──
    const svg = pa.locator('svg.tree-svg');
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await card(svg, 'Ravi').tap();
    await addRelative(pa, 'Father', 'Govind');
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await card(svg, 'Ravi').tap();
    await addRelative(pa, 'Mother', 'Kamala', async (d) => {
      await d.getByLabel('Surname', { exact: true }).fill('Kulkarni');
      await d.getByLabel('Surname before marriage').fill('Patil');
    });
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await card(svg, 'Kamala').locator('text.card-nee', { hasText: /^née Kamala (Govind )?Patil$/ }).waitFor();
    await pa.screenshot({ path: join(SHOTS, '00-nee.png') });
    step('the name before marriage is on her card');
    await card(svg, 'Ravi').tap();
    await pa.locator('.panel').getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = pa.locator('dialog[open]');
    await dialog.getByText('Shown as “Govind”').waitFor();
    await dialog.getByLabel('Nickname', { exact: true }).fill('Bapu');
    await dialog.getByRole('button', { name: '+ Add another name' }).click();
    const other = dialog.getByRole('group', { name: 'Other names 1' });
    await other.getByLabel('Surname', { exact: true }).fill('Bapu');
    await other.getByLabel('Type of name').selectOption('married');
    await pa.screenshot({ path: join(SHOTS, '01-edit-names.png'), fullPage: true });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'detached' });
    const shown = pa.locator('.panel h2.person-name');
    if ((await shown.textContent()) !== 'Ravi Govind Kulkarni') throw new Error(`name shown: ${await shown.textContent()}`);
    await pa.locator('.facts').getByText('Nickname').waitFor();
    await pa.locator('.facts').getByText('Married name').waitFor();
    await pa.locator('.panel').getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('button', { name: 'Remove this name' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'detached' });
    if (await pa.locator('.facts').getByText('Married name').count()) throw new Error('the removed name is still there');
    step('Edit: nickname kept, a wrong second name never replaces a man’s name and can be removed');
    await pa.locator('.panel').getByRole('button', { name: 'Close' }).click();

    // ── a viewer's invitation ──
    await pa.getByRole('button', { name: 'Invite', exact: true }).click();
    await pa.getByText('Viewer', { exact: true }).click();
    await pa.getByRole('button', { name: 'Create invite link' }).click();
    const link = await pa.getByTestId('invite-link').inputValue();

    const b = await browser.newContext(phone);
    const pb = await b.newPage();
    watch(pb, 'guest');
    // As on a server with Google sign-in: what happens next is explained beside the button.
    await pb.route('**/auth/methods', (r) => r.fulfill({ json: { email: false, testCodes: true, google: true } }));
    await pb.goto(link);
    await pb.getByText('you sign in with the Google (Gmail) account').waitFor();
    await pb.screenshot({ path: join(SHOTS, '02-landing.png') });
    await pb.getByRole('link', { name: 'Open the invitation' }).click();
    const google = pb.getByRole('link', { name: 'Continue with Google' });
    await google.waitFor();
    const href = await google.getAttribute('href');
    if (!/\/join\//.test(decodeURIComponent(href ?? ''))) throw new Error(`Google would not return to the invitation: ${href}`);
    await pb.getByRole('heading', { name: 'What happens next' }).waitFor();
    await pb.getByRole('heading', { name: 'No Google account?' }).waitFor();
    await pb.screenshot({ path: join(SHOTS, '03-join.png'), fullPage: true });
    step('invitation: steps shown beside “Continue with Google”, which returns to the invitation');

    // Help without signing in, and back.
    await pb.getByRole('link', { name: 'Need help?' }).click();
    await pb.getByRole('heading', { name: 'Help and questions' }).waitFor();
    await pb.getByRole('link', { name: 'Admins, and who can do what' }).click();
    await pb.getByText('I have no invitation. Can I start my own family tree?').click();
    await pb.getByText('You become its owner, with full admin rights').waitFor();
    await pb.screenshot({ path: join(SHOTS, '04-help.png') });
    await pb.getByRole('button', { name: 'Back' }).click();
    await google.waitFor();
    const direct = await b.newPage();
    await direct.goto(`${BASE}/help#contact-admin`);
    await direct.getByText('Write your message and tap “Send”.').waitFor();
    await direct.close();
    step('help page: open to all, topics, direct link to an answer, Back returns to the invitation');

    await pb.getByRole('button', { name: 'I have a tester key' }).click();
    await signIn(pb, GUEST, 'Ravi Kulkarni');
    await pb.getByRole('button', { name: 'Join the tree' }).click();
    const theirs = pb.locator('svg.tree-svg');
    await card(theirs, 'Asha').waitFor({ timeout: 15_000 });

    // ── the same link again, now used up ──
    const again = await b.newPage();
    await again.goto(link);
    await again.waitForURL('**/t/**', { timeout: 15_000 });
    await again.close();
    const c = await browser.newContext(phone);
    const pc = await c.newPage();
    watch(pc, 'used link');
    await pc.goto(link);
    await pc.getByText('This invitation link has already been used or has expired. If you have joined before').waitFor();
    await pc.screenshot({ path: join(SHOTS, '08-used-signed-out.png'), fullPage: true });
    await signIn(pc, GUEST, 'Ravi Kulkarni');
    await pc.waitForURL('**/t/**', { timeout: 15_000 });
    await c.close();
    const d = await browser.newContext(phone);
    const pd = await d.newPage();
    watch(pd, 'stranger');
    await pd.goto(BASE + '/signin');
    await signIn(pd, 'meera@example.com', 'Meera Joshi');
    await pd.getByRole('heading', { name: 'Your family trees' }).waitFor();
    await pd.goto(link);
    await pd.getByText('To join that family tree, ask the person who invited you for a new link.').waitFor();
    await pd.getByRole('heading', { name: 'Your family trees' }).waitFor();
    await pd.screenshot({ path: join(SHOTS, '09-used-home.png'), fullPage: true });
    await d.close();
    step('a used-up link: members go to their tree (after signing in, if needed), others to the home page');

    // ── message the admin ──
    await card(theirs, 'Ravi').tap();
    await pb.locator('.panel').getByRole('button', { name: 'Message the admin' }).click();
    await pb.getByText('The admin of this family tree is Asha Kulkarni.').waitFor();
    await pb.getByLabel('Your message').fill('The birth year is missing.\nIt is 1952.');
    const wa = await pb.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href');
    if (!decodeURIComponent(wa ?? '').includes('It is 1952.')) throw new Error('WhatsApp text');
    await pb.screenshot({ path: join(SHOTS, '05-ask.png') });
    await pb.getByRole('button', { name: 'Send', exact: true }).click();
    await pb.getByText('Sent. The admins will see it in the app.').waitFor();
    await pb.locator('.panel').getByRole('button', { name: 'Close' }).click();
    await pb.getByRole('button', { name: 'Tree menu' }).click();
    await pb.locator('dialog[open]').getByRole('button', { name: 'Message the admin' }).waitFor();
    await pb.screenshot({ path: join(SHOTS, '06-menu.png') });

    await pa.reload();
    await pa.locator('.tab .badge', { hasText: '1' }).waitFor({ timeout: 15_000 });
    await pa.getByRole('button', { name: /Review/ }).click();
    await pa.getByText('It is 1952.').waitFor();
    await pa.getByRole('link', { name: 'Reply by email' }).waitFor();
    await pa.screenshot({ path: join(SHOTS, '07-review.png') });
    await pa.getByRole('button', { name: 'Done', exact: true }).click();
    await pa.getByText('It is 1952.').waitFor({ state: 'detached' });
    step('a viewer’s message reaches the admin’s Review tab and is removed when done');
  } finally {
    await browser.close();
  }
  const real = problems.filter((p) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of (401|409)/.test(p));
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
