#!/usr/bin/env node
/**
 * The site in Marathi: the language button on every page, no English left on the screens,
 * names in Devanagari, and back. By hand against a local stack (set up as for e2e/smoke.mjs;
 * same environment variables). Fictional people only.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'asha@example.com';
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
  return svg.locator('[data-pid]').filter({ has: svg.page().locator('text.card-name', { hasText: new RegExp(`^${given}(\\s|$)`) }) }).first();
}

async function addRelative(page, button, given, extra = async () => {}) {
  await page.locator('.panel').getByRole('button', { name: `+ ${button}`, exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('First name', { exact: true }).fill(given);
  await extra(dialog);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
}

/** Products, formats and what the people here typed themselves. */
const KEPT = /Google|WhatsApp|Gmail|Drive|Photos|English|Excel|Sheets|GEDCOM|Ancestry|MyHeritage|FamilySearch|MB|Kulkarni family|Asha Kulkarni|^A$|[\w.]+@example\.com|\.?(xlsx|zip|ged)\b|Ctrl\+|, 0 ने/g;

/** The words in English letters, and the ordinary digits, still on the page (or in `within`). */
async function english(page, where, within = 'body') {
  const text = await page.locator(within).last().evaluate((el) => {
    const labels = [...el.querySelectorAll('[aria-label],[placeholder],[title]')].filter((x) => x.checkVisibility()).flatMap((x) => ['aria-label', 'placeholder', 'title'].map((a) => x.getAttribute(a) ?? ''));
    const svg = [...el.querySelectorAll('svg text')].map((x) => x.textContent ?? '');
    return [el.innerText, ...svg, ...labels].join('\n');
  });
  const left = [...new Set(text.split('\n').filter((l) => /[A-Za-z0-9]/.test(l.replace(KEPT, ''))))];
  if (left.length) problems.push(`${where}: still in English: ${left.slice(0, 12).join(' | ')}`);
}

async function main() {
  const browser = await chromium.launch();
  const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
  try {
    const a = await browser.newContext(phone);
    const p = await a.newPage();
    p.setDefaultTimeout(8000);
    watch(p, 'owner');

    // ── before signing in ──
    await p.goto(BASE + '/signin');
    await p.getByRole('button', { name: 'मराठी' }).click();
    await p.getByRole('heading', { name: 'वंशवृक्ष' }).waitFor();
    await p.getByLabel('ईमेल पत्ता').waitFor();
    await english(p, 'sign-in');
    await shot(p, '01-signin');
    await p.reload();
    await p.getByRole('button', { name: 'मला कोड पाठवा' }).waitFor();
    if ((await p.locator('html').getAttribute('lang')) !== 'mr') problems.push('the page does not say it is in Marathi');
    step('the sign-in page is in Marathi, also after a reload');
    await p.goto(BASE + '/help');
    await p.locator('details').evaluateAll((all) => all.forEach((d) => (d.open = true)));
    await p.getByText('मला WhatsApp वर लिंक आली आहे. काय करायचे?').waitFor();
    await shot(p, '02-help');
    step('the help page too');
    await p.goto(BASE + '/signin');
    await p.getByRole('button', { name: 'English' }).click();
    await signIn(p, OWNER, 'Asha Kulkarni');

    // ── a tree typed in English letters ──
    await p.getByLabel('Tree name').fill('Kulkarni family');
    await p.getByLabel('Kinship terms in').selectOption('india/mr');
    await p.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await p.locator('.status-open').waitFor({ timeout: 15_000 });
    const treeUrl = p.url();
    await p.goto(BASE + '/');
    await p.getByRole('button', { name: 'मराठी' }).click();
    await p.getByRole('heading', { name: 'तुमचे वंशवृक्ष' }).waitFor();
    await english(p, 'home');
    await shot(p, '03-home');
    await p.goto(treeUrl);
    await p.getByRole('heading', { name: 'स्वतःपासून सुरुवात करा' }).waitFor({ timeout: 15_000 });
    await english(p, 'first steps');
    await shot(p, '04-start');
    await p.getByRole('button', { name: 'वंशवृक्षाचा मेनू' }).click();
    await english(p, 'menu', 'dialog[open]');
    await shot(p, '05-menu');
    await p.locator('dialog[open]').getByRole('button', { name: 'English मध्ये पाहा' }).click();
    await p.getByRole('heading', { name: 'Start with yourself' }).waitFor({ timeout: 15_000 });
    step('switched from the tree’s menu and back');

    await p.locator('.status-open').waitFor({ timeout: 15_000 });
    await p.getByLabel('First name', { exact: true }).fill('Asha');
    await p.getByLabel('Surname', { exact: true }).fill('Kulkarni');
    await p.getByText('Female', { exact: true }).click();
    await p.getByRole('button', { name: 'Save' }).click();
    const svg = p.locator('svg.tree-svg');
    const close = (name) => p.locator('.panel').getByRole('button', { name }).click();
    await addRelative(p, 'Father', 'Ravi', async (d) => {
      await d.getByLabel('Year').first().fill('1950');
    });
    await addRelative(p, 'Mother', 'Kamala', async (d) => {
      await d.getByLabel('Surname', { exact: true }).fill('Kulkarni');
      await d.getByLabel('Year').first().fill('1955');
      await d.getByLabel('Surname before marriage').fill('Deshpande');
    });
    await close('Close');
    await card(svg, 'Kamala').tap();
    await addRelative(p, 'Father', 'Purushottam');
    await close('Close');
    const nee = card(svg, 'Kamala').locator('text.card-nee');
    await nee.first().waitFor();
    if ((await nee.allTextContents()).join(' ') !== 'née Kamala Purushottam Deshpande') problems.push(`name before marriage: ${(await nee.allTextContents()).join(' ')}`);
    await p.getByRole('button', { name: 'Show the whole tree' }).click().catch(() => {});
    await p.waitForTimeout(600);
    await shot(p, '06-tree-english');
    step('her whole name before marriage is in her box');

    // ── the same tree in Marathi ──
    await p.getByRole('button', { name: 'Account' }).click();
    await p.locator('dialog[open]').getByRole('button', { name: 'मराठीत पाहा (Marathi)' }).click();
    await card(svg, 'कमला').waitFor({ timeout: 15_000 }).catch(() => problems.push('no card कमला'));
    await svg.locator('text.card-term', { hasText: 'बाबा' }).waitFor();
    const mrNee = (await svg.locator('text.card-nee').allTextContents()).join(' ');
    if (mrNee !== 'माहेरची कमला पुरुषोत्तम देशपांडे') problems.push(`name before marriage in Marathi: ${mrNee}`);
    await p.waitForTimeout(600);
    await english(p, 'tree');
    await shot(p, '07-tree');
    await svg.locator('[data-pid]').filter({ hasText: 'पुरुषोत्तम' }).last().tap();
    await p.locator('.panel').waitFor();
    await svg.locator('[data-pid]').filter({ hasText: 'बाबा' }).first().click({ force: true }).catch(() => {});
    await english(p, 'person', '.panel');
    await shot(p, '08-person');
    await p.locator('.panel').getByRole('button', { name: 'दुरुस्त करा', exact: true }).first().click();
    await p.locator('dialog[open]').getByRole('button', { name: '+ नाव दुसऱ्या लिपीत' }).click().catch(() => {});
    await shot(p, '09-edit');
    await p.locator('dialog[open]').getByRole('button', { name: 'बंद करा' }).click();
    await close('बंद करा');
    for (const [tab, name] of [['व्यक्ती', '10-people'], ['आमंत्रण', '11-invite'], ['तपासणी', '12-review']]) {
      await p.locator('.tabs').getByRole('button', { name: tab }).click();
      await p.waitForTimeout(300);
      await english(p, tab);
      await shot(p, name);
    }
    await p.locator('.tabs').getByRole('button', { name: 'व्यक्ती' }).click();
    for (const word of ['देशपांडे', 'पुरुषोत्तम', 'Deshpande']) {
      await p.getByPlaceholder('व्यक्ती शोधा').or(p.getByLabel('व्यक्ती शोधा')).first().fill(word);
      await p.waitForTimeout(200);
      if ((await p.locator('.person-row').count()) === 0) problems.push(`search does not find ${word}`);
    }
    step('people, invitations and review are in Marathi, and names are found in either script');
    for (const [item, name] of [['सदस्य', '13-members'], ['बॅकअप जतन करा', '14-backup'], ['नीटनेटके करा', '15-tidy'], ['कुटुंबाच्या टिपा आणि अल्बम', '16-notes'], ['व्यवस्थापकांना संदेश पाठवा', '17-ask'], ['दुसऱ्याच्या नजरेतून वंशवृक्ष पाहा', '18-view-as'], ['हा वंशवृक्ष हटवा', '19-delete']]) {
      await p.getByRole('button', { name: 'वंशवृक्षाचा मेनू' }).click();
      const it = p.locator('dialog[open]').getByRole('button', { name: item });
      if ((await it.count()) === 0) {
        await p.locator('dialog[open]').getByRole('button', { name: 'बंद करा' }).click();
        continue;
      }
      await it.first().click();
      await p.waitForTimeout(700);
      await english(p, item, 'dialog[open]');
      await shot(p, name);
      await p.locator('dialog[open]').getByRole('button', { name: 'बंद करा' }).first().click();
    }
    await p.getByRole('button', { name: 'खाते', exact: true }).click();
    await english(p, 'account', 'dialog[open]');
    await shot(p, '20-account');
    await p.locator('dialog[open]').getByRole('button', { name: 'English मध्ये पाहा' }).click();
    await p.getByRole('button', { name: 'Account' }).waitFor({ timeout: 15_000 });
    step('and back to English');
  } finally {
    await browser.close();
  }
  const real = problems.filter((x) => !/WebSocket connection .* failed|Failed to load resource: the server responded with a status of 401/.test(x));
  if (real.length) {
    console.error('Problems:\n' + real.join('\n'));
    process.exitCode = 1;
  } else console.log('Language: OK');
}

main().catch((e) => {
  console.error('Problems:\n' + problems.join('\n'));
  console.error(e);
  process.exitCode = 1;
});
